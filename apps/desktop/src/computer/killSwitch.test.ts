/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { KillSwitch, type ShortcutApi } from "./killSwitch";

function fakeApi(taken = new Set<string>()) {
  const registered = new Map<string, () => void>();
  const api: ShortcutApi = {
    register: (accelerator, callback) => { if (taken.has(accelerator)) return false; if (accelerator === "bad") throw new TypeError("bad accelerator"); registered.set(accelerator, callback); return true; },
    unregister: accelerator => { registered.delete(accelerator); },
  };
  return { api, registered };
}

describe("KillSwitch", () => {
  it("registers only while armed and fires the callback", () => {
    const { api, registered } = fakeApi();
    const ks = new KillSwitch(api);
    let fired = 0;
    expect(ks.registered).toBe(false);
    expect(ks.arm("Ctrl+Alt+Shift+Backspace", () => fired++)).toBe(true);
    expect(ks.registered).toBe(true);
    registered.get("Ctrl+Alt+Shift+Backspace")!();
    expect(fired).toBe(1);
    ks.disarm();
    expect(registered.size).toBe(0);
    expect(ks.registered).toBe(false);
  });
  it("re-arming with another accelerator replaces the old one", () => {
    const { api, registered } = fakeApi();
    const ks = new KillSwitch(api);
    ks.arm("Ctrl+Alt+A", () => undefined);
    ks.arm("Ctrl+Alt+B", () => undefined);
    expect([...registered.keys()]).toEqual(["Ctrl+Alt+B"]);
    expect(ks.arm("Ctrl+Alt+B", () => undefined)).toBe(true);
  });
  it("reports a shortcut owned by another app or invalid without throwing", () => {
    const { api } = fakeApi(new Set(["Taken"]));
    const ks = new KillSwitch(api);
    expect(ks.arm("Taken", () => undefined)).toBe(false);
    expect(ks.registered).toBe(false);
    expect(ks.arm("bad", () => undefined)).toBe(false);
  });
  it("probe checks availability and leaves nothing registered", () => {
    const { api, registered } = fakeApi(new Set(["Taken"]));
    const ks = new KillSwitch(api);
    expect(ks.probe("Free")).toBe(true);
    expect(registered.size).toBe(0);
    expect(ks.probe("Taken")).toBe(false);
  });
});
