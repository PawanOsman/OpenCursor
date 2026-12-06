/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawn } from "node:child_process";

export interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }
export interface RunOptions { timeoutMs?: number; maxBytes?: number; env?: NodeJS.ProcessEnv; input?: string }
export type RunFn = (file: string, args: string[], options?: RunOptions) => Promise<RunResult>;

/** argv-only child process with a hard timeout and bounded output. Never goes through a shell. */
export const runProcess: RunFn = (file, args, options = {}) => new Promise<RunResult>(resolve => {
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (result: RunResult) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(result); };
  let child: ReturnType<typeof spawn>;
  try { child = spawn(file, args, { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"], env: options.env ?? process.env }); }
  catch (error) { resolve({ code: null, stdout, stderr, timedOut: false, error: error instanceof Error ? error.message : String(error) }); return; }
  timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch { /* already gone */ } }, timeoutMs);
  timer.unref?.();
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => { if (stdout.length < maxBytes) stdout += chunk; });
  child.stderr?.on("data", (chunk: string) => { if (stderr.length < 64 * 1024) stderr += chunk; });
  child.on("error", error => finish({ code: null, stdout, stderr, timedOut, error: error.message }));
  child.on("close", code => finish({ code, stdout, stderr, timedOut }));
  child.stdin?.on("error", () => { /* process exited before reading stdin */ });
  if (options.input !== undefined) child.stdin?.end(options.input); else child.stdin?.end();
});
