/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { FolderStore } from "./folderStore";

let base: string, one: string, two: string, store: FolderStore;
beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-folders-")));
  one = path.join(base, "one"); two = path.join(base, "two");
  await fs.mkdir(one); await fs.mkdir(two);
  store = new FolderStore(path.join(base, "recent.json"));
  await store.record(one);
});
afterAll(async () => { await fs.rm(base, { recursive: true, force: true }); });

const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return /^\[([A-Z_]+)\]/.exec((e as Error).message)?.[1] ?? "other"; } };

describe("FolderStore.resolve", () => {
  it("selects only remembered folders", async () => {
    expect(await store.resolve(one)).toBe(one);
    expect(await code(store.resolve(two))).toBe("BAD_ARGUMENT");
    expect(await code(store.resolve(path.join(base, "missing")))).toBe("NOT_FOUND");
  });
  it("rejects bad input", async () => {
    for (const bad of ["", 5, undefined, "a\0b"]) expect(await code(store.resolve(bad)), String(bad)).toBe("BAD_ARGUMENT");
  });
  it.skipIf(process.platform !== "win32")("rejects an unremembered UNC path without touching the network", async () => {
    const unc = path.win32.sep + path.win32.sep + "192.0.2.1" + path.win32.sep + "share";
    const started = Date.now();
    expect(await code(store.resolve(unc))).toBe("BAD_ARGUMENT");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("FolderStore trust", () => {
  it("remembers trusted real paths next to the recent list and keeps them when the list changes", async () => {
    const file = path.join(base, "trust.json");
    const trusting = new FolderStore(file);
    expect(await trusting.isTrusted(one)).toBe(false);
    await trusting.record(one);
    await trusting.trust(one);
    await trusting.trust(one);
    expect(await trusting.isTrusted(one)).toBe(true);
    expect(await trusting.isTrusted(two)).toBe(false);
    await trusting.record(two);
    expect(await new FolderStore(file).isTrusted(one)).toBe(true);
    expect(JSON.parse(await fs.readFile(file, "utf8")).trusted).toEqual([one]);
    expect((await trusting.recent()).map(item => item.path)).toEqual([two, one]);
  });
  it("takes the trust back when a folder is forgotten", async () => {
    const file = path.join(base, "forget.json");
    const forgetting = new FolderStore(file);
    await forgetting.record(one); await forgetting.trust(one);
    await forgetting.forget(one);
    expect(await forgetting.isTrusted(one)).toBe(false);
  });
  it("reads files written before trust existed", async () => {
    const file = path.join(base, "legacy.json");
    await fs.writeFile(file, JSON.stringify({ folders: [{ path: one, lastOpenedAt: 1 }] }));
    const legacy = new FolderStore(file);
    expect(await legacy.isTrusted(one)).toBe(false);
    expect((await legacy.recent()).map(item => item.path)).toEqual([one]);
  });
  it("does not lose writes made through two stores on the same file", async () => {
    const file = path.join(base, "shared.json");
    const app = new FolderStore(file), host = new FolderStore(file);
    await Promise.all([app.record(one), host.trust(two), app.record(two), host.trust(one)]);
    expect(await host.isTrusted(one)).toBe(true);
    expect(await host.isTrusted(two)).toBe(true);
    expect((await app.recent()).map(item => item.path).sort()).toEqual([one, two].sort());
  });
});

describe("FolderStore read failures", () => {
  it("keeps what it knew and never overwrites the file when the file cannot be read", async () => {
    const file = path.join(base, "busy.json");
    const busy = new FolderStore(file);
    await busy.record(one);
    expect((await busy.recent()).map(item => item.path)).toEqual([one]);
    // The file becomes unreadable (here: a directory stands in its place, so every read fails with a non-ENOENT error).
    await fs.rename(file, file + ".bak");
    await fs.mkdir(file);
    expect((await busy.recent()).map(item => item.path)).toEqual([one]);
    await expect(busy.record(two)).rejects.toThrow(/could not be read/);
    await expect(busy.trust(one)).rejects.toThrow(/could not be read/);
    expect((await fs.stat(file)).isDirectory()).toBe(true);
    // Readable again: the saved list is still there and writes work.
    await fs.rmdir(file);
    await fs.rename(file + ".bak", file);
    await busy.record(two);
    expect((await busy.recent()).map(item => item.path)).toEqual([two, one]);
  });

  it("sets a damaged file aside instead of deleting it", async () => {
    const file = path.join(base, "damaged.json");
    await fs.writeFile(file, "{ broken");
    const damaged = new FolderStore(file);
    expect(await damaged.recent()).toEqual([]);
    const names = (await fs.readdir(base)).filter(name => name.startsWith("damaged.json.corrupt-"));
    expect(names).toHaveLength(1);
    expect(await fs.readFile(path.join(base, names[0]), "utf8")).toBe("{ broken");
    await damaged.record(one);
    expect((await damaged.recent()).map(item => item.path)).toEqual([one]);
  });
});
