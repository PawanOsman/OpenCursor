/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("electron", () => ({ ipcMain: { handle() {}, on() {} } }));
const { UiPrefsStore } = await import("./uiPrefs");

async function tempFile(): Promise<string> {
  return path.join(await fs.mkdtemp(path.join(os.tmpdir(), "oc-prefs-")), "ui-prefs.json");
}

describe("UiPrefsStore", () => {
  it("keeps values across a restart", async () => {
    const file = await tempFile();
    const store = new UiPrefsStore(file);
    store.set("sidebar.v2", { groupBy: "folder", sortBy: "name" });
    await store.flush();
    const again = new UiPrefsStore(file);
    await again.load();
    expect(again.all()).toEqual({ "sidebar.v2": { groupBy: "folder", sortBy: "name" } });
  });
  it("removes an entry on null and rejects bad names, oversized values and too many keys", async () => {
    const store = new UiPrefsStore(await tempFile());
    store.set("dock", { a: 1 });
    store.set("dock", null);
    expect(store.all()).toEqual({});
    expect(() => store.set("Bad Name", 1)).toThrow(/BAD_ARGUMENT/);
    expect(() => store.set("big", "x".repeat(300 * 1024))).toThrow(/too large/);
    for (let i = 0; i < 64; i++) store.set(`k${i}`, i);
    expect(() => store.set("one-more", 1)).toThrow(/Too many/);
  });
  it("sets a damaged file aside and starts empty", async () => {
    const file = await tempFile();
    await fs.writeFile(file, "{not json");
    const store = new UiPrefsStore(file);
    await store.load();
    expect(store.all()).toEqual({});
    expect((await fs.readdir(path.dirname(file))).some(name => name.includes(".corrupt-"))).toBe(true);
  });
});
