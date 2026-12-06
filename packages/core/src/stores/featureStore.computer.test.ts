/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { FeatureStore } from "./featureStore";
import type { FeatureConfig } from "./featureStore";
import { DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE } from "../agent/computer/types";

vi.mock("vscode", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} } }));

function storeWith(saved: Partial<FeatureConfig> = {}) {
  let state: Partial<FeatureConfig> = saved;
  const context = { globalState: {
    get: (key: string) => key === "ocursor.features" ? state : undefined,
    update: async (key: string, value: Partial<FeatureConfig>) => { if (key === "ocursor.features") state = value; },
  } } as unknown as ConstructorParameters<typeof FeatureStore>[0];
  return { store: new FeatureStore(context), saved: () => state };
}

describe("computerUse feature settings", () => {
  it("is off with safe defaults for configs saved before the feature existed", () => {
    const { store } = storeWith({});
    expect(store.get().computerUse).toEqual(DEFAULT_COMPUTER_USE);
    expect(store.get().computerUse.enabled).toBe(false);
    expect(store.get().computerUse.blockedApps).toEqual([...DEFAULT_BLOCKED_APPS]);
  });
  it("round trips a saved object and applies it live", async () => {
    const { store, saved } = storeWith({});
    await store.set({ computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true, approval: "new-apps", allowedApps: ["notepad"], maxEdge: 1024 } });
    expect(store.get().computerUse).toMatchObject({ enabled: true, approval: "new-apps", allowedApps: ["notepad"], maxEdge: 1024 });
    expect((saved().computerUse as typeof DEFAULT_COMPUTER_USE).enabled).toBe(true);
  });
  it("normalises on write and on read, so a hand-edited or hostile value cannot get through", async () => {
    const { store, saved } = storeWith({ computerUse: { enabled: true, maxEdge: 10, approval: "yolo", emergencyShortcut: "Ctrl+Alt+Delete" } as never });
    expect(store.get().computerUse).toMatchObject({ enabled: true, maxEdge: 512, approval: "ask", emergencyShortcut: DEFAULT_COMPUTER_USE.emergencyShortcut });
    await store.set({ computerUse: { ...DEFAULT_COMPUTER_USE, quality: 5000, saveScreenshots: true, screenshotFolder: "" } });
    expect(store.get().computerUse).toMatchObject({ quality: 95, saveScreenshots: false });
    expect((saved().computerUse as typeof DEFAULT_COMPUTER_USE).quality).toBe(95);
  });
  it("is replaced as a whole object and survives unrelated feature changes", async () => {
    const { store } = storeWith({});
    await store.set({ computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true, allowedApps: ["a"] } });
    await store.set({ motion: "reduced" });
    expect(store.get().computerUse).toMatchObject({ enabled: true, allowedApps: ["a"] });
    await store.set({ computerUse: { ...store.get().computerUse, allowedApps: [] } });
    expect(store.get().computerUse.allowedApps).toEqual([]);
    expect(store.get().computerUse.enabled).toBe(true);
  });
  it("fires a change notification", async () => {
    const { store } = storeWith({});
    const fired = vi.fn();
    (store as unknown as { _onDidChange: { fire: () => void } })._onDidChange.fire = fired;
    await store.set({ computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true } });
    expect(fired).toHaveBeenCalled();
  });
});
