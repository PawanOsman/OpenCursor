/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browseFolders, isBrowsablePath } from "./folderBrowser";

let root: string;
beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-browse-")));
  await fs.mkdir(path.join(root, "beta"));
  await fs.mkdir(path.join(root, "Alpha"));
  await fs.mkdir(path.join(root, ".hidden"));
  await fs.writeFile(path.join(root, "file.txt"), "x");
});
afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("browseFolders", () => {
  it("lists sub-folders only, sorted, without hidden ones", async () => {
    const result = await browseFolders(root, undefined, { drives: async () => [] });
    expect(result.path).toBe(root);
    expect(result.entries.map(entry => entry.name)).toEqual(["Alpha", "beta"]);
    expect(result.parent).toBe(path.dirname(root));
    expect(result.truncated).toBe(false);
    expect(result.roots[0]).toMatchObject({ name: "Home" });
  });

  it("starts at the fallback folder", async () => {
    expect((await browseFolders(undefined, root, { drives: async () => [] })).path).toBe(root);
  });

  it("refuses relative, missing and file paths", async () => {
    await expect(browseFolders("relative/path", undefined)).rejects.toThrow(/BAD_ARGUMENT/);
    await expect(browseFolders(path.join(root, "missing"), undefined)).rejects.toThrow(/NOT_FOUND/);
    await expect(browseFolders(path.join(root, "file.txt"), undefined)).rejects.toThrow(/NOT_A_DIRECTORY|NOT_FOUND/);
  });
});

describe("isBrowsablePath", () => {
  it("allows absolute local paths only", () => {
    expect(isBrowsablePath("C:\\Users", "win32")).toBe(true);
    expect(isBrowsablePath("\\\\server\\share", "win32")).toBe(false);
    expect(isBrowsablePath("//server/share", "win32")).toBe(false);
    expect(isBrowsablePath("/home/me", "linux")).toBe(true);
    expect(isBrowsablePath("home/me", "linux")).toBe(false);
    expect(isBrowsablePath("/a\0b", "linux")).toBe(false);
  });
});
