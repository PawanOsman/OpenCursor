/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// One xterm.js instance bound to one PTY of the main process. The view owns the
// renderer half of the protocol: input -> terminal.write, terminal.onData ->
// term.write (+ batched acks for flow control), fit -> terminal.resize.
// Disposing the view never kills the shell; the pane decides that.
// xterm.js itself is not part of the page's start-up script: it arrives through xtermLoader.ts the first time a view mounts.
// Only types may be imported from "@xterm/*" here.
import * as React from "react";
import type { ITheme, Terminal } from "@xterm/xterm";
import { DESKTOP_LIMITS, errorText, getDesktopApi } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import { isDockShortcut } from "../dock/shortcuts";
import { insertComposerText } from "../sessionContext";
import { AckBatcher, chunkInput, exitMessage, type TerminalSettings, type TerminalTab } from "./terminalModel";
import { loadedXterm, loadXterm, type XtermModule } from "./xtermLoader";

export interface TerminalViewHandle {
  focus(): void;
  clear(): void;
  selection(): string;
  selectAll(): void;
}

export interface TerminalViewProps {
  tab: TerminalTab;
  /** This tab is the selected one (the others stay mounted but hidden so their screen survives). */
  active: boolean;
  /** The pane itself is on screen. */
  visible: boolean;
  settings: TerminalSettings;
  register(id: string, handle: TerminalViewHandle | null): void;
  onRestart(id: string): void;
  onCloseTab(id: string): void;
}

// ---------------------------------------------------------------- theme

const DARK_ANSI = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#e5e5e5"];
const LIGHT_ANSI = ["#000000", "#cd3131", "#00bc00", "#949800", "#0451a5", "#bc05bc", "#0598bc", "#555555", "#666666", "#cd3131", "#14ce14", "#b5ba00", "#0451a5", "#bc05bc", "#0598bc", "#a5a5a5"];
const ANSI_NAMES = ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White", "BrightBlack", "BrightRed", "BrightGreen", "BrightYellow", "BrightBlue", "BrightMagenta", "BrightCyan", "BrightWhite"];

let canvas: CanvasRenderingContext2D | null | undefined;
/** Any CSS colour -> "#rrggbb" / "rgba(...)" (xterm cannot parse color-mix() or color()). undefined when unparsable (jsdom). */
function serializeColor(color: string): string | undefined {
  try {
    if (canvas === undefined) canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return undefined;
    canvas.fillStyle = "#000000";
    canvas.fillStyle = color;
    return canvas.fillStyle;
  } catch { return undefined; }
}

const luminance = (hex: string): number => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return 0;
  return (0.2126 * parseInt(m[1], 16) + 0.7152 * parseInt(m[2], 16) + 0.0722 * parseInt(m[3], 16)) / 255;
};

/** Builds the xterm theme from our CSS variables (and the VS Code terminal ones when a theme defines them). */
export function readTerminalTheme(reference: HTMLElement): ITheme {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;width:0;height:0";
  reference.appendChild(probe);
  const color = (expression: string, fallback: string): string => {
    probe.style.color = "";
    probe.style.color = expression;
    return serializeColor(getComputedStyle(probe).color) ?? fallback;
  };
  try {
    const background = color("var(--terminal-bg, var(--bg, #181818))", "#181818");
    const dark = luminance(background) < 0.5;
    const foreground = color("var(--terminal-fg, var(--fg, #cccccc))", dark ? "#cccccc" : "#333333");
    const fallbackAnsi = dark ? DARK_ANSI : LIGHT_ANSI;
    const ansi = ANSI_NAMES.map((name, index) => color(`var(--vscode-terminal-ansi${name}, ${fallbackAnsi[index]})`, fallbackAnsi[index]));
    return {
      background,
      foreground,
      cursor: color("var(--vscode-terminalCursor-foreground, var(--fg, #cccccc))", foreground),
      cursorAccent: background,
      selectionBackground: color("var(--vscode-terminal-selectionBackground, color-mix(in srgb, var(--fg, #cccccc) 25%, transparent))", dark ? "#ffffff40" : "#00000030"),
      black: ansi[0], red: ansi[1], green: ansi[2], yellow: ansi[3], blue: ansi[4], magenta: ansi[5], cyan: ansi[6], white: ansi[7],
      brightBlack: ansi[8], brightRed: ansi[9], brightGreen: ansi[10], brightYellow: ansi[11], brightBlue: ansi[12], brightMagenta: ansi[13], brightCyan: ansi[14], brightWhite: ansi[15],
    };
  } finally { probe.remove(); }
}

