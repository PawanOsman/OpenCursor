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
	const handlers = { create: undefined as undefined | ((uri: { scheme: string; fsPath: string }) => void), change: undefined as undefined | ((uri: { scheme: string; fsPath: string }) => void) };
	return {
		folders: undefined as { uri: { fsPath: string } }[] | undefined,
		listeners, handlers,
		watcher: {
			onDidCreate: (fn: never) => { handlers.create = fn; return { dispose() {} }; },
			onDidChange: (fn: never) => { handlers.change = fn; return { dispose() {} }; },
			onDidDelete: () => ({ dispose() {} }), dispose() {},
		},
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
	isIndexingEnabled: vi.fn(() => true), applyFileChanges: vi.fn(async (_root: string, _batch: unknown) => undefined), getStatus: vi.fn(() => ({ indexing: false })),
	noteUserActivity: vi.fn(), flushIndexSave: vi.fn(async () => undefined),
	noteEmbedderShutdown: vi.fn(), onLocalEmbeddingSuspended: vi.fn(() => () => {}), resumeLocalEmbedding: vi.fn(),
}));
vi.mock("./semanticIndex", () => index);
vi.mock("./tools/fileScan", () => ({ invalidateScanCache: vi.fn(), IGNORE_POLICY_FILES: [] }));
vi.mock("../logging", () => ({ logError: vi.fn() }));

import { initIndexWatch } from "./indexWatch";

const store = { get: () => ({ indexingEnabled: true }), onDidChange: () => ({ dispose() {} }) } as never;
const context = () => ({ subscriptions: [] as { dispose(): unknown }[] }) as never;

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); host.listeners.length = 0; });
afterEach(() => { vi.useRealTimers(); host.folders = undefined; });

describe("semantic index watcher across a folder switch", () => {
	it("never applies queued file events of the old folder to the new folder", async () => {
		host.folders = [{ uri: { fsPath: "/a" } }];
		initIndexWatch(context(), store);
		await vi.advanceTimersByTimeAsync(10);
		host.handlers.change!({ scheme: "file", fsPath: "/a/src/old.ts" });
		// The switch happens before the 800 ms debounce fires.
		host.folders = [{ uri: { fsPath: "/b" } }];
		host.listeners.forEach((listener) => listener());
		await vi.advanceTimersByTimeAsync(20_000);
		expect(index.applyFileChanges).not.toHaveBeenCalled();
		expect(index.warmIndex).toHaveBeenCalledWith("/b");
		expect(index.buildIndex).toHaveBeenCalledWith("/b");
		expect(index.buildIndex).not.toHaveBeenCalledWith("/a");
	});

	it("cancels the pending startup build of the boot folder", async () => {
		host.folders = [{ uri: { fsPath: "/a" } }];
		initIndexWatch(context(), store);
		await vi.advanceTimersByTimeAsync(10);
		host.folders = [{ uri: { fsPath: "/b" } }];
		host.listeners.forEach((listener) => listener());
		await vi.advanceTimersByTimeAsync(20_000);
		expect(index.buildIndex.mock.calls.map((call) => call[0])).toEqual(["/b"]);
	});

	it("keeps indexing events of the new folder", async () => {
		host.folders = [{ uri: { fsPath: "/a" } }];
		initIndexWatch(context(), store);
		host.folders = [{ uri: { fsPath: "/b" } }];
		host.listeners.forEach((listener) => listener());
		host.handlers.change!({ scheme: "file", fsPath: "/b/src/new.ts" });
		await vi.advanceTimersByTimeAsync(2000);
		expect(index.applyFileChanges).toHaveBeenCalledTimes(1);
		expect(index.applyFileChanges.mock.calls[0]![0]).toBe("/b");
	});
});
