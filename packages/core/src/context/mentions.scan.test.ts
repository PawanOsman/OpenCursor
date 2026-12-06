/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { searchFilesAndFolders } from "./mentions";

vi.mock("vscode", () => ({}));
vi.mock("./workspaceUtils", () => ({ getWorkspaceRoot: () => process.cwd(), hasWorkspaceFolder: () => true }));
vi.mock("../agent/semanticIndex", () => ({}));
vi.mock("./workspaceContext", () => ({}));
const scan = vi.hoisted(() => ({
  calls: [] as Array<{ withStats?: boolean; signal?: AbortSignal; maxFiles?: number }>,
  release: [] as Array<() => void>,
}));
vi.mock("../agent/tools/fileScan", () => ({
  scorePath: (rel: string, q: string) => (rel.includes(q) ? 1 : 0),
  scanFilesCached: (_root: string, opts: { withStats?: boolean; signal?: AbortSignal }) => new Promise((resolve) => {
    scan.calls.push(opts);
    scan.release.push(() => resolve({ files: [{ rel: "src/pdf.ts", mtimeMs: 1 }, { rel: "src/other.ts", mtimeMs: 2 }] }));
  }),
}));

beforeEach(() => { scan.calls.length = 0; scan.release.length = 0; });

describe("@-mention file search scan", () => {
  it("asks for size/mtime only when it needs them (empty query lists newest files)", async () => {
    const typed = searchFilesAndFolders("pdf");
    const empty = searchFilesAndFolders("");
    scan.release.forEach((go) => go());
    await Promise.all([typed, empty]);
    expect(scan.calls.map((c) => c.withStats)).toEqual([false, true]);
  });

  it("aborts the previous popup query when a newer one arrives, and answers only the newest", async () => {
    const first = searchFilesAndFolders("pd");
    const second = searchFilesAndFolders("pdf");
    expect(scan.calls[0].signal?.aborted).toBe(true);
    expect(scan.calls[1].signal?.aborted).toBe(false);
    scan.release.forEach((go) => go());
    expect(await first).toEqual([]);
    expect((await second).map((i) => i.path)).toContain("src/pdf.ts");
  });

  it("does not abort searches that name their own limit (quick/resolve callers)", async () => {
    const popup = searchFilesAndFolders("pdf");
    const resolve = searchFilesAndFolders("pdf", 3);
    expect(scan.calls[0].signal?.aborted).toBe(false);
    scan.release.forEach((go) => go());
    expect((await popup).length).toBeGreaterThan(0);
    expect((await resolve).length).toBeGreaterThan(0);
  });
});
