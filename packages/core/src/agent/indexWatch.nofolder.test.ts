/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => {
	const listeners: Array<() => void> = [];
	const event = () => () => ({ dispose() {} });
	return {
		folders: undefined as { uri: { fsPath: string } }[] | undefined,
		listeners,
		watcher: { onDidCreate: event(), onDidChange: event(), onDidDelete: event(), dispose() {} },
	};
});
vi.mock("@opencursor/host", () => ({
	workspace: {
		get workspaceFolders() { return host.folders; },
		createFileSystemWatcher: () => host.watcher,
		onDidSaveTextDocument: () => ({ dispose() {} }),
		onDidChangeTextDocument: () => ({ dispose() {} }),
		onDidChangeWorkspaceFolders: (listener: () => void) => { host.listeners.push(listener); return { dispose() {} }; },
	},
	window: { tabGroups: { all: [] } },
}));
const index = vi.hoisted(() => ({
	warmIndex: vi.fn(async (_root: string) => undefined), buildIndex: vi.fn(async (_root: string) => undefined), setIndexingEnabled: vi.fn(),
	isIndexingEnabled: vi.fn(() => true), applyFileChanges: vi.fn(), getStatus: vi.fn(() => ({ indexing: false })),
	noteUserActivity: vi.fn(), flushIndexSave: vi.fn(async () => undefined),
	noteEmbedderShutdown: vi.fn(), onLocalEmbeddingSuspended: vi.fn(() => () => {}), resumeLocalEmbedding: vi.fn(),
}));
vi.mock("./semanticIndex", () => index);
vi.mock("./tools/fileScan", () => ({ invalidateScanCache: vi.fn(), IGNORE_POLICY_FILES: [] }));
vi.mock("../logging", () => ({ logError: vi.fn() }));

import { initIndexWatch } from "./indexWatch";
import { setFallbackWorkspaceRoot } from "../context/workspaceUtils";

const store = { get: () => ({ indexingEnabled: true }), onDidChange: () => ({ dispose() {} }) } as never;
const context = () => ({ subscriptions: [] as { dispose(): unknown }[] }) as never;

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); host.listeners.length = 0; setFallbackWorkspaceRoot("/neutral/no-folder"); });
afterEach(() => { vi.useRealTimers(); host.folders = undefined; setFallbackWorkspaceRoot(undefined); });

describe("semantic index watcher without a folder", () => {
	it("never warms or builds an index for the placeholder root", async () => {
		initIndexWatch(context(), store);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(index.warmIndex).not.toHaveBeenCalled();
		expect(index.buildIndex).not.toHaveBeenCalled();
		host.listeners.forEach((listener) => listener());
		await vi.advanceTimersByTimeAsync(20_000);
		expect(index.warmIndex).not.toHaveBeenCalled();
		expect(index.buildIndex).not.toHaveBeenCalled();
	});

	it("warms and builds the index of a real folder", async () => {
		host.folders = [{ uri: { fsPath: "/project" } }];
		initIndexWatch(context(), store);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(index.warmIndex).toHaveBeenCalledWith("/project");
		expect(index.buildIndex).toHaveBeenCalledWith("/project");
	});
});