function readFontFamily(reference: HTMLElement): string {
  const value = getComputedStyle(reference).getPropertyValue("--mono").trim();
  return value || 'ui-monospace, "Cascadia Code", Consolas, monospace';
}

const clamp = (value: number, [min, max]: readonly [number, number] | readonly number[]) => Math.max(min, Math.min(max, Math.round(value)));
const isWindows = () => /win/i.test(typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent);

// ---------------------------------------------------------------- component

export function TerminalView({ tab, active, visible, settings, register, onRestart, onCloseTab }: TerminalViewProps) {
  const { id } = tab;
  const host = React.useRef<HTMLDivElement>(null);
  const termRef = React.useRef<Terminal | null>(null);
  const fitNow = React.useRef<() => void>(() => {});
  const aliveRef = React.useRef(tab.alive);
  const settingsRef = React.useRef(settings);
  const callbacks = React.useRef({ onRestart, onCloseTab });
  aliveRef.current = tab.alive;
  settingsRef.current = settings;
  callbacks.current = { onRestart, onCloseTab };
  const [menu, setMenu] = React.useState<{ x: number; y: number; hasSelection: boolean } | null>(null);
  const menuAnchor = React.useRef<HTMLSpanElement>(null);
  // xterm.js: present at once when another view already loaded it, otherwise fetched below.
  const [lib, setLib] = React.useState<XtermModule | null>(() => loadedXterm() ?? null);
  const [loadFailure, setLoadFailure] = React.useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = React.useState(0);
  /** Output that arrived before the terminal existed, and where output goes once it does. */
  const stream = React.useRef<{ queued: string[]; sink: ((data: string) => void) | null }>({ queued: [], sink: null });

  React.useEffect(() => {
    if (lib) return;
    let live = true;
    loadXterm().then(
      module => { if (live) { setLoadFailure(null); setLib(module); } },
      error => { if (live) setLoadFailure(errorText(error)); },
    );
    return () => { live = false; };
  }, [lib, loadAttempt]);

  // Listen to the PTY from the first render on: what the shell prints while xterm.js is still loading is kept and written
  // once the terminal exists. (Declared before the effect below, so it subscribes first and unsubscribes first.)
  React.useEffect(() => {
    const pty = getDesktopApi()?.terminal;
    if (!pty) return;
    const state: { queued: string[]; sink: ((data: string) => void) | null } = { queued: [], sink: null };
    stream.current = state;
    const off = pty.onData(event => {
      if (event.id !== id) return;
      if (state.sink) state.sink(event.data); else state.queued.push(event.data);
    });
    return () => {
      off();
      // Output that never reached a terminal must still be acknowledged, or the pty would stay paused for the next pane.
      const unseen = state.queued.reduce((total, chunk) => total + chunk.length, 0);
      state.queued.length = 0;
      if (unseen > 0) pty.ack(id, unseen);
    };
  }, [id]);

  // Create xterm once per PTY id (as soon as xterm.js is here) and wire it up.
  React.useEffect(() => {
    const api = getDesktopApi();
    const element = host.current;
    if (!api || !element || !lib) return;
    const pty = api.terminal;

    const initial = settingsRef.current;
    const term = new lib.Terminal({
      fontFamily: readFontFamily(element),
      fontSize: 13,
      cursorBlink: initial.cursorBlink,
      cursorStyle: initial.cursorStyle,
      scrollback: initial.scrollback,
      allowProposedApi: false,
      theme: readTerminalTheme(element),
      windowsPty: isWindows() ? { backend: "conpty" } : undefined,
    });
    const fit = new lib.FitAddon();
    term.loadAddon(fit);
    term.open(element);
    termRef.current = term;

    // ---- size
    const sent = { cols: 0, rows: 0 };
    const doFit = () => {
      if (!element.offsetWidth || !element.offsetHeight) return;
      try {
        const dims = fit.proposeDimensions();
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
        const cols = clamp(dims.cols, DESKTOP_LIMITS.terminalCols), rows = clamp(dims.rows, DESKTOP_LIMITS.terminalRows);
        if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
        if (cols !== sent.cols || rows !== sent.rows) { sent.cols = cols; sent.rows = rows; pty.resize(id, cols, rows); }
      } catch { /* the terminal was disposed or has no layout yet */ }
    };
    fitNow.current = doFit;
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => { clearTimeout(fitTimer); fitTimer = setTimeout(doFit, 50); });
    observer.observe(element);
    const firstFit = requestAnimationFrame(doFit);

    // ---- output (+ flow control)
    let disposed = false;
    let received = 0, acknowledged = 0, ackFrame = 0;
    const acks = new AckBatcher(chars => { acknowledged += chars; pty.ack(id, chars); });
    const flushAcks = () => { ackFrame = 0; acks.flush(); };
    const write = (data: string) => {
      received += data.length;
      term.write(data, () => {
        acks.add(data.length);
        if (!ackFrame && acks.waiting) ackFrame = requestAnimationFrame(flushAcks);
      });
    };
    let ready = !tab.replay;
    const queued: string[] = [];
    const early = stream.current;
    early.sink = data => { if (ready) write(data); else queued.push(data); };
    if (tab.replay) {
      // Produced before the snapshot that attach() returns below, so the replay already contains it.
      early.queued.length = 0;
      const open = () => { ready = true; for (const chunk of queued.splice(0)) write(chunk); };
      pty.attach({ id, cols: term.cols, rows: term.rows }).then(({ buffer }) => {
        if (disposed) return;
        // Whatever arrived before this reply was produced before the snapshot, so the replay already contains it.
        queued.length = 0;
        if (buffer) term.write(buffer);
        open();
      }, () => { if (!disposed) open(); });
    } else {
      for (const chunk of early.queued.splice(0)) write(chunk);
    }

    // ---- input
    const input = term.onData(data => {
      if (!aliveRef.current) {
        // The process is gone: Enter restarts it, Escape closes the tab.
        if (data === "\r") callbacks.current.onRestart(id);
        else if (data === "\x1b") callbacks.current.onCloseTab(id);
        return;
      }
      for (const part of chunkInput(data)) pty.write(id, part);
    });

    // ---- clipboard
    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    const copySelection = () => {
      const text = term.getSelection();
      if (text) void api.system.copyText(text).catch(() => {});
    };
    const selection = term.onSelectionChange(() => {
      if (!settingsRef.current.copyOnSelect || !term.hasSelection()) return;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(copySelection, 250);
    });
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== "keydown") return true;
      if (isDockShortcut(event)) return false;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey && event.key.toLowerCase() === "c" && (term.hasSelection() || event.shiftKey)) {
        copySelection();
        term.clearSelection();
        return false;
      }
      // Paste goes through the browser's own paste event, which xterm turns into a (bracketed) paste.
      if (mod && !event.altKey && event.key.toLowerCase() === "v") return false;
      return true;
    });

    // ---- theme follows the app theme
    let themeFrame = 0;
    const retheme = () => {
      if (themeFrame) return;
      themeFrame = requestAnimationFrame(() => { themeFrame = 0; if (!disposed) term.options.theme = readTerminalTheme(element); });
    };
    const mutations = new MutationObserver(retheme);
    for (const target of [document.documentElement, document.body]) mutations.observe(target, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-vscode-theme-kind"] });
    const scheme = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
    scheme?.addEventListener?.("change", retheme);

    register(id, {
      focus: () => term.focus(),
      clear: () => term.clear(),
      selection: () => term.getSelection(),
      selectAll: () => term.selectAll(),
    });

    return () => {
      disposed = true;
      register(id, null);
      clearTimeout(fitTimer); clearTimeout(copyTimer);
      cancelAnimationFrame(firstFit);
      if (ackFrame) cancelAnimationFrame(ackFrame);
      if (themeFrame) cancelAnimationFrame(themeFrame);
      observer.disconnect(); mutations.disconnect();
      scheme?.removeEventListener?.("change", retheme);
      early.sink = null; input.dispose(); selection.dispose();
      // Output xterm never got to parse must still be acknowledged, or the pty would stay paused for the next pane.
      const outstanding = received - acknowledged;
      if (outstanding > 0) pty.ack(id, outstanding);
      termRef.current = null;
      fitNow.current = () => {};
      term.dispose();
    };
  // The terminal is created once per PTY; settings are applied by the effect below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, lib]);

  React.useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.cursorStyle = settings.cursorStyle;
    term.options.scrollback = settings.scrollback;
  }, [settings.cursorBlink, settings.cursorStyle, settings.scrollback, lib]);

  // Showing the tab/pane again: re-measure (it was display:none, so sizes were 0) and give it the keyboard.
  React.useEffect(() => {
    if (!active || !visible) return;
    const frame = requestAnimationFrame(() => { fitNow.current(); termRef.current?.focus(); });
    return () => cancelAnimationFrame(frame);
  }, [active, visible, lib]);

  const onContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, hasSelection: !!termRef.current?.hasSelection() });
  };

  const items = (): DkMenuItem[] => {
    const term = termRef.current;
    const text = term?.getSelection() ?? "";
    const system = getDesktopApi()?.system;
    return [
      { label: "Copy", icon: "copy", disabled: !text, onSelect: () => { if (text) void system?.copyText(text).catch(() => {}); term?.clearSelection(); term?.focus(); } },
      { label: "Paste", onSelect: () => { term?.focus(); void system?.edit("paste").catch(() => {}); } },
      { label: "Select all", onSelect: () => { term?.selectAll(); term?.focus(); } },
      { kind: "separator" },
      { label: "Add selection to chat", disabled: !text, onSelect: () => { if (text) insertComposerText(`Terminal output:\n${text}`); } },
      { label: "Clear", onSelect: () => { term?.clear(); term?.focus(); } },
    ];
  };

  return (
    <div className="dk-term-view" data-active={active || undefined} style={active ? undefined : { display: "none" }} onContextMenu={onContextMenu}>
      <div className="dk-term-host" ref={host} style={lib ? undefined : { display: "none" }} />
      {!lib && !loadFailure && (
        <div className="dk-term-state" role="status" data-term-load="pending">
          <span className="status-spinner" aria-hidden="true" />
          <span>Starting terminal…</span>
        </div>
      )}
      {!lib && loadFailure && (
        <div className="dk-term-state" role="alert" data-term-load="failed">
          <Icon name="shieldWarning" size={18} />
          <span>The terminal could not be loaded.</span>
          <span className="dk-muted">{loadFailure}</span>
          <button type="button" className="btn-ghost" onClick={() => { setLoadFailure(null); setLoadAttempt(attempt => attempt + 1); }}>Try again</button>
        </div>
      )}
      {!tab.alive && (
        <div className="dk-term-exit" role="status">
          <span className="dk-term-exit-text">{exitMessage(tab.exitCode)}</span>
          <button type="button" className="btn-ghost" onClick={() => onRestart(id)}>Restart</button>
          <button type="button" className="btn-ghost" onClick={() => onCloseTab(id)}>Close</button>
          <span className="dk-muted dk-term-exit-hint">Enter restarts · Esc closes</span>
        </div>
      )}
      {menu && (
        <>
          <span ref={menuAnchor} aria-hidden="true" style={{ position: "fixed", left: menu.x, top: menu.y, width: 0, height: 0 }} />
          <DkMenu anchor={menuAnchor} items={items()} label="Terminal" onClose={reason => { setMenu(null); if (reason !== "outside") termRef.current?.focus(); }} />
        </>
      )}
    </div>
  );
}
