/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { ComputerError } from "@opencursor/core/agent/computer/types";
import { forbiddenChordReason } from "@opencursor/core/agent/computer/keys";

export interface KeyDef {
  name: string;
  /** Windows virtual-key code. */
  vk: number;
  /** Windows extended-key flag. */
  ext?: boolean;
  /** macOS ANSI virtual key code (-1 = none). */
  mac: number;
  /** xdotool keysym. */
  xk: string;
}

export const MODIFIER_KEYS = ["ctrl", "alt", "shift"] as const;
const MODIFIER_SET = new Set<string>(MODIFIER_KEYS);
export const MAX_CHORD_KEYS = 6;

const defs: KeyDef[] = [];
const add = (name: string, vk: number, mac: number, xk: string, ext = false) => { defs.push({ name, vk, mac, xk, ext }); };

add("ctrl", 0x11, 59, "ctrl");
add("shift", 0x10, 56, "shift");
add("alt", 0x12, 58, "alt");
add("enter", 0x0d, 36, "Return");
add("tab", 0x09, 48, "Tab");
add("escape", 0x1b, 53, "Escape");
add("space", 0x20, 49, "space");
add("backspace", 0x08, 51, "BackSpace");
add("delete", 0x2e, 117, "Delete", true);
add("insert", 0x2d, -1, "Insert", true);
add("home", 0x24, 115, "Home", true);
add("end", 0x23, 119, "End", true);
add("pageup", 0x21, 116, "Prior", true);
add("pagedown", 0x22, 121, "Next", true);
add("left", 0x25, 123, "Left", true);
add("up", 0x26, 126, "Up", true);
add("right", 0x27, 124, "Right", true);
add("down", 0x28, 125, "Down", true);
add("capslock", 0x14, 57, "Caps_Lock");
add("numlock", 0x90, 71, "Num_Lock", true);
add("scrolllock", 0x91, -1, "Scroll_Lock");
add("printscreen", 0x2c, -1, "Print", true);
add("pause", 0x13, -1, "Pause");
add("menu", 0x5d, 110, "Menu", true);
add("volumeup", 0xaf, -1, "XF86AudioRaiseVolume");
add("volumedown", 0xae, -1, "XF86AudioLowerVolume");
add("volumemute", 0xad, -1, "XF86AudioMute");
add("playpause", 0xb3, -1, "XF86AudioPlay");
// Windows / Command / Super key. Only reachable when the Windows-key guard is off (Full access or blockWinKeys=false).
add("meta", 0x5b, 55, "super", true);

const MAC_LETTERS: Record<string, number> = { a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46 };
for (let i = 0; i < 26; i++) { const ch = String.fromCharCode(97 + i); add(ch, 0x41 + i, MAC_LETTERS[ch] ?? -1, ch); }
const MAC_DIGITS = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
for (let i = 0; i < 10; i++) add(String(i), 0x30 + i, MAC_DIGITS[i], String(i));
const MAC_F = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90];
for (let i = 1; i <= 24; i++) add(`f${i}`, 0x6f + i, MAC_F[i - 1] ?? -1, `F${i}`);
for (let i = 0; i < 10; i++) add(`numpad${i}`, 0x60 + i, -1, `KP_${i}`);
add("multiply", 0x6a, -1, "KP_Multiply");
add("add", 0x6b, -1, "KP_Add");
add("subtract", 0x6d, -1, "KP_Subtract");
add("decimal", 0x6e, -1, "KP_Decimal");
add("divide", 0x6f, -1, "KP_Divide", true);
add("semicolon", 0xba, 41, "semicolon");
add("equal", 0xbb, 24, "equal");
add("comma", 0xbc, 43, "comma");
add("minus", 0xbd, 27, "minus");
add("period", 0xbe, 47, "period");
add("slash", 0xbf, 44, "slash");
add("backtick", 0xc0, 50, "grave");
add("lbracket", 0xdb, 33, "bracketleft");
add("backslash", 0xdc, 42, "backslash");
add("rbracket", 0xdd, 30, "bracketright");
add("quote", 0xde, 39, "apostrophe");

export const KEYS: ReadonlyMap<string, KeyDef> = new Map(defs.map(def => [def.name, def]));

const ALIASES: Record<string, string> = {
  control: "ctrl", ctl: "ctrl", option: "alt", opt: "alt", return: "enter", esc: "escape", del: "delete", ins: "insert", bksp: "backspace",
  pgup: "pageup", pgdn: "pagedown", prior: "pageup", next: "pagedown", arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
  spacebar: "space", caps: "capslock", prtsc: "printscreen", print: "printscreen", apps: "menu", contextmenu: "menu",
  "-": "minus", "=": "equal", ",": "comma", ".": "period", "/": "slash", ";": "semicolon", "'": "quote", "`": "backtick", "[": "lbracket", "]": "rbracket", "\\": "backslash",
  "*": "multiply", kp_multiply: "multiply", kp_add: "add", kp_subtract: "subtract", kp_decimal: "decimal", kp_divide: "divide",
  mute: "volumemute", vol_up: "volumeup", vol_down: "volumedown",
};
const FORBIDDEN = new Set(["meta", "win", "windows", "super", "cmd", "command", "lwin", "rwin", "cmdorctrl", "commandorcontrol"]);

