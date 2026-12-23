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
	const handlers: Record<string, (uri: { scheme: string; fsPath: string }) => void> = {};
	const on = (name: string) => (fn: (uri: { scheme: string; fsPath: string }) => void) => { handlers[name] = fn; return { dispose() {} }; };
	return { handlers, root: "/work/proj", watcher: { onDidCreate: on("create"), onDidChange: on("change"), onDidDelete: on("delete"), dispose() {} } };
});
vi.mock("@opencursor/host", () => ({
	workspace: {
		get workspaceFolders() { return [{ uri: { fsPath: host.root } }]; },
		createFileSystemWatcher: () => host.watcher,
		onDidSaveTextDocument: () => ({ dispose() {} }),
		onDidChangeTextDocument: () => ({ dispose() {} }),
		onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
	},
	window: { tabGroups: { all: [] } },
}));
vi.mock("./semanticIndex", () => ({
	warmIndex: vi.fn(async () => undefined), buildIndex: vi.fn(async () => undefined), setIndexingEnabled: vi.fn(),
	isIndexingEnabled: vi.fn(() => false), applyFileChanges: vi.fn(), getStatus: vi.fn(() => ({ indexing: false })),
	noteUserActivity: vi.fn(), flushIndexSave: vi.fn(async () => undefined),
	noteEmbedderShutdown: vi.fn(), onLocalEmbeddingSuspended: vi.fn(() => () => {}), resumeLocalEmbedding: vi.fn(),
}));
const invalidate = vi.hoisted(() => vi.fn());
vi.mock("./tools/fileScan", () => ({ invalidateScanCache: invalidate, IGNORE_POLICY_FILES: [] }));
vi.mock("../logging", () => ({ logError: vi.fn() }));

import { initIndexWatch, watchedRelativePath } from "./indexWatch";

const store = { get: () => ({ indexingEnabled: false }), onDidChange: () => ({ dispose() {} }) } as never;
const uri = (p: string) => ({ scheme: "file", fsPath: `${host.root}/${p}` });

beforeEach(() => { vi.useFakeTimers(); invalidate.mockClear(); initIndexWatch({ subscriptions: [] } as never, store); });
afterEach(() => vi.useRealTimers());

describe("scan cache invalidation by the file watcher", () => {
	it("is not triggered by thousands of creates inside node_modules/.git/dist", async () => {
		for (let i = 0; i < 2000; i++) host.handlers.create(uri(`node_modules/p${i}/index.js`));
		host.handlers.delete(uri(".git/index.lock"));
		host.handlers.create(uri("packages/a/dist/out.js"));
		await vi.advanceTimersByTimeAsync(2000);
		expect(invalidate).not.toHaveBeenCalled();
	});

	it("is triggered once per burst of real source creates/deletes", async () => {
		host.handlers.create(uri("src/a.ts"));
		host.handlers.delete(uri("src/b.ts"));
		host.handlers.create(uri("src/c.ts"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(invalidate).toHaveBeenCalledTimes(1);
	});

	it("ignores content changes (saves) entirely", async () => {
		for (let i = 0; i < 20; i++) host.handlers.change(uri("src/a.ts"));
		await vi.advanceTimersByTimeAsync(1000);
		expect(invalidate).not.toHaveBeenCalled();
	});

	it("watchedRelativePath rejects other schemes and outside paths", () => {
		expect(watchedRelativePath({ scheme: "untitled", fsPath: `${host.root}/a.ts` } as never, host.root)).toBeNull();
		expect(watchedRelativePath({ scheme: "file", fsPath: "/elsewhere/a.ts" } as never, host.root)).toBeNull();
		expect(watchedRelativePath(uri("src/a.ts") as never, host.root)).toBe("src/a.ts");
	});
});
