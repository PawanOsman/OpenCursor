/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Electron-free building blocks of the terminal API: bounded output retention,
// pty flow control, per-sender id ownership and shell profile discovery.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { TerminalProfileInfo } from "@opencursor/ui/shared/desktopApi";
import { fail } from "./guard";

/** Keeps the last `limit` characters written to it. */
export class OutputRing {
  private chunks: string[] = [];
  private size = 0;
  constructor(private readonly limit: number) {}
  append(data: string): void {
    if (!data) return;
    if (data.length >= this.limit) { this.chunks = [data.slice(data.length - this.limit)]; this.size = this.chunks[0].length; return; }
    this.chunks.push(data); this.size += data.length;
    while (this.size > this.limit && this.chunks.length > 1) {
      const excess = this.size - this.limit;
      const first = this.chunks[0];
      if (first.length <= excess) { this.chunks.shift(); this.size -= first.length; }
      else { this.chunks[0] = first.slice(excess); this.size -= excess; }
    }
    if (this.size > this.limit) { const joined = this.chunks.join(""); this.chunks = [joined.slice(joined.length - this.limit)]; this.size = this.chunks[0].length; }
  }
  snapshot(): string {
    if (this.chunks.length > 1) this.chunks = [this.chunks.join("")];
    return this.chunks[0] ?? "";
  }
  get length(): number { return this.size; }
}

/** Pause above `high` unacknowledged characters, resume at or below `low`. */
export class FlowControl {
  private pending = 0;
  private isPaused = false;
  constructor(private readonly high: number, private readonly low: number) {}
  /** Records characters sent to the renderer; returns true when the pty must be paused now. */
  sent(chars: number): boolean {
    this.pending += Math.max(0, chars);
    if (!this.isPaused && this.pending > this.high) { this.isPaused = true; return true; }
    return false;
  }
  /** Records characters consumed by the renderer; returns true when the pty must be resumed now. */
  ack(chars: number): boolean {
    this.pending = Math.max(0, this.pending - Math.max(0, chars));
    if (this.isPaused && this.pending <= this.low) { this.isPaused = false; return true; }
    return false;
  }
  /** A renderer that re-attaches lost its unacknowledged data. */
  reset(): boolean { this.pending = 0; const wasPaused = this.isPaused; this.isPaused = false; return wasPaused; }
  get unacked(): number { return this.pending; }
  get paused(): boolean { return this.isPaused; }
}

/** Splits text into chunks of at most `max` characters without cutting a surrogate pair. */
export function chunkText(text: string, max: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + max);
    if (end < text.length) { const code = text.charCodeAt(end - 1); if (code >= 0xd800 && code <= 0xdbff) end--; }
    out.push(text.slice(i, end)); i = end;
  }
  return out;
}

/** Terminals keyed by id; every lookup is bound to the sender that created the id. */
export class TerminalRegistry<T> {
  private items = new Map<string, { owner: number; value: T }>();
  private counter = 0;
  constructor(private readonly max: number) {}
  create(owner: number, make: (id: string) => T): { id: string; value: T } {
    if (this.count(owner) >= this.max) fail("LIMIT", `At most ${this.max} terminals can be open`);
    const id = `t${++this.counter}`;
    const value = make(id);
    this.items.set(id, { owner, value });
    return { id, value };
  }
  /** Same error for unknown ids and ids owned by another sender, so ids cannot be probed. */
  get(id: unknown, owner: number): T {
    const entry = typeof id === "string" ? this.items.get(id) : undefined;
    if (!entry || entry.owner !== owner) fail("NO_SUCH_ID", "No such terminal");
    return entry.value;
  }
  find(id: unknown, owner: number): T | undefined {
    const entry = typeof id === "string" ? this.items.get(id) : undefined;
    return entry && entry.owner === owner ? entry.value : undefined;
  }
  remove(id: string): void { this.items.delete(id); }
  list(owner: number): T[] { return [...this.items.values()].filter(entry => entry.owner === owner).map(entry => entry.value); }
  count(owner: number): number { return this.list(owner).length; }
  all(): Array<{ id: string; owner: number; value: T }> { return [...this.items].map(([id, entry]) => ({ id, ...entry })); }
  clear(): void { this.items.clear(); }
}

export interface ShellProfile extends TerminalProfileInfo { file: string; args: string[] }

const exists = async (file: string | undefined) => { if (!file) return false; try { await fs.access(file); return true; } catch { return false; } };

export async function discoverProfiles(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, has: (file: string) => Promise<boolean> = exists): Promise<ShellProfile[]> {
  const list: ShellProfile[] = [];
  if (platform === "win32") {
    list.push({ id: "powershell", label: "PowerShell", file: "powershell.exe", args: ["-NoLogo"] });
    list.push({ id: "cmd", label: "Command Prompt", file: env.ComSpec && /\.exe$/i.test(env.ComSpec) ? env.ComSpec : "cmd.exe", args: [] });
    const bases = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")].filter((value): value is string => !!value);
    for (const base of bases) {
      const bash = path.join(base, "Git", "bin", "bash.exe");
      if (await has(bash)) { list.push({ id: "git-bash", label: "Git Bash", file: bash, args: ["-i", "-l"] }); break; }
    }
    const wsl = env.SystemRoot ? path.join(env.SystemRoot, "System32", "wsl.exe") : undefined;
    if (wsl && await has(wsl)) list.push({ id: "wsl", label: "WSL", file: wsl, args: [] });
    return list;
  }
  const seen = new Set<string>();
  const add = async (file: string | undefined, args: string[]) => {
    if (!file || !path.isAbsolute(file) || !(await has(file))) return;
    const name = path.basename(file);
    if (seen.has(name)) return;
    seen.add(name);
    list.push({ id: name, label: name, file, args });
  };
  await add(env.SHELL, ["-l"]);
  for (const name of ["bash", "zsh", "sh"]) {
    for (const dir of ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]) {
      const file = path.posix.join(dir, name);
      if (await has(file)) { await add(file, ["-l"]); break; }
    }
  }
  return list;
}

/** Environment for a child shell: strings only, with the terminal identification variables set. */
export function shellEnvironment(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) if (typeof value === "string") env[key] = value;
  delete env.ELECTRON_RUN_AS_NODE;
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "OpenCursor" };
}
