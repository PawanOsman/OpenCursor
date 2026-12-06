/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Windows DPAPI (CurrentUser scope, no extra entropy): the same wrapping Chromium uses for the key in "Local State".
// Runs Windows PowerShell from System32 (not whatever is first on PATH). Data travels over stdin/stdout only, never the command line.
import { spawn, spawnSync } from "node:child_process";
import * as path from "node:path";

/** Batched: one PowerShell start per call. A blob that cannot be (un)wrapped comes back as undefined. */
export interface Dpapi {
  protect(data: readonly Buffer[]): (Buffer | undefined)[];
  unprotect(blobs: readonly Buffer[]): (Buffer | undefined)[];
}

const SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Security",
  "$req = [Console]::In.ReadToEnd() | ConvertFrom-Json",
  "$out = New-Object System.Collections.Generic.List[string]",
  "foreach ($item in @($req.items)) { try { $b = [Convert]::FromBase64String($item);" +
    " if ($req.op -eq 'protect') { $r = [Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser') }" +
    " else { $r = [Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser') };" +
    " $out.Add([Convert]::ToBase64String($r)) } catch { $out.Add('') } }",
  "[Console]::Out.Write((ConvertTo-Json -InputObject $out.ToArray() -Compress))",
].join("; ");

function powershell(): string {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
const ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT];

export function parseDpapiOutput(stdout: string, count: number): (Buffer | undefined)[] {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.trim() || "[]"); } catch { parsed = []; }
  // ConvertTo-Json writes a one-item array as a bare string.
  const list = Array.isArray(parsed) ? parsed : typeof parsed === "string" ? [parsed] : [];
  return Array.from({ length: count }, (_, i) => typeof list[i] === "string" && list[i] ? Buffer.from(list[i] as string, "base64") : undefined);
}

function request(op: "protect" | "unprotect", items: readonly Buffer[]): string {
  return JSON.stringify({ op, items: items.map(item => item.toString("base64")) });
}

function runSync(op: "protect" | "unprotect", items: readonly Buffer[]): (Buffer | undefined)[] {
  if (!items.length) return [];
  const result = spawnSync(powershell(), ARGS, { input: request(op, items), encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (result.error || result.status !== 0) {
    console.warn(`Portable keys: Windows data protection failed (${result.error?.message ?? `exit ${result.status}`}).`);
    return items.map(() => undefined);
  }
  return parseDpapiOutput(result.stdout, items.length);
}

/** Synchronous: used before the app is ready, when Chromium has not read "Local State" yet. */
export const windowsDpapi: Dpapi = {
  protect: data => runSync("protect", data),
  unprotect: blobs => runSync("unprotect", blobs),
};

/** Same, without blocking the main process (Settings, unlock). */
export function dpapiAsync(op: "protect" | "unprotect", items: readonly Buffer[]): Promise<(Buffer | undefined)[]> {
  if (!items.length) return Promise.resolve([]);
  return new Promise(resolve => {
    const child = spawn(powershell(), ARGS, { windowsHide: true });
    let stdout = "";
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.on("error", () => { clearTimeout(timer); resolve(items.map(() => undefined)); });
    child.on("close", code => { clearTimeout(timer); resolve(code === 0 ? parseDpapiOutput(stdout, items.length) : items.map(() => undefined)); });
    child.stdin.end(request(op, items));
  });
}
