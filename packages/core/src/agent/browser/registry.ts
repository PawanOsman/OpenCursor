/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one place the shared engine learns about the desktop in-app browser (same pattern as computer/registry.ts).
import type { BrowserHost } from "./types";

let current: BrowserHost | undefined;
const listeners = new Set<() => void>();

export function setBrowserHost(host: BrowserHost | undefined): void {
  current = host;
  for (const listener of [...listeners]) { try { listener(); } catch { /* a bad listener must not break registration */ } }
}
export function getBrowserHost(): BrowserHost | undefined { return current; }
export function onBrowserHostChange(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => { listeners.delete(listener); } };
}
