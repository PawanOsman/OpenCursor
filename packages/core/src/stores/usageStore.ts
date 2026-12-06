/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";

/** Cumulative token usage for one model. */
export interface ModelUsage {
	promptTokens: number;
	completionTokens: number;
	requests: number;
	lastUsed: number;
	cachedReadTokens?: number;
	cachedWriteTokens?: number;
	/** Input with reported cache-read details; the remaining input is unknown. */
	cacheReadInputTokens?: number;
	/** Distinguishes a newly reported zero from zeros fabricated by old versions. */
	cacheWriteReported?: boolean;
}

const KEY = "ocursor.usage";
let ctx: vscode.ExtensionContext | undefined;
const listeners = new Set<(usage: Record<string, ModelUsage>) => void>();

/** Push committed changes to settings panels already open. */
export function onUsageChanged(listener: (usage: Record<string, ModelUsage>) => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

function notifyUsageChanged(): void {
	const usage = getUsage();
	for (const listener of listeners) {
		try { listener(usage); } catch { /* a disposed view must not fail persistence */ }
	}
}

/** Usage events arrive after every model request; the global state (which also holds the feature settings) is rewritten at most this often. */
export const USAGE_WRITE_DELAY_MS = 2_000;
/** The live totals. globalState holds the last saved copy; reading it back (a deep copy of the whole key) on every event was wasteful. */
let live: Record<string, ModelUsage> | undefined;
let savedJson: string | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

export function initUsage(context: vscode.ExtensionContext) {
	ctx = context;
	live = undefined; savedJson = undefined;
	if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined; }
	context.subscriptions?.push({ dispose: () => { void flushUsage().catch(() => {}); } });
}

function current(): Record<string, ModelUsage> {
	if (!live) {
		live = ctx?.globalState.get<Record<string, ModelUsage>>(KEY) ?? {};
		savedJson = JSON.stringify(live);
	}
	return live;
}

export function getUsage(): Record<string, ModelUsage> {
	return structuredClone(current());
}

/** Save the totals now unless they equal what is already saved (a no-op write would still rewrite the whole global state). */
async function persistUsage(): Promise<void> {
	if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined; }
	if (!ctx || !live) return;
	const json = JSON.stringify(live);
	if (json === savedJson) return;
	savedJson = json;
	try { await ctx.globalState.update(KEY, structuredClone(live)); }
	catch (error) { savedJson = undefined; throw error; }
}

function schedulePersist(): void {
	saveTimer ??= setTimeout(() => { saveTimer = undefined; void persistUsage().catch(() => {}); }, USAGE_WRITE_DELAY_MS);
	saveTimer.unref?.();
}

export interface UsageMetadata {
	requestId?: string;
	cachedReadTokens?: number;
	cachedWriteTokens?: number;
	cacheReadInputTokens?: number;
}
let writes: Promise<void> = Promise.resolve();
const seenRequests = new Set<string>();

/** Serialize read/update pairs so concurrent chats and children cannot lose usage. */
export function recordUsage(model: string, promptTokens = 0, completionTokens = 0, metadata: UsageMetadata = {}): Promise<void> {
	const update = writes.catch(() => {}).then(async () => {
		if (!ctx || !model) return;
		const all = { ...current() };
		const u = all[model] ?? { promptTokens: 0, completionTokens: 0, requests: 0, lastUsed: 0 };
		const requestKey = metadata.requestId ? `${model}/${metadata.requestId}` : undefined;
		const newRequest = !requestKey || !seenRequests.has(requestKey);
		const nonnegative = (n: number | undefined) => Number.isFinite(n) ? Math.max(0, n ?? 0) : 0;
		const addReported = (before: number | undefined, delta: number | undefined) =>
			typeof delta === "number" && Number.isFinite(delta) && delta >= 0 ? (before ?? 0) + delta : before;
		all[model] = {
			promptTokens: u.promptTokens + nonnegative(promptTokens),
			completionTokens: u.completionTokens + nonnegative(completionTokens),
			cachedReadTokens: addReported(u.cachedReadTokens, metadata.cachedReadTokens),
			cachedWriteTokens: addReported(u.cachedWriteTokens, metadata.cachedWriteTokens),
			cacheReadInputTokens: addReported(u.cacheReadInputTokens, metadata.cacheReadInputTokens),
			cacheWriteReported: u.cacheWriteReported || (typeof metadata.cachedWriteTokens === "number" && Number.isFinite(metadata.cachedWriteTokens) && metadata.cachedWriteTokens >= 0) || undefined,
			requests: u.requests + (newRequest ? 1 : 0),
			lastUsed: Date.now(),
		};
		live = all;
		schedulePersist();
		notifyUsageChanged();
		if (requestKey) {
			seenRequests.add(requestKey);
			if (seenRequests.size > 10000) seenRequests.delete(seenRequests.values().next().value!);
		}
	});
	writes = update;
	return update;
}

export function resetUsage(): Promise<void> {
	const reset = writes.catch(() => {}).then(async () => {
		if (!ctx) throw new Error("Usage storage is not initialized. Reload OpenCursor and try again.");
		live = {};
		if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined; }
		savedJson = undefined;
		await ctx.globalState.update(KEY, undefined);
		savedJson = "{}";
		seenRequests.clear();
		notifyUsageChanged();
	});
	writes = reset;
	return reset;
}


/** Wait for already queued writes before reading the current persisted snapshot. */
export async function flushUsage(): Promise<void> {
	await writes.catch(() => {});
	if (!ctx) throw new Error("Usage storage is not initialized. Reload OpenCursor and try again.");
	await persistUsage();
}
