/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Cloudflare quick tunnel: runs `cloudflared tunnel --url http://127.0.0.1:<port>` and reads the public
// https://<random>.trycloudflare.com address it prints. The address changes every time the tunnel starts.
import { spawn, type ChildProcess } from "node:child_process";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export type TunnelStatus =
  | { state: "stopped" }
  | { state: "starting" }
  | { state: "running"; url: string }
  | { state: "error"; error: string };

const QUICK_URL = /https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com\b/i;
/** No address after this long means cloudflared could not reach Cloudflare. */
const START_TIMEOUT_MS = 45_000;
const LOG_TAIL = 40;

export function findQuickTunnelUrl(output: string): string | undefined {
  return QUICK_URL.exec(output)?.[0].toLowerCase();
}

/** The most useful line of cloudflared's output for an error message. */
export function lastError(lines: string[]): string | undefined {
  const line = [...lines].reverse().find(item => /\b(ERR|error|failed)\b/i.test(item));
  return line?.replace(/^\S+\s+(ERR|INF|WRN)\s+/, "").slice(0, 300);
}

/** The only file names a configured cloudflared path may have. */
export function isCloudflaredName(file: string): boolean {
  return /^cloudflared(\.exe)?$/i.test(path.basename(file.replace(/\\/g, "/")));
}

/** Finds cloudflared: a configured path, then PATH, then the usual install folders. */
export async function locateCloudflared(configured: string | undefined, platform = process.platform, env = process.env): Promise<string | undefined> {
  const isFile = async (file: string) => !!(await fs.stat(file).catch(() => undefined))?.isFile();
  if (configured) return path.isAbsolute(configured) && isCloudflaredName(configured) && (await isFile(configured)) ? configured : undefined;
  const exe = platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  if (platform === "win32") {
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]]) if (base) dirs.push(path.join(base, "cloudflared"));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  } else dirs.push("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin");
  for (const dir of dirs) {
    const candidate = path.join(dir, exe);
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

export function cloudflaredVersion(file: string): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile(file, ["--version"], { windowsHide: true, timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout.trim().split("\n")[0]?.slice(0, 120)));
  });
}

export class QuickTunnel {
  private child: ChildProcess | undefined;
  private status: TunnelStatus = { state: "stopped" };
  private lines: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onChange: (status: TunnelStatus) => void = () => undefined, private readonly log: (message: string) => void = () => undefined) {}

  current(): TunnelStatus { return this.status; }

  start(binary: string, port: number): void {
    this.stop();
    this.lines = [];
    this.set({ state: "starting" });
    // --no-autoupdate: the app owns this process; it must not replace its own binary while running.
    const child = spawn(binary, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    const read = (chunk: Buffer) => {
      if (this.child !== child) return;
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) if (line.trim()) { this.lines.push(line.trim()); if (this.lines.length > LOG_TAIL) this.lines.shift(); }
      const url = findQuickTunnelUrl(text);
      if (url && this.status.state !== "running") {
        this.clearTimer();
        this.log(`OpenCursor web: quick tunnel at ${url}`);
        this.set({ state: "running", url });
      }
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("error", error => { if (this.child === child) this.fail(`cloudflared did not start: ${error.message}`); });
    child.on("exit", code => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(lastError(this.lines) ?? `cloudflared stopped (exit code ${code ?? "unknown"}).`);
    });
    this.timer = setTimeout(() => { if (this.child === child && this.status.state === "starting") { this.stop(); this.set({ state: "error", error: lastError(this.lines) ?? "cloudflared did not report a tunnel address. Check the internet connection." }); } }, START_TIMEOUT_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.clearTimer();
    const child = this.child;
    this.child = undefined;
    if (child && child.exitCode === null) child.kill();
    if (this.status.state !== "stopped" && this.status.state !== "error") this.set({ state: "stopped" });
  }

  /** Shows an error without starting anything (for example: cloudflared is not installed). */
  fail(error: string): void {
    this.clearTimer();
    this.set({ state: "error", error });
  }

  private set(status: TunnelStatus): void {
    this.status = status;
    this.onChange(status);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
