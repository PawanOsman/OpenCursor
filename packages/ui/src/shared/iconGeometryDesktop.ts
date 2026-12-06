/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Glyphs authored in this repository for the desktop window (chrome bar, pane
// dock). iconGeometry.ts is generated from an asset folder by
// apps/vscode/scripts/extract-icons.cjs, so hand-made glyphs live here and are
// merged in icons.tsx. All use a 24px grid, a 1.75 round stroke and currentColor.
const stroke = {
  fill: "none",
  viewBox: "0 0 24 24",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
const frame = '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/>';
const block = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.25" fill="currentColor" stroke="none"/>`;

export const DESKTOP_ICON_GEOMETRY = {
  "menu": { source: "opencursor", attributes: stroke, body: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>' },
  "sidebar": { source: "opencursor", attributes: stroke, body: `${frame}<path d="M9.5 4.5v15"/>` },
  "expand": { source: "opencursor", attributes: stroke, body: '<path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5l-6.5 6.5M4.5 19.5L11 13"/>' },
  "collapse": { source: "opencursor", attributes: stroke, body: '<path d="M19.5 10H14V4.5M4.5 14H10v5.5M14 10l6-6M4 20l6-6"/>' },
  "diff": { source: "opencursor", attributes: stroke, body: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M9 9h6M12 6v6M9 16h6"/>' },
  "filter": { source: "opencursor", attributes: stroke, body: '<path d="M4.5 7h15M7.5 12h9M10.5 17h3"/>' },
  "externalLink": { source: "opencursor", attributes: stroke, body: '<path d="M14 4.5h5.5V10M19.5 4.5L11 13M17.5 14v3a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 17V9A2.5 2.5 0 0 1 7 6.5h3"/>' },
  "folderOpen": { source: "opencursor", attributes: stroke, body: '<path d="M3.5 18V7.5a2 2 0 0 1 2-2h3.6l2 2.2h5.4a2 2 0 0 1 2 2v1.3"/><path d="M3.8 18.5l2.1-6.2a1.6 1.6 0 0 1 1.5-1.1h13.1a.9.9 0 0 1 .9 1.2l-2 5.3a1.6 1.6 0 0 1-1.5 1H5.2"/>' },
  "pin": { source: "opencursor", attributes: stroke, body: '<path d="M9 4.5h6l-.8 5.2 2.8 3v1.3H7v-1.3l2.8-3z"/><path d="M12 14v5.5"/>' },
  "dockRight": { source: "opencursor", attributes: stroke, body: `${frame}${block(14, 7.5, 4, 9)}` },
  "dockLeft": { source: "opencursor", attributes: stroke, body: `${frame}${block(6, 7.5, 4, 9)}` },
  "dockTop": { source: "opencursor", attributes: stroke, body: `${frame}${block(7, 7, 10, 3.5)}` },
  "dockBottom": { source: "opencursor", attributes: stroke, body: `${frame}${block(7, 13.5, 10, 3.5)}` },
  "panelFill": { source: "opencursor", attributes: stroke, body: `${frame}${block(7, 7.5, 10, 9)}` },
  "panelSplit": { source: "opencursor", attributes: stroke, body: `${frame}${block(6.5, 7.5, 4, 9)}${block(12.5, 7.5, 5, 9)}` },
  // Browser pane: element picker and annotate tools.
  "sparkle": { source: "opencursor", attributes: stroke, body: '<path d="M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"/><path d="M18.5 3.5v3M17 5h3"/>' },
  "plug": { source: "opencursor", attributes: stroke, body: '<path d="M9 3.5v4.5M15 3.5v4.5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0z"/><path d="M12 17v3.5"/>' },
  "server": { source: "opencursor", attributes: stroke, body: '<rect x="3.5" y="4.5" width="17" height="6" rx="2"/><rect x="3.5" y="13.5" width="17" height="6" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>' },
  "pointer": { source: "opencursor", attributes: stroke, body: '<path d="M5.5 3.5v15l3.9-3.7 2.6 5.7 2.3-1.1-2.6-5.6 5.5-.3z"/>' },
  "annPen": { source: "opencursor", attributes: stroke, body: '<path d="M4.5 19.5l1-4.2L16 4.8a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.7 18.5z"/><path d="M14.5 6.5l3 3"/>' },
  "annHighlighter": { source: "opencursor", attributes: stroke, body: '<path d="M9 14.5l6.5-6.5 3 3L12 17.5z"/><path d="M9 14.5l-3.5 3.5V20h4.5l2-2M4.5 20.5h8"/>' },
  "annLine": { source: "opencursor", attributes: stroke, body: '<path d="M5 19L19 5"/>' },
  "annArrow": { source: "opencursor", attributes: stroke, body: '<path d="M5 19L19 5M10 5h9v9"/>' },
  "annRect": { source: "opencursor", attributes: stroke, body: '<rect x="4.5" y="6.5" width="15" height="11" rx="1.5"/>' },
  "annEllipse": { source: "opencursor", attributes: stroke, body: '<ellipse cx="12" cy="12" rx="8" ry="6"/>' },
  "annStep": { source: "opencursor", attributes: stroke, body: '<circle cx="12" cy="12" r="8"/><path d="M10.5 9.5l1.8-1v7"/>' },
  "annText": { source: "opencursor", attributes: stroke, body: '<path d="M5.5 7V5.5h13V7M12 5.5v13M9.5 18.5h5"/>' },
  "annBlur": { source: "opencursor", attributes: stroke, body: '<rect x="4.5" y="4.5" width="15" height="15" rx="2"/><path d="M9 9h.01M13 9h.01M15.5 12h.01M9 12h.01M12 12h.01M9 15.5h.01M13 15.5h.01"/>' },
  "annEraser": { source: "opencursor", attributes: stroke, body: '<path d="M8 19.5h11M13.5 5.5l5 5-8 8H7.2L4.5 15.5a1.4 1.4 0 0 1 0-2z"/><path d="M8.5 10.5l5 5"/>' },
  "annCrop": { source: "opencursor", attributes: stroke, body: '<path d="M7 3.5v13.5h13.5M3.5 7H17v13.5"/>' },
  "annZoom": { source: "opencursor", attributes: stroke, body: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5M8 10.5h5M10.5 8v5"/>' },
  "annStamp": { source: "opencursor", attributes: stroke, body: '<circle cx="12" cy="12" r="8"/><path d="M8.5 13.5c1 1.5 2 2.2 3.5 2.2s2.5-.7 3.5-2.2M9.5 9.5h.01M14.5 9.5h.01"/>' },
  "annUndo": { source: "opencursor", attributes: stroke, body: '<path d="M9 7L4.5 11.5 9 16M5 11.5h9.5a4.5 4.5 0 0 1 0 9H12"/>' },
  "annRedo": { source: "opencursor", attributes: stroke, body: '<path d="M15 7l4.5 4.5L15 16M19 11.5H9.5a4.5 4.5 0 0 0 0 9H12"/>' },
  "annClear": { source: "opencursor", attributes: stroke, body: '<path d="M5.5 7h13M10 7V5h4v2M7.5 7l.7 12h7.6l.7-12M10.5 10.5v6M13.5 10.5v6"/>' },
} as const;
