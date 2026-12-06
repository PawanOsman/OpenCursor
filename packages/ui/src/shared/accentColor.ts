/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// One user-chosen accent color for the whole app. theme.css derives every other tint from `--brand` (link ink, washes,
// borders, selection) and adapts it to the light or dark palette, so the only things set here are the color itself and
// the text color that stays readable on top of it.
import { DEFAULT_ACCENT, normalizeAccent, readableOn } from "@opencursor/core/shared/accentColor";

export { DEFAULT_ACCENT, normalizeAccent, readableOn };

const STORAGE_KEY = "oc.accent";

/**
 * Applies the accent (or restores the default when unset/invalid). Safe to call repeatedly. The value is also remembered
 * in localStorage so the next page load paints with it before the host's settings arrive (no flash of the default).
 */
export function applyAccent(value?: unknown): void {
  const body = typeof document === "undefined" ? undefined : document.body;
  if (!body) return;
  const accent = normalizeAccent(value);
  if (!accent || accent === DEFAULT_ACCENT) {
    body.style.removeProperty("--brand");
    body.style.removeProperty("--brand-fg");
  } else {
    body.style.setProperty("--brand", accent);
    body.style.setProperty("--brand-fg", readableOn(accent));
  }
  try {
    if (accent && accent !== DEFAULT_ACCENT) localStorage.setItem(STORAGE_KEY, accent);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage unavailable */ }
}

/**
 * Call before the first render. In VS Code the host already wrote the accent into the page; in the desktop app (and its
 * browser view, and the settings frame) the last known color comes from localStorage until the host reports it.
 */
export function initAccent(): void {
  if (typeof document === "undefined" || document.body?.style.getPropertyValue("--brand")) return;
  try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) applyAccent(saved); } catch { /* storage unavailable */ }
}
