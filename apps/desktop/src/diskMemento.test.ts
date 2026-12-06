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
});
