/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// UI preferences. In the desktop app they live in the app's data folder (window.desktop.prefs), so the desktop window and
// the browser view show the same sorting, grouping, pane layout and so on; localStorage ("oc.desktop.<name>.v1") is the
// fallback when that API is missing and the source of a one-time migration. Everything is guarded: storage can be blocked
// or empty and the UI must render correctly without it.
// hydrateStored() must finish before the first render, because readers are synchronous.
import * as React from "react";

import { getDesktopApi } from "../../shared/desktopApi";

export const storageKey = (name: string) => `oc.desktop.${name}.v1`;

/** What the host holds, once hydrated. Undefined means the host store is not in use (VS Code, tests, a failed call). */
let shared: Map<string, unknown> | undefined;

function localValue(name: string): { found: boolean; value?: unknown } {
  try {
    const raw = localStorage.getItem(storageKey(name));
    return raw == null ? { found: false } : { found: true, value: JSON.parse(raw) };
  } catch { return { found: false }; }
}

/**
 * Loads the host's preferences and moves any entry the host does not have yet over from localStorage (first run after
 * this feature shipped), so nothing the user set is lost. Never rejects.
 */
export async function hydrateStored(): Promise<void> {
  const prefs = getDesktopApi()?.prefs;
  if (!prefs) return;
  try {
    const all = await prefs.all();
    const map = new Map<string, unknown>(Object.entries(all ?? {}));
    try {
      const prefix = "oc.desktop.", suffix = ".v1";
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) ?? "";
        if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
        const name = key.slice(prefix.length, key.length - suffix.length);
        if (map.has(name)) continue;
        const local = localValue(name);
        if (local.found && local.value !== null && local.value !== undefined) { map.set(name, local.value); void prefs.set(name, local.value).catch(() => undefined); }
      }
    } catch { /* storage unavailable */ }
    shared = map;
  } catch { /* the host could not be reached: keep using localStorage */ }
}

export function readStored<T>(name: string, fallback: T, validate?: (value: unknown) => value is T): T {
  const local = shared ? { found: shared.has(name), value: shared.get(name) } : localValue(name);
  if (!local.found) return fallback;
  return !validate || validate(local.value) ? local.value as T : fallback;
}

export function writeStored(name: string, value: unknown): void {
  shared?.set(name, value);
  try { localStorage.setItem(storageKey(name), JSON.stringify(value)); } catch { /* storage unavailable */ }
  if (shared) void getDesktopApi()?.prefs?.set(name, value).catch(() => undefined);
}

const PERSIST_DELAY_MS = 150;

/**
 * useState that survives reloads. `validate` rejects stale or hand-edited data. Changes are written after a short
 * pause (a dragged splitter would otherwise hit storage on every pointer move) and when the page goes away.
 */
export function usePersistedState<T>(name: string, initial: T, validate?: (value: unknown) => value is T): [T, (value: T | ((previous: T) => T)) => void] {
  const [value, setValue] = React.useState<T>(() => readStored(name, initial, validate));
  const latest = React.useRef(value);
  const dirty = React.useRef(false);
  latest.current = value;
  const set = React.useCallback((next: T | ((previous: T) => T)) => {
    dirty.current = true;
    setValue(next);
  }, []);
  React.useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => { dirty.current = false; writeStored(name, latest.current); }, PERSIST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [name, value]);
  React.useEffect(() => {
    const flush = () => { if (dirty.current) { dirty.current = false; writeStored(name, latest.current); } };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [name]);
  return [value, set];
}
