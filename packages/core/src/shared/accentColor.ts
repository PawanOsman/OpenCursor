/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The app's one accent color. Pure helpers shared by the host (which writes the color into a page's HTML so the first paint
// is already right) and the UI (which applies it live). theme.css derives every other tint from `--brand`.

export const DEFAULT_ACCENT = "#6e00ff";

/** "#rgb" or "#rrggbb" (any case) as lower-case "#rrggbb"; anything else is undefined. */
export function normalizeAccent(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return /^#[0-9a-f]{6}$/.test(text) ? text : undefined;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White or near-black, whichever has the higher contrast on `hex`. */
export function readableOn(hex: string): "#ffffff" | "#111111" {
  const l = luminance(hex);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0722 ? "#ffffff" : "#111111";
}

/** Inline style declarations for a custom accent; empty for the default or an invalid value. Safe to put in an attribute. */
export function accentStyle(value: unknown): string {
  const accent = normalizeAccent(value);
  return !accent || accent === DEFAULT_ACCENT ? "" : `--brand:${accent};--brand-fg:${readableOn(accent)}`;
}
