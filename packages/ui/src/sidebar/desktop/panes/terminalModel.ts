/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure logic of the terminal pane: tab state machine, persisted settings and the
// input/ack helpers. No React, no xterm, no window.desktop.
import { DESKTOP_LIMITS, type TerminalInfo } from "../../../shared/desktopApi";

// ---------------------------------------------------------------- tabs

export interface TerminalTab {
  id: string;
  title: string;
  profile: string;
  alive: boolean;
  exitCode?: number | null;
  /** Folder the shell was started in; it stays there when the app switches folders. */
  cwd?: string;
  /** Host terminal (no folder): the SSH host it runs on; restart reopens the same host. */
  hostId?: string;
  /** Re-attached terminal: its retained output is replayed. Terminals created by this pane start empty. */
  replay: boolean;
}

export interface TerminalTabsState { tabs: TerminalTab[]; active: string | null }

export type TerminalTabsAction =
  | { type: "init"; infos: TerminalInfo[] }
  | { type: "add"; info: TerminalInfo }
  | { type: "replace"; id: string; info: TerminalInfo }
  | { type: "remove"; id: string }
  | { type: "select"; id: string }
  | { type: "cycle"; delta: 1 | -1 }
  | { type: "exited"; id: string; exitCode: number | null };

export const initialTerminalTabs: TerminalTabsState = { tabs: [], active: null };

const tabOf = (info: TerminalInfo, replay: boolean): TerminalTab =>
  ({ id: info.id, title: info.title, profile: info.profile, alive: info.alive, exitCode: info.exitCode, cwd: info.cwd, ...(info.hostId ? { hostId: info.hostId } : {}), replay });

export function terminalTabsReducer(state: TerminalTabsState, action: TerminalTabsAction): TerminalTabsState {
  switch (action.type) {
    case "init": {
      const tabs = action.infos.map(info => tabOf(info, true));
      return { tabs, active: tabs.length ? tabs[tabs.length - 1].id : null };
    }
    case "add":
      if (state.tabs.some(tab => tab.id === action.info.id)) return state;
      return { tabs: [...state.tabs, tabOf(action.info, false)], active: action.info.id };
    case "replace": {
      if (!state.tabs.some(tab => tab.id === action.id)) return state;
      return {
        tabs: state.tabs.map(tab => tab.id === action.id ? tabOf(action.info, false) : tab),
        active: state.active === action.id ? action.info.id : state.active,
      };
    }
    case "remove": {
      const at = state.tabs.findIndex(tab => tab.id === action.id);
      if (at < 0) return state;
      const tabs = state.tabs.filter(tab => tab.id !== action.id);
      const active = state.active === action.id ? (tabs.length ? tabs[Math.min(at, tabs.length - 1)].id : null) : state.active;
      return { tabs, active };
    }
    case "select":
      return state.tabs.some(tab => tab.id === action.id) && state.active !== action.id ? { ...state, active: action.id } : state;
    case "cycle": {
      if (state.tabs.length < 2) return state;
      const at = state.tabs.findIndex(tab => tab.id === state.active);
      return { ...state, active: state.tabs[(at + action.delta + state.tabs.length) % state.tabs.length].id };
    }
    case "exited":
      if (!state.tabs.some(tab => tab.id === action.id)) return state;
      return { ...state, tabs: state.tabs.map(tab => tab.id === action.id ? { ...tab, alive: false, exitCode: action.exitCode } : tab) };
  }
}

export function exitMessage(exitCode: number | null | undefined): string {
  return exitCode == null ? "Process exited" : `Process exited with code ${exitCode}`;
}

// ---------------------------------------------------------------- settings

export type CursorStyle = "block" | "bar" | "underline";
export const SCROLLBACK_CHOICES = [1_000, 10_000, 100_000] as const;

export interface TerminalSettings {
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  scrollback: number;
  copyOnSelect: boolean;
  /** Profile id new terminals start with (undefined: the machine default). */
  profile?: string;
}

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = { cursorStyle: "block", cursorBlink: true, scrollback: 10_000, copyOnSelect: false };

export function isTerminalSettings(value: unknown): value is TerminalSettings {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (v.cursorStyle === "block" || v.cursorStyle === "bar" || v.cursorStyle === "underline")
    && typeof v.cursorBlink === "boolean"
    && typeof v.scrollback === "number" && (SCROLLBACK_CHOICES as readonly number[]).includes(v.scrollback)
    && typeof v.copyOnSelect === "boolean"
    && (v.profile === undefined || (typeof v.profile === "string" && v.profile.length <= 40));
}

// ---------------------------------------------------------------- input / flow control

/** Splits pasted input so no single write exceeds what the main process accepts. */
export function chunkInput(data: string, max: number = DESKTOP_LIMITS.terminalWriteChars): string[] {
  if (data.length <= max) return data ? [data] : [];
  const out: string[] = [];
  let at = 0;
  while (at < data.length) {
    let end = Math.min(at + max, data.length);
    // Never cut a surrogate pair in half.
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    if (end <= at) end = Math.min(at + Math.max(1, max), data.length);
    out.push(data.slice(at, end));
    at = end;
  }
  return out;
}

/**
 * Batches the acknowledgements the pty flow control needs: characters are added
 * as xterm finishes parsing them and flushed once enough accumulate (or when
 * flush() is called from a frame callback).
 */
export class AckBatcher {
  private pending = 0;
  constructor(private readonly send: (chars: number) => void, private readonly threshold = 32 * 1024) {}
  add(chars: number): void {
    this.pending += chars;
    if (this.pending >= this.threshold) this.flush();
  }
  flush(): void {
    if (this.pending <= 0) return;
    const chars = this.pending;
    this.pending = 0;
    this.send(chars);
  }
  get waiting(): number { return this.pending; }
}

/** Same folder, ignoring case, separators and trailing slashes (terminal cwds come from the host's spelling). */
export const samePath = (a: string, b: string): boolean => {
  const norm = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
};

/**
 * What to type into a shell to run a code block: an optional `cd` into the directory the block belongs to (a `cwd=` fence
 * attribute; unsafe values were already dropped), then the block's own lines, each ending with Enter.
 */
export function terminalInput(command: string, cwd?: string, shell?: "bash" | "powershell"): string {
  const lines = command.replace(/\r\n?/g, "\n").replace(/\s+$/, "").split("\n");
  const safeCwd = cwd && cwd.length <= 1024 && !/[\r\n"`$%]/.test(cwd) ? cwd : undefined;
  // PowerShell and POSIX shells both take `cd "dir"`; the quoting is the same either way.
  void shell;
  return [...(safeCwd ? [`cd "${safeCwd}"`] : []), ...lines].map(line => line + "\r").join("");
}
