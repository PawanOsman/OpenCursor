/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { matchApp as coreMatchApp, matchesAny } from "@opencursor/core/agent/computer/policy";

// One matcher for the policy (core) and the screenshot masking (here), so the two can never drift apart.

/** App pattern matching, case-insensitive: "notepad" matches notepad.exe, "title:*Invoice*" globs the window title, "*" wildcards. */
export function matchApp(pattern: string, target: { app: string; title: string }): boolean {
  return coreMatchApp(pattern, target);
}

export function matchAny(patterns: readonly string[], target: { app: string; title: string }): boolean {
  return matchesAny(patterns, target);
}

/** Windows (visible, not minimized) that a mask pattern list covers. */
export function maskedWindows(windows: readonly ComputerWindowInfo[], patterns: readonly string[]): ComputerWindowInfo[] {
  if (patterns.length === 0) return [];
  return windows.filter(w => !w.minimized && matchAny(patterns, w));
}
