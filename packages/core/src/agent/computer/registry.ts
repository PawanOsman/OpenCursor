/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one place the shared engine learns about a computer-control driver. The
// desktop app registers its Electron-backed host at startup; the VS Code
// extension never does, so every consumer must treat `undefined` as "unavailable".
import type { ComputerHost } from "./types";

let current: ComputerHost | undefined;
const listeners = new Set<() => void>();

export function setComputerHost(host: ComputerHost | undefined): void {
  current = host;
  for (const listener of [...listeners]) { try { listener(); } catch { /* a bad listener must not break registration */ } }
}

export function getComputerHost(): ComputerHost | undefined {
  return current;
}

/** Fires when a host is registered or removed. */
export function onComputerHostChange(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => { listeners.delete(listener); } };
}
