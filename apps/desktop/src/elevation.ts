/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Whether this process runs with administrator rights.
// Windows: the token's integrity level label is printed by whoami.exe (about 50 ms) in every language as a SID
// (S-1-16-12288 = High, 16384 = System, 8192 = Medium). PowerShell takes 200 ms to several seconds to start, so it is
// only the fallback when whoami is unavailable or prints no label.

import { win32 } from "path";

export type RunProgram = (file: string, args: string[], options: { windowsHide: boolean; timeout: number }) => Promise<{ stdout: string }>;

const HIGH_INTEGRITY = 12288;

/** The integrity level RID from `whoami /groups /fo csv /nh`, or undefined when the output has no label row. */
export function integrityLevelOf(stdout: string): number | undefined {
  const match = /S-1-16-(\d+)/.exec(stdout);
  return match ? Number(match[1]) : undefined;
}

export async function detectElevation(
  run: RunProgram,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  getuid: (() => number) | undefined = process.getuid?.bind(process),
): Promise<boolean> {
  if (platform !== "win32") return getuid?.() === 0;
  const system32 = win32.join(env.SystemRoot || "C:\\Windows", "System32");
  try {
    const { stdout } = await run(win32.join(system32, "whoami.exe"), ["/groups", "/fo", "csv", "/nh"], { windowsHide: true, timeout: 5000 });
    const level = integrityLevelOf(stdout);
    if (level !== undefined) return level >= HIGH_INTEGRITY;
  } catch { /* fall through to the slower, equivalent check */ }
  const { stdout } = await run(win32.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"], { windowsHide: true, timeout: 10000 });
  return stdout.trim().toLowerCase() === "true";
}
