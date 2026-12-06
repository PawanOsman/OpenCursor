/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Chord parsing for the Computer tool: "ctrl+shift+t", "Return", "alt+Left".
// Produces the canonical, lower-case key names the host driver understands and
// refuses everything that could bypass the approval policy or the user's controls.
import { ComputerError } from "./types";

const MODIFIER_ALIASES: Record<string, string> = { ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt", opt: "alt" };
/** Launcher / OS-level keys: Win+R, Cmd+Space, Start search would run commands outside the Shell approval policy. */
const REFUSED_KEYS = new Set(["super", "win", "windows", "meta", "cmd", "command", "cmdorctrl", "commandorcontrol", "lwin", "rwin"]);

const KEY_ALIASES: Record<string, string> = {
  return: "enter", enter: "enter", esc: "escape", escape: "escape",
  del: "delete", delete: "delete", ins: "insert", insert: "insert",
  bksp: "backspace", backspace: "backspace", tab: "tab", space: "space", spacebar: "space",
  home: "home", end: "end", pageup: "pageup", pgup: "pageup", pagedown: "pagedown", pgdn: "pagedown",
  up: "up", down: "down", left: "left", right: "right",
  arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right",
  minus: "-", equal: "=", equals: "=", comma: ",", period: ".", dot: ".", slash: "/", backslash: "\\", semicolon: ";", quote: "'", backquote: "`", grave: "`",
  lbracket: "[", rbracket: "]",
};
const PUNCTUATION = new Set(["-", "=", ",", ".", "/", "\\", ";", "'", "`", "[", "]"]);

export const MAX_CHORD_KEYS = 6;

export interface ParsedChord {
  /** Canonical names, modifiers first (ctrl, alt, shift), then the other keys in the order given. */
  keys: string[];
  modifiers: string[];
  /** Alt+F4: closes the foreground window; policy only allows it on allowed apps. */
  closesWindow: boolean;
}

const MODIFIER_ORDER = ["ctrl", "alt", "shift"];

/** Guards a chord is parsed under. Defaults are the protective ones; the emergency-stop chord is refused whatever these say. */
export interface ChordOptions {
  /** Accept Win / Cmd / Super (canonical name "meta"). */
  allowMeta?: boolean;
  /** Accept Ctrl+Alt+Delete, Ctrl+Esc, Alt+F1/F2/Space, Ctrl+Alt+T... */
  allowDangerous?: boolean;
}

function canonicalKey(raw: string, options: ChordOptions = {}): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) throw new ComputerError("BAD_ARGUMENT", "error: empty key in chord");
  if (REFUSED_KEYS.has(lower) && options.allowMeta) return lower === "cmdorctrl" || lower === "commandorcontrol" ? "ctrl" : "meta";
  if (REFUSED_KEYS.has(lower)) throw new ComputerError("BLOCKED", `error: the ${raw} key is not allowed (launcher shortcuts bypass the approval policy); use focus_window or open_application instead`);
  const modifier = MODIFIER_ALIASES[lower];
  if (modifier) return modifier;
  const f = /^f(\d{1,2})$/.exec(lower);
  if (f) {
    const n = Number(f[1]);
    if (n < 1 || n > 24) throw new ComputerError("BAD_ARGUMENT", `error: unsupported key "${raw}" (function keys are F1-F24)`);
    return `f${n}`;
  }
  if (/^[a-z0-9]$/.test(lower)) return lower;
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
  if (PUNCTUATION.has(lower)) return lower;
  throw new ComputerError("BAD_ARGUMENT", `error: unsupported key "${raw.slice(0, 20)}"`);
}

/**
 * OS-level launcher and security chords the agent may never press (they would start apps or commands outside the
 * Shell approval policy). `keys` are canonical names in any order. Shared with the desktop host (defence in depth).
 */
