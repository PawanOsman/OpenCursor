/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { ICON_GEOMETRY as GENERATED_ICONS } from "./iconGeometry";
import { DESKTOP_ICON_GEOMETRY } from "./iconGeometryDesktop";

const ICON_GEOMETRY = { ...GENERATED_ICONS, ...DESKTOP_ICON_GEOMETRY } as const;
export type IconName = keyof typeof ICON_GEOMETRY;

/** React re-assigns innerHTML whenever the `dangerouslySetInnerHTML` object is a new one, which replaces the glyph nodes
 * on every render (a click whose mousedown hit the old path is then lost). One stable object per glyph avoids that. */
const innerHtmlCache = new Map<IconName, { __html: string }>();
function innerHtml(name: IconName): { __html: string } {
  let html = innerHtmlCache.get(name);
  if (!html) { html = { __html: ICON_GEOMETRY[name].body }; innerHtmlCache.set(name, html); }
  return html;
}

/** Functional glyphs use shared, static paths and viewBoxes. The
 * surrounding control owns its accessible name; the glyph stays decorative. */
export function Icon({ name, className, size = 16 }: { name: IconName; className?: string; size?: number }) {
  const icon = ICON_GEOMETRY[name];
  return <svg {...icon.attributes} width={size} height={size} className={className} aria-hidden="true" focusable="false" dangerouslySetInnerHTML={innerHtml(name)} />;
}

/** Same static geometry for contenteditable mention pills owned by the DOM.
 * No external/user HTML can enter this registry. */
export function iconMarkup(name: IconName): string {
  const icon = ICON_GEOMETRY[name];
  const attrs = Object.entries(icon.attributes).map(([key, value]) => `${key === "viewBox" ? key : key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase())}="${value}"`).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attrs} aria-hidden="true" focusable="false">${icon.body}</svg>`;
}
