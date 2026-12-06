/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { TerminalInfo } from "../../../shared/desktopApi";
import {
  AckBatcher, chunkInput, DEFAULT_TERMINAL_SETTINGS, exitMessage, initialTerminalTabs, isTerminalSettings, terminalTabsReducer,
} from "./terminalModel";

const info = (id: string, extra: Partial<TerminalInfo> = {}): TerminalInfo =>
  ({ id, title: "PowerShell", profile: "powershell", cwd: "C:\\x", cols: 80, rows: 24, alive: true, createdAt: 1, ...extra });

describe("terminal tabs reducer", () => {
  it("re-attaches existing terminals and activates the newest", () => {
    const state = terminalTabsReducer(initialTerminalTabs, { type: "init", infos: [info("t1"), info("t2", { alive: false, exitCode: 1 })] });
    expect(state.tabs.map(tab => [tab.id, tab.replay, tab.alive])).toEqual([["t1", true, true], ["t2", true, false]]);
    expect(state.active).toBe("t2");
    expect(terminalTabsReducer(initialTerminalTabs, { type: "init", infos: [] }).active).toBeNull();
  });
  it("adds new terminals without replay and ignores duplicates", () => {
    let state = terminalTabsReducer(initialTerminalTabs, { type: "add", info: info("t1") });
    expect(state.tabs[0].replay).toBe(false);
    expect(state.active).toBe("t1");
    const same = terminalTabsReducer(state, { type: "add", info: info("t1") });
    expect(same).toBe(state);
    state = terminalTabsReducer(state, { type: "add", info: info("t2") });
    expect(state.active).toBe("t2");
  });
  it("removes tabs and picks a neighbour", () => {
    let state = initialTerminalTabs;
    for (const id of ["t1", "t2", "t3"]) state = terminalTabsReducer(state, { type: "add", info: info(id) });
    state = terminalTabsReducer(state, { type: "select", id: "t2" });
    state = terminalTabsReducer(state, { type: "remove", id: "t2" });
    expect(state.tabs.map(tab => tab.id)).toEqual(["t1", "t3"]);
    expect(state.active).toBe("t3");
    state = terminalTabsReducer(state, { type: "remove", id: "t1" });
    expect(state.active).toBe("t3");
    state = terminalTabsReducer(state, { type: "remove", id: "t3" });
    expect(state).toEqual({ tabs: [], active: null });
    expect(terminalTabsReducer(state, { type: "remove", id: "zz" })).toBe(state);
  });
  it("marks exits and swaps a restarted terminal into the same slot", () => {
    let state = terminalTabsReducer(initialTerminalTabs, { type: "add", info: info("t1") });
    state = terminalTabsReducer(state, { type: "add", info: info("t2") });
    state = terminalTabsReducer(state, { type: "exited", id: "t1", exitCode: 3 });
    expect(state.tabs[0]).toMatchObject({ alive: false, exitCode: 3 });
    state = terminalTabsReducer(state, { type: "select", id: "t1" });
    state = terminalTabsReducer(state, { type: "replace", id: "t1", info: info("t9") });
    expect(state.tabs.map(tab => tab.id)).toEqual(["t9", "t2"]);
    expect(state.tabs[0].alive).toBe(true);
    expect(state.active).toBe("t9");
    expect(terminalTabsReducer(state, { type: "cycle", delta: 1 }).active).toBe("t2");
    expect(terminalTabsReducer(state, { type: "cycle", delta: -1 }).active).toBe("t2");
  });
  it("words the exit state", () => {
    expect(exitMessage(0)).toBe("Process exited with code 0");
    expect(exitMessage(null)).toBe("Process exited");
    expect(exitMessage(undefined)).toBe("Process exited");
  });
});

describe("terminal settings", () => {
  it("validates stored data", () => {
    expect(isTerminalSettings(DEFAULT_TERMINAL_SETTINGS)).toBe(true);
    expect(isTerminalSettings({ ...DEFAULT_TERMINAL_SETTINGS, profile: "git-bash" })).toBe(true);
    expect(isTerminalSettings({ ...DEFAULT_TERMINAL_SETTINGS, scrollback: 5 })).toBe(false);
    expect(isTerminalSettings({ ...DEFAULT_TERMINAL_SETTINGS, cursorStyle: "x" })).toBe(false);
    expect(isTerminalSettings(null)).toBe(false);
    expect(isTerminalSettings("x")).toBe(false);
  });
});

describe("input and flow control", () => {
  it("chunks pasted input under the write limit without splitting surrogate pairs", () => {
    expect(chunkInput("")).toEqual([]);
    expect(chunkInput("abc", 5)).toEqual(["abc"]);
    expect(chunkInput("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    const emoji = "a\u{1F600}b\u{1F600}c";
    const parts = chunkInput(emoji, 2);
    expect(parts.join("")).toBe(emoji);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(2);
    expect(chunkInput("x".repeat(70_000)).map(part => part.length)).toEqual([65_536, 4_464]);
  });
  it("batches acknowledgements until the threshold or a flush", () => {
    const sent: number[] = [];
    const batch = new AckBatcher(chars => sent.push(chars), 100);
    batch.add(40); batch.add(40);
    expect(sent).toEqual([]);
    expect(batch.waiting).toBe(80);
    batch.add(30);
    expect(sent).toEqual([110]);
    batch.add(5);
    batch.flush();
    batch.flush();
    expect(sent).toEqual([110, 5]);
  });
});
