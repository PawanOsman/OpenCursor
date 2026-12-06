/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { FolderStore } from "./folderStore";

vi.mock("electron", () => ({ ipcMain: { handle() {}, on() {} } }));
const { findInRoot, listDir, readFileInRoot, statInRoot } = await import("./fsApi");

let base: string, root: string;
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return /^\[([A-Z_]+)\]/.exec((e as Error).message)?.[1] ?? "other"; } };
beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-fs-")));
  root = path.join(base, "root");
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.mkdir(path.join(root, "node_modules", "dep"), { recursive: true });
  await fs.mkdir(path.join(root, "Docs"));
  await fs.writeFile(path.join(root, "src", "main.ts"), "const a = 1;\nconst Needle = 2;\n");
  await fs.writeFile(path.join(root, "src", "file10.ts"), "x");
  await fs.writeFile(path.join(root, "src", "file2.ts"), "x");
  await fs.writeFile(path.join(root, "node_modules", "dep", "index.js"), "needle");
  await fs.writeFile(path.join(root, "big.txt"), "y".repeat(300 * 1024));
  await fs.writeFile(path.join(root, "bin.dat"), Buffer.from([1, 2, 0, 3]));
  await fs.writeFile(path.join(root, "pic.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  await fs.writeFile(path.join(base, "outside.txt"), "no");
});
afterAll(async () => { await fs.rm(base, { recursive: true, force: true }); });

describe("fs list/read/stat", () => {
  it("lists folders first in natural order", async () => {
    const top = await listDir(root, "");
    expect(top.entries.slice(0, 3).map(e => e.name)).toEqual(["Docs", "node_modules", "src"]);
    expect(top.entries.find(e => e.name === "big.txt")?.size).toBe(300 * 1024);
    const src = await listDir(root, "src");
    expect(src.entries.map(e => e.path)).toEqual(["src/file2.ts", "src/file10.ts", "src/main.ts"]);
    expect(await code(listDir(root, "big.txt"))).toBe("NOT_A_DIRECTORY");
    expect(await code(listDir(root, ".."))).toBe("BAD_PATH");
  });
  it("reads text, truncates large files and flags binaries and images", async () => {
    expect((await readFileInRoot(root, "src/main.ts")).text).toContain("Needle");
    const big = await readFileInRoot(root, "big.txt");
    expect(big).toMatchObject({ truncated: true, size: 300 * 1024, binary: false });
    expect(big.text.length).toBe(256 * 1024);
    expect(await readFileInRoot(root, "bin.dat")).toMatchObject({ binary: true, text: "" });
    const svg = await readFileInRoot(root, "pic.svg");
    expect(svg.preview?.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(await code(readFileInRoot(root, "src"))).toBe("NOT_A_FILE");
    expect(await code(readFileInRoot(root, "../outside.txt"))).toBe("BAD_PATH");
    expect(await code(readFileInRoot(root, "missing.txt"))).toBe("NOT_FOUND");
  });
  it("stats entries", async () => {
    expect(await statInRoot(root, "src")).toMatchObject({ path: "src", dir: true });
    expect(await statInRoot(root, "src/main.ts")).toMatchObject({ dir: false, size: 31 });
  });
});

describe("fs find", () => {
  it("matches file names, skipping heavy folders", async () => {
    const hits = await findInRoot(root, "FILE", false, "t1");
    expect(hits.results.map(h => h.path)).toEqual(["src/file2.ts", "src/file10.ts"]);
    expect((await findInRoot(root, "index", false, "t1")).results).toEqual([]);
  });
  it("matches lines case-insensitively", async () => {
    const hits = await findInRoot(root, "needle", true, "t2");
    expect(hits.results).toEqual([{ path: "src/main.ts", line: 2, text: "const Needle = 2;" }]);
  });
  it("a newer search in the same scope cancels the older one", async () => {
    const first = findInRoot(root, "x", true, "t3");
    const second = findInRoot(root, "const", true, "t3");
    expect(await first).toEqual({ results: [], truncated: false });
    expect((await second).results.length).toBeGreaterThan(0);
  });
});

describe("FolderStore", () => {
  it("remembers, dedupes, caps and forgets folders", async () => {
    const store = new FolderStore(path.join(base, "recent.json"));
    const dirs: string[] = [];
    for (let i = 0; i < 14; i++) { const d = path.join(base, `f${i}`); await fs.mkdir(d); dirs.push(d); await store.record(d); }
    await store.record(dirs[5]);
    const recent = await store.recent();
    expect(recent).toHaveLength(12);
    expect(recent[0]).toMatchObject({ path: dirs[5], name: "f5", exists: true });
    expect(recent.filter(r => r.path === dirs[5])).toHaveLength(1);
    await fs.rm(dirs[13], { recursive: true });
    expect((await store.recent()).find(r => r.path === dirs[13])?.exists).toBe(false);
    expect((await store.forget(dirs[5])).some(r => r.path === dirs[5])).toBe(false);
  });
  it("only resolves remembered directories", async () => {
    const store = new FolderStore(path.join(base, "recent2.json"));
    const known = path.join(base, "known"), other = path.join(base, "other");
    await fs.mkdir(known); await fs.mkdir(other);
    await store.record(known);
    expect(await store.resolve(known)).toBe(known);
    expect(await code(store.resolve(other))).toBe("BAD_ARGUMENT");
    expect(await code(store.resolve(path.join(base, "gone")))).toBe("NOT_FOUND");
    expect(await code(store.resolve(5))).toBe("BAD_ARGUMENT");
    expect(await code(store.resolve(path.join(base, "outside.txt")))).toBe("NOT_A_DIRECTORY");
  });
  it("survives a corrupt file", async () => {
    const file = path.join(base, "corrupt.json");
    await fs.writeFile(file, "{not json");
    const store = new FolderStore(file);
    expect(await store.recent()).toEqual([]);
    await store.record(base);
    expect((await store.recent())[0].path).toBe(base);
  });
});
