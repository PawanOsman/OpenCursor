/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Result text of the Computer tool. The text is always produced (text-only models rely on it) and the
// same sentence is the transcript label of the screenshot.
import { describeComputerAction } from "../../shared/computerPresentation";
import { matchesAny } from "./policy";
import { viewScale } from "./coords";
import { COMPUTER_LIMITS, type ComputerCapture, type ComputerDisplayInfo, type ComputerDisplayLayout, type ComputerTarget, type ComputerToolInput, type ComputerView, type ComputerWindowInfo } from "./types";

const PAST: Array<[string, string]> = [
  ["Right-click", "Right-clicked"], ["Middle-click", "Middle-clicked"], ["Double-click", "Double-clicked"], ["Triple-click", "Triple-clicked"],
  ["Click", "Clicked"], ["Move", "Moved to"], ["Mouse down", "Mouse down"], ["Mouse up", "Mouse up"], ["Drag", "Dragged"], ["Scroll", "Scrolled"],
  ["Type", "Typed"], ["Press", "Pressed"], ["Hold", "Held"], ["Wait", "Waited"], ["Open", "Opened"],
  ["Write clipboard", "Wrote clipboard"], ["Read clipboard", "Read clipboard"], ["Focus", "Focused"], ["Zoom", "Zoomed"],
];

/** "Clicked (412, 300)": the past-tense label shown with the screenshot. Typed text is never included. */
export function pastLabel(input: Partial<ComputerToolInput>): string {
  const present = input.action === "type" ? `Type ${(input.text ?? "").length} characters` : describeComputerAction(input);
  for (const [from, to] of PAST) {
    if (present === from || present.startsWith(`${from} `)) return `${to}${present.slice(from.length)}`;
  }
  return present;
}

/** Audit summary: typed text is replaced by its length unless explicitly allowed (and never for password-like fields). */
export function auditSummary(input: Partial<ComputerToolInput>, logTypedText: boolean, passwordField = false): string {
  if (input.action === "type") {
    const text = input.text ?? "";
    return logTypedText && !passwordField ? `Type ${JSON.stringify(text.slice(0, 200))}` : `Type [${text.length} chars]`;
  }
  return describeComputerAction(input);
}

const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const num = (n: number) => String(Math.round(n * 100) / 100);

export function describeTarget(target: Pick<ComputerTarget, "app" | "title"> | undefined): string {
  if (!target) return "an unknown window";
  return target.title ? `"${clip(target.title, 80)}" (${target.app})` : target.app || "an unknown window";
}

/** Visible, non-blocked windows, frontmost first, as one compact line each. */
export function describeWindows(windows: readonly ComputerWindowInfo[], blocked: readonly string[], max = 12): string {
  const visible = windows.filter(w => !w.minimized && !matchesAny(blocked, w)).slice(0, max);
  if (!visible.length) return "none";
  return visible.map(w => `[${w.id}] ${clip(w.title || "(untitled)", 80)} (${w.app}) ${w.bounds.x},${w.bounds.y},${w.bounds.width},${w.bounds.height}${w.focused ? " focused" : ""}`).join("; ");
}

export function describeView(view: ComputerView): string {
  const scale = viewScale(view);
  const shown = `${view.image.width}x${view.image.height}`;
  const real = `${view.physical.width}x${view.physical.height}`;
  return real === shown ? `display ${view.displayId} ${real}` : `display ${view.displayId} ${real} shown as ${shown} (x${num(scale)})`;
}

/** Map of the displays inside a multi-display screenshot, in image pixels. */
export function describeLayout(layout: readonly ComputerDisplayLayout[]): string {
  if (layout.length === 0) return "";
  const items = layout.map(d => {
    const x1 = d.rect.x + d.rect.width - 1, y1 = d.rect.y + d.rect.height - 1;
    const scale = d.physical.width > 0 ? d.rect.width / d.physical.width : 1;
    const shown = d.rect.width === d.physical.width ? `${d.physical.width}x${d.physical.height}` : `${d.physical.width}x${d.physical.height} shown at x${num(scale)}`;
    return `${d.index} "${clip(d.name, 40)}"${d.primary ? " primary" : ""} x ${d.rect.x}-${x1} y ${d.rect.y}-${y1} (${shown})`;
  });
  return `Displays in this image (black = not shared): ${items.join("; ")}. Coordinates are pixels of this image.`;
}

export function describeScreen(capture: ComputerCapture, blocked: readonly string[], opts: { masked?: boolean; windows?: boolean } = {}): string {
  const parts: string[] = [];
  if (capture.view) parts.push(`Screen: ${describeView(capture.view)}.`);
  else parts.push(`Zoomed image ${capture.image.width}x${capture.image.height}; coordinates still refer to the latest screenshot.`);
  if (capture.layout && capture.layout.length > 1) parts.push(describeLayout(capture.layout));
  if (capture.cursor) parts.push(`Cursor (${capture.cursor.x}, ${capture.cursor.y}).`);
  if (opts.windows !== false) {
    const visible = capture.windows.filter(w => !matchesAny(blocked, w));
    const active = visible.find(w => w.focused);
    if (active) parts.push(`Active window: ${describeTarget(active)}.`);
    parts.push(`Windows: ${describeWindows(capture.windows, blocked)}.`);
  }
  if (capture.masked > 0 || opts.masked) parts.push(`${capture.masked} protected window(s) are hidden in the screenshot.`);
  return parts.join(" ");
}

export function describeDisplays(displays: readonly ComputerDisplayInfo[]): string {
  if (!displays.length) return "No displays found.";
  return displays.slice(0, COMPUTER_LIMITS.listEntries).map(d =>
    `${d.index}. id ${d.id}${d.primary ? " (primary)" : ""} ${d.name} ${d.bounds.width}x${d.bounds.height} at ${d.bounds.x},${d.bounds.y} scale ${num(d.scaleFactor)}`).join("\n");
}

export function describeWindowList(windows: readonly ComputerWindowInfo[], blocked: readonly string[]): string {
  const visible = windows.filter(w => !matchesAny(blocked, w)).slice(0, COMPUTER_LIMITS.listEntries);
  if (!visible.length) return "No windows found.";
  return visible.map(w => `[${w.id}] ${clip(w.title || "(untitled)", COMPUTER_LIMITS.listEntryChars)} (${w.app})${w.minimized ? " minimized" : ` ${w.bounds.x},${w.bounds.y},${w.bounds.width},${w.bounds.height}`}${w.focused ? " focused" : ""}`).join("\n");
}
