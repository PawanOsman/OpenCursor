/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Light / dark for the desktop app. The stylesheets key the palette on the same body classes VS Code sets
// (vscode-light / vscode-dark), so the desktop shell only has to toggle them. In VS Code the workbench owns
// those classes and everything here is a no-op.

export type Appearance = "system" | "light" | "dark";
export const APPEARANCES: readonly Appearance[] = ["system", "light", "dark"];

const STORAGE_KEY = "oc.appearance";
let preference: Appearance = "system";
let media: MediaQueryList | undefined;
const listeners = new Set<(dark: boolean) => void>();

export function normalizeAppearance(value: unknown): Appearance {
  return value === "light" || value === "dark" ? value : "system";
}

/** True in the desktop app's own pages (the chat window and its settings frame). */
export function ownsColorScheme(): boolean {
  return typeof document !== "undefined" && !!document.body?.classList.contains("oc-desktop");
}

function systemDark(): boolean {
  return !!media?.matches;
}

export function isDark(): boolean {
  return preference === "dark" || (preference === "system" && systemDark());
}

/** Set the body classes for a resolved scheme. */
export function applyScheme(dark: boolean): void {
  const body = document.body;
  if (!body) return;
  body.classList.toggle("vscode-dark", dark);
  body.classList.toggle("vscode-light", !dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

function update(): void {
  const dark = isDark();
  applyScheme(dark);
  for (const listener of listeners) listener(dark);
}

/** Call before the first render so the first frame already has the right palette. */
export function initAppearance(): void {
  if (!ownsColorScheme()) return;
  if (typeof matchMedia === "function" && !media) {
    media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener?.("change", () => { if (preference === "system") update(); });
  }
  try { preference = normalizeAppearance(localStorage.getItem(STORAGE_KEY)); } catch { /* storage unavailable */ }
  update();
}

/** Apply the user's Appearance setting (from the host's preferences). */
export function setAppearance(value: unknown): void {
  if (!ownsColorScheme()) return;
  const next = normalizeAppearance(value);
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* storage unavailable */ }
  if (next === preference && media) return;
  preference = next;
  if (!media) initAppearance();
  else update();
}

export function currentAppearance(): Appearance {
  return preference;
}

/** Called with the resolved scheme whenever it changes. */
export function onSchemeChange(listener: (dark: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
