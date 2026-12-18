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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskMemento } from "./diskMemento";

let dir: string, file: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-memento-")); file = path.join(dir, "state.json"); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("DiskMemento", () => {
  it("starts empty when there is no file", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    expect(memento.keys()).toEqual([]);
  });

  it("shows an update to get() immediately, before it is written", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    const pending = memento.update("a", { n: 1 });
    expect(memento.get("a")).toEqual({ n: 1 });
    await pending;
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ a: { n: 1 } });
  });

  it("keeps both of two quick read-modify-write updates", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    // Like FeatureStore.set: read the current value, then write the merged one, twice without waiting.
    const set = (patch: object) => memento.update("features", { ...memento.get<object>("features", {}), ...patch });
    const first = set({ a: 1 });
    const second = set({ b: 2 });
    await Promise.all([first, second]);
    expect(memento.get("features")).toEqual({ a: 1, b: 2 });
    expect(JSON.parse(await fs.readFile(file, "utf8")).features).toEqual({ a: 1, b: 2 });
  });

  it("removes a key when the value is undefined and reloads from disk", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    await memento.update("a", 1); await memento.update("b", 2); await memento.update("a", undefined);
    const again = new DiskMemento(file);
    await again.initialize();
    expect(again.keys()).toEqual(["b"]);
  });

  it("sets a damaged file aside and starts empty instead of failing", async () => {
    await fs.writeFile(file, "{ not json");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const memento = new DiskMemento(file);
    await memento.initialize();
    expect(memento.keys()).toEqual([]);
    expect(memento.quarantinedTo).toMatch(/state\.json\.corrupt-\d+$/);
    expect(await fs.readFile(memento.quarantinedTo!, "utf8")).toBe("{ not json");
    await expect(fs.access(file)).rejects.toThrow();
    await memento.update("a", 1);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ a: 1 });
  });

  it("treats a JSON array like damage", async () => {
    await fs.writeFile(file, "[1,2]");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const memento = new DiskMemento(file);
    await memento.initialize();
    expect(memento.quarantinedTo).toBeDefined();
  });

  it("does not hide a read failure that is not damage", async () => {
    await fs.mkdir(file); // reading a directory fails with EISDIR, not ENOENT
    await expect(new DiskMemento(file).initialize()).rejects.toThrow();
  });

  it("leaves no temp file behind", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    await memento.update("a", 1);
    expect((await fs.readdir(dir)).sort()).toEqual(["state.json"]);
  });

  it("coalesces a burst of updates into one write, and a burst during a write into one more", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    const burst = Array.from({ length: 50 }, (_, i) => memento.update("k" + (i % 5), i));
    expect(memento.writes).toBe(0);
    await Promise.all(burst);
    expect(memento.writes).toBe(1);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ k0: 45, k1: 46, k2: 47, k3: 48, k4: 49 });

    // A write is in progress: everything that arrives meanwhile shares the next one
    const first = memento.update("a", 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(memento.writes).toBe(2);
    const during = Array.from({ length: 20 }, (_, i) => memento.update("b", i));
    expect(new Set(during).size).toBe(1);
    await first;
    await Promise.all(during);
    expect(memento.writes).toBe(3);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({ a: 1, b: 19 });
  });

  it("settles an update only when a write that contains it is on disk", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    for (let i = 0; i < 10; i++) {
      const pending = [memento.update("n", i), memento.update("list", Array.from({ length: i }, (_, j) => j))];
      await pending[i % 2];
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      expect(saved.n).toBe(i);
      expect(saved.list).toHaveLength(i);
    }
  });

  it("flush waits for every update made so far, including one queued behind a write", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    await memento.flush(); // nothing pending
    void memento.update("a", 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    void memento.update("b", 2);
    await memento.flush();
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ a: 1, b: 2 });
    expect((await fs.readdir(dir)).sort()).toEqual(["state.json"]);
  });

  it("rejects the updates of a failed write and saves them with the next one", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    await fs.mkdir(file); // the state file cannot replace a directory
    const failed = [memento.update("a", 1), memento.update("b", 2)];
    await expect(failed[0]).rejects.toThrow();
    await expect(failed[1]).rejects.toThrow();
    expect(memento.get("a")).toBe(1);
    await fs.rm(file, { recursive: true });
    await fs.rm(file + ".tmp", { force: true });
    await memento.update("c", 3);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("copies an object once for all readers of a key, and again only after that key is updated", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    const input = { list: [1, 2], nested: { on: true } };
    await memento.update("cfg", input);
    await memento.update("other", { x: 1 });
    const read = memento.get<typeof input>("cfg")!;
    expect(read).toEqual(input);
    expect(read).not.toBe(input);
    expect(memento.get("cfg")).toBe(read);
    // Another key does not disturb it; its own update does
    await memento.update("other", { x: 2 });
    expect(memento.get("cfg")).toBe(read);
    await memento.update("cfg", { ...input, list: [3] });
    expect(memento.get("cfg")).not.toBe(read);
    expect(memento.get("cfg")).toEqual({ list: [3], nested: { on: true } });
    // Plain values need no copy; a missing key gives the fallback
    await memento.update("name", "x");
    expect(memento.get("name")).toBe("x");
    expect(memento.get("none", 7)).toBe(7);
    await memento.update("nothing", null);
    expect(memento.get("nothing", 7)).toBeNull();
  });

  it("never saves what a caller changed in a value it read or in a value it passed in", async () => {
    const memento = new DiskMemento(file);
    await memento.initialize();
    const input = { list: [1] };
    await memento.update("cfg", input);
    input.list.push(2);
    memento.get<typeof input>("cfg")!.list.push(3);
    await memento.update("other", 1);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ cfg: { list: [1] }, other: 1 });
    const again = new DiskMemento(file);
    await again.initialize();
    expect(again.get("cfg")).toEqual({ list: [1] });
  });
});
