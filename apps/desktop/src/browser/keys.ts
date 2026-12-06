/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Key and chord parsing for Browser press_key / type (pure; maps DOM key names to CDP Input.dispatchKeyEvent fields).

export interface KeyDef { key: string; code: string; keyCode: number; text?: string }
export interface KeyChord { modifiers: number; main: KeyDef; /** Modifier keys pressed before the main key, in order. */ pressed: KeyDef[] }

/** CDP modifier bitmask. */
export const MOD = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;

const NAMED: Record<string, KeyDef> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  del: { key: "Delete", code: "Delete", keyCode: 46 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  capslock: { key: "CapsLock", code: "CapsLock", keyCode: 20 },
  contextmenu: { key: "ContextMenu", code: "ContextMenu", keyCode: 93 },
};

const MODIFIER_NAMES: Record<string, { name: keyof typeof MOD; def: KeyDef }> = {
  alt: { name: "Alt", def: { key: "Alt", code: "AltLeft", keyCode: 18 } },
  option: { name: "Alt", def: { key: "Alt", code: "AltLeft", keyCode: 18 } },
  control: { name: "Control", def: { key: "Control", code: "ControlLeft", keyCode: 17 } },
  ctrl: { name: "Control", def: { key: "Control", code: "ControlLeft", keyCode: 17 } },
  meta: { name: "Meta", def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  cmd: { name: "Meta", def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  command: { name: "Meta", def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  shift: { name: "Shift", def: { key: "Shift", code: "ShiftLeft", keyCode: 16 } },
  controlormeta: { name: "Control", def: { key: "Control", code: "ControlLeft", keyCode: 17 } },
};

const PUNCT: Record<string, { code: string; keyCode: number; shifted?: string }> = {
  "-": { code: "Minus", keyCode: 189 }, "=": { code: "Equal", keyCode: 187 }, "[": { code: "BracketLeft", keyCode: 219 }, "]": { code: "BracketRight", keyCode: 221 },
  "\\": { code: "Backslash", keyCode: 220 }, ";": { code: "Semicolon", keyCode: 186 }, "'": { code: "Quote", keyCode: 222 }, ",": { code: "Comma", keyCode: 188 },
  ".": { code: "Period", keyCode: 190 }, "/": { code: "Slash", keyCode: 191 }, "`": { code: "Backquote", keyCode: 192 },
};

/** One non-modifier key by DOM name or single character. Throws a model-readable error for unknown names. */
export function keyDef(name: string): KeyDef {
  const lower = name.toLowerCase();
  if (NAMED[lower]) return NAMED[lower];
  const fn = /^f(\d{1,2})$/.exec(lower);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 24) return { key: `F${fn[1]}`, code: `F${fn[1]}`, keyCode: 111 + Number(fn[1]) };
  if ([...name].length === 1) {
    const ch = name;
    if (/[a-z]/i.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch };
    if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
    const p = PUNCT[ch];
    if (p) return { key: ch, code: p.code, keyCode: p.keyCode, text: ch };
    return { key: ch, code: "", keyCode: ch.toUpperCase().charCodeAt(0), text: ch };
  }
  throw new Error(`unknown key "${name}". Use a DOM key name such as Enter, Tab, Escape, ArrowDown, PageUp, F5, a single character, or a chord like Control+Shift+P`);
}

/** "Control+Shift+P" -> modifiers + main key. A lone modifier ("Shift") is allowed. */
export function parseChord(spec: string): KeyChord {
  if (typeof spec !== "string" || !spec.trim()) throw new Error("key is required, e.g. Enter or Control+A");
  const raw = spec.trim();
  // "+" itself is a key: "Control++" or a bare "+".
  const parts: string[] = [];
  if (raw === "+") parts.push("+");
  else if (raw.endsWith("++")) { parts.push(...raw.slice(0, -2).split("+").filter(Boolean), "+"); }
  else parts.push(...raw.split("+").filter(Boolean));
  if (!parts.length) throw new Error(`could not read key "${spec}"`);
  let modifiers = 0;
  const pressed: KeyDef[] = [];
  const mods = parts.slice(0, -1);
  for (const m of mods) {
    const entry = MODIFIER_NAMES[m.toLowerCase()];
    if (!entry) throw new Error(`unknown modifier "${m}" in "${spec}". Use Alt, Control, Meta or Shift`);
    modifiers |= MOD[entry.name];
    pressed.push(entry.def);
  }
  const last = parts[parts.length - 1];
  const lastMod = MODIFIER_NAMES[last.toLowerCase()];
  if (lastMod) { modifiers |= MOD[lastMod.name]; return { modifiers, main: lastMod.def, pressed }; }
  let main = keyDef(last);
  // Shift+a types "A".
  if (modifiers & MOD.Shift && main.key.length === 1 && /[a-z]/.test(main.key)) main = { ...main, key: main.key.toUpperCase(), text: main.key.toUpperCase() };
  // Chords with Control/Meta/Alt do not insert text.
  if (modifiers & (MOD.Control | MOD.Meta | MOD.Alt)) main = { ...main, text: undefined };
  return { modifiers, main, pressed };
}

/** CDP Input.dispatchKeyEvent sequences for a chord: modifiers down, main down/up, modifiers up (reverse). */
export function chordEvents(chord: KeyChord): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  let active = 0;
  for (const mod of chord.pressed) {
    active |= MOD[mod.key as keyof typeof MOD] ?? 0;
    events.push({ type: "rawKeyDown", key: mod.key, code: mod.code, windowsVirtualKeyCode: mod.keyCode, modifiers: active });
  }
  const m = chord.main;
  const withText = m.text !== undefined;
  events.push({ type: withText ? "keyDown" : "rawKeyDown", key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: chord.modifiers, ...(withText ? { text: m.text } : {}) });
  events.push({ type: "keyUp", key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: chord.modifiers });
  for (const mod of [...chord.pressed].reverse()) {
    active &= ~(MOD[mod.key as keyof typeof MOD] ?? 0);
    events.push({ type: "keyUp", key: mod.key, code: mod.code, windowsVirtualKeyCode: mod.keyCode, modifiers: active });
  }
  return events;
}

export function modifierMask(names: readonly string[] | undefined): number {
  let mask = 0;
  for (const n of names ?? []) { const e = MODIFIER_NAMES[String(n).toLowerCase()]; if (e) mask |= MOD[e.name]; }
  return mask;
}