export function forbiddenChordReason(keys: readonly string[]): string | undefined {
  const has = (key: string) => keys.includes(key);
  if (has("ctrl") && has("alt") && has("delete")) return "Ctrl+Alt+Delete is reserved by the operating system.";
  if (has("ctrl") && has("escape")) return "Ctrl+Esc and Ctrl+Shift+Esc open the Start menu or Task Manager and are not allowed (launchers bypass the approval policy).";
  if (has("alt") && (has("f1") || has("f2") || has("space"))) return "Alt+F1, Alt+F2 and Alt+Space open launchers or the window menu and are not allowed (launchers bypass the approval policy).";
  if (has("ctrl") && has("alt") && has("t")) return "Ctrl+Alt+T opens a terminal and is not allowed (launchers bypass the approval policy).";
  return undefined;
}

/** Canonical form of an Electron accelerator such as "Ctrl+Alt+Shift+Backspace" (for comparing with a chord). */
export function canonicalAccelerator(accelerator: string): string {
  const out: string[] = [];
  for (const part of accelerator.split("+")) {
    const lower = part.trim().toLowerCase();
    if (!lower) continue;
    if (lower === "cmdorctrl" || lower === "commandorcontrol") { out.push("ctrl"); continue; }
    try { out.push(canonicalKey(lower)); } catch { out.push(lower); }
  }
  const mods = MODIFIER_ORDER.filter(m => out.includes(m));
  return [...mods, ...out.filter(k => !MODIFIER_ORDER.includes(k)).sort()].join("+");
}

/**
 * Parses a chord. Throws ComputerError (BAD_ARGUMENT / BLOCKED) with a model-facing message that starts with "error:".
 * `emergencyShortcut` is rejected so the agent can never press its own kill switch.
 */
export function parseKeys(text: unknown, emergencyShortcut?: string, options: ChordOptions = {}): ParsedChord {
  if (typeof text !== "string" || !text.trim()) throw new ComputerError("BAD_ARGUMENT", "error: text (the key or chord, e.g. \"ctrl+s\") is required");
  if (text.length > 80) throw new ComputerError("BAD_ARGUMENT", "error: key chord is too long");
  // "ctrl+-" and "ctrl++" are not supported; the separator is the only "+".
  const parts = text.split("+").map(part => part.trim());
  if (parts.some(part => !part)) throw new ComputerError("BAD_ARGUMENT", "error: malformed key chord (use names like ctrl+shift+t; for the plus character use type)");
  if (parts.length > MAX_CHORD_KEYS) throw new ComputerError("BAD_ARGUMENT", `error: at most ${MAX_CHORD_KEYS} keys per chord`);
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const part of parts) {
    const key = canonicalKey(part, options);
    if (!seen.has(key)) { seen.add(key); ordered.push(key); }
  }
  const modifiers = MODIFIER_ORDER.filter(m => seen.has(m));
  const rest = ordered.filter(k => !MODIFIER_ORDER.includes(k));
  const keys = [...modifiers, ...rest];
  const sig = [...modifiers, ...rest.slice().sort()].join("+");
  const forbidden = options.allowDangerous ? undefined : forbiddenChordReason(keys);
  if (forbidden) throw new ComputerError("BLOCKED", `error: ${forbidden}`);
  if (emergencyShortcut && sig === canonicalAccelerator(emergencyShortcut)) throw new ComputerError("BLOCKED", "error: that chord is the emergency stop and cannot be pressed by the agent");
  return { keys, modifiers, closesWindow: sig === "alt+f4" };
}

/** Click modifiers: only ctrl / shift / alt, no other keys. */
export function parseModifiers(text: unknown): string[] {
  if (text === undefined || text === null || text === "") return [];
  if (typeof text !== "string") throw new ComputerError("BAD_ARGUMENT", "error: text must be a modifier chord such as \"shift\"");
  const chord = parseKeys(text);
  if (chord.keys.length !== chord.modifiers.length) throw new ComputerError("BAD_ARGUMENT", "error: only ctrl, shift and alt may be held during a click");
  return chord.modifiers;
}
