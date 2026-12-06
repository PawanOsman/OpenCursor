/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Which displays the agent may see: "primary" (default), "all", or a custom selection of ids. Pure and shared by the Computer tool,
// the desktop host (capture, input confinement) and the settings UI (effective-result hint).
import type { ComputerDisplayScope } from "./types";

export interface ScopedDisplay { id: string; primary: boolean }

export interface SharedDisplays<T extends ScopedDisplay> {
  /** The displays the agent sees. Primary first for "all"; configuration order for "custom". Never empty when `all` is not. */
  shared: T[];
  /** Custom ids that are not connected right now (kept in the configuration so they come back with the monitor). */
  unavailable: string[];
  /** Custom selection matched nothing, so the primary display is used instead. */
  fellBack: boolean;
}

export function resolveSharedDisplays<T extends ScopedDisplay>(all: readonly T[], config: { displayScope: ComputerDisplayScope; displays: readonly string[] }): SharedDisplays<T> {
  if (all.length === 0) return { shared: [], unavailable: [], fellBack: false };
  const primary = all.find(d => d.primary) ?? all[0];
  if (config.displayScope === "all") return { shared: [primary, ...all.filter(d => d !== primary)], unavailable: [], fellBack: false };
  if (config.displayScope === "custom") {
    const shared: T[] = [];
    const unavailable: string[] = [];
    for (const id of config.displays) {
      const found = all.find(d => d.id === id);
      if (found) { if (!shared.includes(found)) shared.push(found); } else unavailable.push(id);
    }
    if (shared.length > 0) return { shared, unavailable, fellBack: false };
    return { shared: [primary], unavailable, fellBack: true };
  }
  return { shared: [primary], unavailable: [], fellBack: false };
}

/** One sentence about the effective result, for the settings page. */
export function describeScopeResult(shared: readonly { index?: number }[], scope: ComputerDisplayScope, fellBack = false): string {
  if (shared.length === 0) return "No display is available.";
  const numbers = shared.map((d, i) => d.index ?? i + 1).join(", ");
  if (shared.length === 1) return fellBack ? `None of the selected displays is connected, so the agent sees the primary display (${numbers}).` : `The agent will see 1 display (${numbers}).`;
  void scope;
  return `The agent will see ${shared.length} displays (${numbers}) as one image; black areas are outside the shared displays.`;
}