/** Which guards a key list is parsed under. The emergency-stop chord is refused whatever these say. */
export interface KeyGuards {
  /** Accept Win / Cmd / Super (canonical "meta"). */
  allowMeta?: boolean;
  /** Accept the OS-level chords of forbiddenChordReason. */
  allowDangerous?: boolean;
}

/** Canonical key name for one token; throws BAD_ARGUMENT / BLOCKED. */
export function canonicalKey(token: string, guards: KeyGuards = {}): string {
  const raw = token.trim().toLowerCase();
  if (FORBIDDEN.has(raw) && guards.allowMeta) return raw === "cmdorctrl" || raw === "commandorcontrol" ? "ctrl" : "meta";
  if (FORBIDDEN.has(raw)) throw new ComputerError("BLOCKED", `The "${token.trim()}" key is not allowed: Windows/Command/Super combinations can open launchers that bypass the approval policy.`);
  const name = ALIASES[raw] ?? raw;
  if (!KEYS.has(name)) throw new ComputerError("BAD_ARGUMENT", `Unknown key "${token.trim()}". Use names like ctrl, shift, alt, enter, tab, escape, f5, left, a, 7.`);
  return name;
}

/** "Ctrl+Shift+T" -> ["ctrl", "shift", "t"]: modifiers first (in ctrl, alt, shift order), then the other keys in the order given. */
export function parseChord(text: string, guards: KeyGuards = {}): string[] {
  if (typeof text !== "string" || !text.trim()) throw new ComputerError("BAD_ARGUMENT", "A key or key chord such as \"ctrl+s\" or \"Return\" is required.");
  const tokens = text.trim().split("+").map(part => part.trim());
  if (tokens.some(part => !part)) throw new ComputerError("BAD_ARGUMENT", "Empty key name in chord. To press the plus key use \"shift+equal\".");
  if (tokens.length > MAX_CHORD_KEYS) throw new ComputerError("BAD_ARGUMENT", `At most ${MAX_CHORD_KEYS} keys per chord.`);
  const keys = tokens.map(token => canonicalKey(token, guards));
  const unique = [...new Set(keys)];
  const mods = MODIFIER_KEYS.filter(m => unique.includes(m));
  return [...mods, ...unique.filter(k => !MODIFIER_SET.has(k))];
}

export function isModifier(key: string): boolean { return MODIFIER_SET.has(key); }

/** Validates an already-split key list from ComputerInputOp (canonical or aliased names). */
export function normalizeKeyList(keys: readonly string[], guards: KeyGuards = {}): string[] {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_CHORD_KEYS) throw new ComputerError("BAD_ARGUMENT", `Between 1 and ${MAX_CHORD_KEYS} keys are required.`);
  return keys.map(key => canonicalKey(String(key), guards));
}

/** True when two key lists press the same chord (order of modifiers is irrelevant). */
export function sameChord(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((key, i) => key === sb[i]);
}

/** Electron accelerator ("Ctrl+Alt+Shift+Backspace") -> canonical key list; undefined when it contains an unknown part. */
export function acceleratorKeys(accelerator: string): string[] | undefined {
  try {
    return accelerator.split("+").map(part => {
      const lower = part.trim().toLowerCase();
      if (lower === "commandorcontrol" || lower === "cmdorctrl") return "ctrl";
      return canonicalKey(lower);
    });
  } catch { return undefined; }
}

/** The emergency-stop chord is never pressable; the OS-level chords are refused unless `allowDangerous` (Full access / the guard turned off). */
export function isForbiddenChord(keys: readonly string[], emergencyShortcut: string, allowDangerous = false): string | undefined {
  const accel = acceleratorKeys(emergencyShortcut);
  if (accel && sameChord(keys, accel)) return "That is the emergency-stop shortcut.";
  if (allowDangerous) return undefined;
  // One shared list with the core tool (Ctrl+Esc, Ctrl+Shift+Esc, Alt+F1/F2/Space, Ctrl+Alt+T, Ctrl+Alt+Delete).
  return forbiddenChordReason(keys);
}

/** Keys (other than single letters/digits) that put a character into a text field when pressed alone or with Shift. */
const TEXT_KEYS = new Set([
  "space", "multiply", "add", "subtract", "decimal", "divide",
  "semicolon", "equal", "comma", "minus", "period", "slash", "backtick", "lbracket", "backslash", "rbracket", "quote",
  ...Array.from({ length: 10 }, (_, i) => `numpad${i}`),
]);

/**
 * True when pressing this chord (canonical key names) can insert text into the focused field: any printable key, the numpad,
 * and the paste chords (ctrl+v, cmd+v, shift+insert). Used by the password-field guard, which must not look only at single-character keys.
 */
export function chordInsertsText(keys: readonly string[]): boolean {
  if (keys.some(key => key.length === 1 || TEXT_KEYS.has(key))) return true;
  return keys.includes("insert") && keys.includes("shift");
}

export function winKey(name: string): KeyDef {
  const def = KEYS.get(name);
  if (!def) throw new ComputerError("BAD_ARGUMENT", `Unknown key "${name}".`);
  return def;
}
