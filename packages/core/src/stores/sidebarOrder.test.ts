/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { SIDEBAR_GROUP_ORDER_KEY, SidebarOrderStore } from "./sidebarOrder";

function memento(initial?: Record<string, unknown>) {
  const values = new Map<string, unknown>(Object.entries(initial ?? {}));
  return {
    values,
    get: <T>(key: string, fallback?: T): T | undefined => values.has(key) ? structuredClone(values.get(key)) as T : fallback,
    update: async (key: string, value: unknown) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); },
  };
}

describe("SidebarOrderStore", () => {
  it("persists a validated order across instances and clears it with an empty list", async () => {
    const m = memento();
    const store = new SidebarOrderStore(m);
    expect(store.get()).toEqual([]);
    await store.set(["folder:a", "pinned", "folder:b", "folder:a", 7]);
    expect(m.values.get(SIDEBAR_GROUP_ORDER_KEY)).toEqual(["folder:a", "folder:b"]);
    expect(new SidebarOrderStore(m).get()).toEqual(["folder:a", "folder:b"]);
    await store.set([]);
    expect(m.values.has(SIDEBAR_GROUP_ORDER_KEY)).toBe(false);
  });
  it("survives corrupt data and notifies only on real changes", async () => {
    expect(new SidebarOrderStore(memento({ [SIDEBAR_GROUP_ORDER_KEY]: "garbage" })).get()).toEqual([]);
    const store = new SidebarOrderStore(memento());
    const listener = vi.fn();
    const sub = store.onDidChange(listener);
    await store.set(["folder:a"]);
    await store.set(["folder:a"]);
    expect(listener).toHaveBeenCalledTimes(1);
    sub.dispose();
    await store.set(["folder:b"]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("SidebarOrderStore.merge", () => {
  it("keeps the slot of groups that are hidden right now", async () => {
    const store = new SidebarOrderStore(memento({ [SIDEBAR_GROUP_ORDER_KEY]: ["folder:a", "folder:h", "folder:b", "folder:c"] }));
    await store.merge(["folder:c", "folder:a", "folder:b"]);
    expect(store.get()).toEqual(["folder:c", "folder:a", "folder:h", "folder:b"]);
    await store.merge([]);
    expect(store.get()).toEqual([]);
  });
});
