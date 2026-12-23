/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Crash-loop guard for the local embedding session.
 *
 * The session runs native code (ONNX Runtime) inside the host process, so a crash in it takes the whole extension host
 * down, and indexing starts again by itself after the restart: the host can die over and over ("Extension host
 * terminated unexpectedly 3 times within the last 5 minutes"). Nothing in JavaScript can catch that.
 *
 * So a small file records that a native session is alive. A clean release removes the record. A record left behind
 * by a process that no longer exists means the host died while the session was alive: that is a strike. Two strikes
 * close together suspend local embedding until the user turns it back on, which leaves chat and every other feature
 * working instead of crashing again.
 */

import * as fs from "fs";
import * as path from "path";

/** Two unclean ends this close together count as a crash loop. Far apart, they are more likely a forced quit or a power cut. */
export const STRIKE_WINDOW_MS = 15 * 60_000;
export const STRIKES_TO_SUSPEND = 2;

interface GuardState {
	/** Processes that hold a live native session: pid -> when it started. Several windows share one storage folder. */
	live: Record<string, number>;
	/** When each recent unclean end was noticed. */
	strikes: number[];
	suspendedAt?: number;
}

const fileOf = (dir: string) => path.join(dir, "embedder-guard.json");

function read(dir: string): GuardState {
	try {
		const raw = JSON.parse(fs.readFileSync(fileOf(dir), "utf8"));
		const live: Record<string, number> = {};
		for (const [pid, at] of Object.entries(raw?.live ?? {})) if (/^\d+$/.test(pid) && typeof at === "number") live[pid] = at;
		const strikes = Array.isArray(raw?.strikes) ? raw.strikes.filter((at: unknown): at is number => typeof at === "number") : [];
		return { live, strikes, ...(typeof raw?.suspendedAt === "number" ? { suspendedAt: raw.suspendedAt } : {}) };
	} catch {
		return { live: {}, strikes: [] };
	}
}

function write(dir: string, state: GuardState): void {
	try {
		if (!Object.keys(state.live).length && !state.strikes.length && state.suspendedAt === undefined) { fs.rmSync(fileOf(dir), { force: true }); return; }
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(fileOf(dir), JSON.stringify(state));
	} catch { /* a read-only storage folder only loses the guard, never the feature */ }
}

/** Whether a process still exists. EPERM means it exists but belongs to someone else. */
export function processAlive(pid: number): boolean {
	try { process.kill(pid, 0); return true; }
	catch (error: any) { return error?.code === "EPERM"; }
}

export interface GuardOptions {
	pid?: number;
	now?: number;
	alive?: (pid: number) => boolean;
}

/**
 * Call before creating a native session. Returns false when local embedding is suspended (now or already): the caller
 * must not load the native code.
 */
export function beginNativeEmbedder(dir: string, options: GuardOptions = {}): boolean {
	const pid = options.pid ?? process.pid;
	const now = options.now ?? Date.now();
	const alive = options.alive ?? processAlive;
	const state = read(dir);
	if (state.suspendedAt !== undefined) return false;
	// A record whose process is gone: that host ended without releasing its session.
	for (const key of Object.keys(state.live)) {
		const owner = Number(key);
		if (owner === pid || alive(owner)) continue;
		delete state.live[key];
		state.strikes.push(now);
	}
	state.strikes = state.strikes.filter((at) => now - at <= STRIKE_WINDOW_MS);
	if (state.strikes.length >= STRIKES_TO_SUSPEND) {
		state.suspendedAt = now;
		write(dir, state);
		return false;
	}
	state.live[String(pid)] = now;
	write(dir, state);
	return true;
}

/**
 * Call when this process no longer holds a native session. `clean` means the session was released and the process is
 * still running, which proves the teardown works: earlier strikes are forgotten.
 */
export function endNativeEmbedder(dir: string, clean: boolean, options: GuardOptions = {}): void {
	const pid = String(options.pid ?? process.pid);
	const state = read(dir);
	if (!(pid in state.live) && !(clean && state.strikes.length)) return;
	delete state.live[pid];
	if (clean && state.suspendedAt === undefined) state.strikes = [];
	write(dir, state);
}

export function embeddingSuspended(dir: string): boolean {
	return read(dir).suspendedAt !== undefined;
}

/** The user asked to try again: forget the strikes and the suspension. */
export function resumeNativeEmbedder(dir: string): void {
	const state = read(dir);
	write(dir, { live: state.live, strikes: [] });
}
