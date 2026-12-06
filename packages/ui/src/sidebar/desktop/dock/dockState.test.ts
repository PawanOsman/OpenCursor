/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { dockReducer, initialDock, isPersistedDock, persistedOf, type DockAction, type DockModel } from "./dockState";
import { isDockShortcut, matchDockShortcut } from "./shortcuts";

const run = (actions: DockAction[], from: DockModel = initialDock()) => actions.reduce(dockReducer, from);

describe("dock reducer", () => {
  it("opens panes in order without duplicates and closes them", () => {
    let state = run([{ type: "open", id: "files" }, { type: "open", id: "terminal" }, { type: "open", id: "files" }]);
    expect(state.open).toEqual(["files", "terminal"]);
    state = run([{ type: "close", id: "files" }], state);
    expect(state.open).toEqual(["terminal"]);
    expect(run([{ type: "toggle", id: "terminal" }], state).open).toEqual([]);
    expect(run([{ type: "toggle", id: "tasks" }], state).open).toEqual(["terminal", "tasks"]);
  });
  it("expands only open panes and collapses when the pane closes or another opens", () => {
    let state = run([{ type: "open", id: "files" }, { type: "open", id: "browser" }, { type: "expand", id: "browser" }]);
    expect(state.expanded).toBe("browser");
    expect(run([{ type: "expand", id: "tasks" }], state).expanded).toBe("browser");
    expect(run([{ type: "open", id: "terminal" }], state).expanded).toBeNull();
    expect(run([{ type: "open", id: "browser" }], state).expanded).toBe("browser");
    state = run([{ type: "close", id: "browser" }], state);
    expect(state.expanded).toBeNull();
    expect(run([{ type: "expand", id: null }], state).expanded).toBeNull();
  });
  it("delivers open requests with a fresh nonce and forgets them with the pane", () => {
    let state = run([{ type: "open", id: "files", arg: { kind: "file", path: "a.ts" } }]);
    const first = state.requests.files!;
    expect(first.arg).toEqual({ kind: "file", path: "a.ts" });
    state = run([{ type: "open", id: "files", arg: { kind: "file", path: "a.ts" } }], state);
    expect(state.requests.files!.nonce).toBeGreaterThan(first.nonce);
    state = run([{ type: "open", id: "files" }], state);
    expect(state.requests.files!.nonce).toBe(state.nonce);
    state = run([{ type: "close", id: "files" }, { type: "open", id: "files" }], state);
    expect(state.requests.files).toBeUndefined();
  });
  it("never holds more than five panes", () => {
    const state = run((["terminal", "changes", "browser", "files", "tasks"] as const).map(id => ({ type: "open", id }) as const));
    expect(state.open).toHaveLength(5);
    expect(dockReducer(state, { type: "open", id: "terminal" })).toBe(state);
  });
  it("forgets sizes of columns that changed, keeps the others", () => {
    let state = run([{ type: "open", id: "terminal" }, { type: "open", id: "files" }, { type: "open", id: "browser" }]);
    state = run([{ type: "columnGrow", grow: [2, 1] }, { type: "rowSplit", column: 0, split: 0.3 }], state);
    expect(state.rowSplit[0]).toBe(0.3);
    const more = run([{ type: "open", id: "tasks" }], state);
    expect(more.rowSplit[0]).toBe(0.3);
    expect(more.columnGrow).toEqual([2, 1]);
    const fewer = run([{ type: "close", id: "browser" }], state);
    expect(fewer.columnGrow).toEqual([]);
    expect(fewer.rowSplit[0]).toBe(0.3);
    expect(run([{ type: "close", id: "files" }], state).rowSplit).toEqual({});
  });
  it("resets the size when the dock changes axis", () => {
    let state = run([{ type: "size", size: 500 }]);
    expect(run([{ type: "position", position: "left" }], state).size).toBe(500);
    state = run([{ type: "position", position: "bottom" }], state);
    expect(state.position).toBe("bottom");
    expect(state.size).toBeNull();
  });
  it("sanitizes split and grow input and resets the layout", () => {
    let state = run([{ type: "rowSplit", column: 0, split: 5 }, { type: "columnGrow", grow: [1, Number.NaN] }, { type: "size", size: 400.4 }]);
    expect(state.rowSplit[0]).toBe(0.95);
    expect(state.columnGrow).toEqual([]);
    expect(state.size).toBe(400);
    state = run([{ type: "rowSplit", column: 0, split: null }, { type: "reset" }], state);
    expect(state.rowSplit).toEqual({});
    expect(state.size).toBeNull();
  });
});

describe("dock persistence", () => {
  it("accepts only well-formed stored layouts and starts with no open panes", () => {
    const stored = { position: "left", size: 500, columnGrow: [1, 2], rowSplit: { 0: 0.4 } };
    expect(isPersistedDock(stored)).toBe(true);
    expect(isPersistedDock({ ...stored, position: "middle" })).toBe(false);
    expect(isPersistedDock({ ...stored, size: 5 })).toBe(false);
    expect(isPersistedDock({ ...stored, columnGrow: [0] })).toBe(false);
    expect(isPersistedDock({ ...stored, rowSplit: { x: 0.4 } })).toBe(false);
    expect(isPersistedDock({ ...stored, rowSplit: { 0: 1 } })).toBe(false);
    expect(isPersistedDock(null)).toBe(false);
    const state = initialDock(stored as never);
    expect(state.open).toEqual([]);
    expect(persistedOf(state)).toEqual(stored);
  });
});

const key = (init: Partial<Parameters<typeof matchDockShortcut>[0]> & { key: string }) => ({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...init });

describe("dock shortcuts", () => {
  it("maps the documented combinations", () => {
    expect(matchDockShortcut(key({ key: "`", code: "Backquote" }))).toEqual({ kind: "toggle", pane: "terminal" });
    expect(matchDockShortcut(key({ key: "D", shiftKey: true }))).toEqual({ kind: "toggle", pane: "changes" });
    expect(matchDockShortcut(key({ key: "P", shiftKey: true }))).toEqual({ kind: "toggle", pane: "browser" });
    expect(matchDockShortcut(key({ key: "F", shiftKey: true }))).toEqual({ kind: "toggle", pane: "files" });
    expect(matchDockShortcut(key({ key: "\\", code: "Backslash" }))).toEqual({ kind: "close-focused" });
    expect(matchDockShortcut(key({ key: "|", code: "Backslash", shiftKey: true }))).toEqual({ kind: "expand-focused" });
    expect(matchDockShortcut(key({ key: "d", ctrlKey: false, metaKey: true, shiftKey: true }))).toEqual({ kind: "toggle", pane: "changes" });
  });
  it("leaves composer, terminal and browser keys alone", () => {
    for (const event of [
      key({ key: "`", code: "Backquote", shiftKey: true }), // new terminal, owned by the terminal pane
      key({ key: "l" }), key({ key: "p" }), key({ key: "f" }), key({ key: "d" }), key({ key: "c" }), key({ key: "Enter" }),
      key({ key: "D", shiftKey: true, altKey: true }), key({ key: "D", shiftKey: true, ctrlKey: false }),
      key({ key: "D", shiftKey: true, ctrlKey: true, metaKey: true }),
    ]) expect(isDockShortcut(event)).toBe(false);
  });
});
