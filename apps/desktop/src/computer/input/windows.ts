/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawn } from "node:child_process";
import * as path from "node:path";
import {
  ComputerError, type ComputerButton, type ComputerPoint, type ComputerRect, type ComputerWindowInfo,
} from "@opencursor/core/agent/computer/types";
import { winKey } from "../keys";
import type { DriverState, NativeCaptureRequest, NativeCaptureResult, PlatformDriver } from "../platform";
import { runProcess, type RunFn } from "../proc";
import { HelperClient, type ChildLike, type SpawnFn } from "../windowsHelper";

export const POWERSHELL = (): string => path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const defaultSpawn: SpawnFn = (file, args) => spawn(file, args, { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] }) as unknown as ChildLike;
const killTree = (pid: number): void => { try { spawn(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined); } catch { /* best effort */ } };

interface RawWindow { id: string; pid: number; exe: string; path?: string; t: string; x: number; y: number; w: number; ht: number; fg: boolean; min: boolean; el: boolean }

export function decodeWindow(raw: RawWindow): ComputerWindowInfo {
  return {
    id: String(raw.id), pid: Number(raw.pid) || 0, app: String(raw.exe || "").toLowerCase(),
    // Full image path ("" when unreadable): allowedApps entries are trusted only for programs under standard install folders (policy.ts).
    path: typeof raw.path === "string" ? raw.path.slice(0, 1024) : "",
    title: Buffer.from(String(raw.t || ""), "base64").toString("utf8").slice(0, 300),
    bounds: { x: Number(raw.x) || 0, y: Number(raw.y) || 0, width: Math.max(0, Number(raw.w) || 0), height: Math.max(0, Number(raw.ht) || 0) },
    focused: raw.fg === true, minimized: raw.min === true, elevated: raw.el === true,
  };
}

const APPS_SCRIPT = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-StartApps | ForEach-Object { $_.AppID + [char]9 + $_.Name }";
const APP_ID = /^[\w .!{}\-\\()~+@]{1,300}$/;

export interface StartApp { id: string; name: string }

export function parseStartApps(stdout: string): StartApp[] {
  const apps: StartApp[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const id = line.slice(0, tab).trim();
    const name = line.slice(tab + 1).trim();
    if (id && name && APP_ID.test(id)) apps.push({ id, name });
  }
  return apps;
}

/** Exact (case-insensitive) match first, then a unique prefix, then a unique substring. */
export function resolveApp(apps: readonly StartApp[], wanted: string): { app?: StartApp; candidates: string[] } {
  const w = wanted.trim().toLowerCase();
  const exact = apps.filter(a => a.name.toLowerCase() === w);
  if (exact.length >= 1) return { app: exact[0], candidates: [] };
  for (const test of [(n: string) => n.startsWith(w), (n: string) => n.includes(w)]) {
    const hits = apps.filter(a => test(a.name.toLowerCase()));
    if (hits.length === 1) return { app: hits[0], candidates: [] };
    if (hits.length > 1) return { candidates: hits.slice(0, 6).map(a => a.name) };
  }
  return { candidates: [] };
}

export interface WindowsDriverOptions {
  dir: string;
  spawn?: SpawnFn;
  run?: RunFn;
  script?: string;
}

export class WindowsDriver implements PlatformDriver {
  readonly name = "Windows SendInput helper";
  private readonly client: HelperClient;
  private readonly run: RunFn;
  private appsCache?: { at: number; apps: StartApp[] };
  private state?: DriverState;

  constructor(options: WindowsDriverOptions) {
    this.run = options.run ?? runProcess;
    this.client = new HelperClient({ dir: options.dir, script: options.script, spawn: options.spawn ?? defaultSpawn, powershell: POWERSHELL(), killTree });
  }

  get restarts(): number { return this.client.restarts; }

  async start(): Promise<DriverState> {
    try {
      const info = await this.client.ensure();
      this.state = { ready: true, elevated: info.elevated, dpi: info.dpi, sessionType: "win32", detail: `${this.client.restarts ? `restarted ${this.client.restarts}x; ` : ""}${info.dpi ? "per-monitor DPI aware" : "DPI awareness unavailable (coordinates may be scaled)"}` };
    } catch (error) {
      this.state = { ready: false, elevated: false, sessionType: "win32", detail: error instanceof Error ? error.message : String(error) };
    }
    return this.state;
  }

  async capture(request: NativeCaptureRequest): Promise<NativeCaptureResult> {
    const rect = (r: ComputerRect) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    const r = await this.client.request<{ signature: string; blank: boolean; unchanged?: boolean; b64?: string; w: number; h: number; tb64?: string; tw?: number; th?: number }>("capture", {
      x: Math.round(request.area.x), y: Math.round(request.area.y), w: Math.round(request.area.width), h: Math.round(request.area.height),
      ow: request.out.width, oh: request.out.height, q: request.quality,
      keep: request.keep.map(rect), masks: request.masks.map(rect),
      ...(request.thumb ? { tw: request.thumb.width, th: request.thumb.height, tq: request.thumb.quality } : {}),
      ...(request.signatureOnly ? { sig: true } : {}),
      ...(request.unlessSignature ? { unless: request.unlessSignature } : {}),
    }, { timeoutMs: 8000, idempotent: true });
    return {
      signature: String(r.signature), blank: r.blank === true, ...(r.unchanged ? { unchanged: true } : {}),
      ...(r.b64 ? { image: { base64: r.b64, width: Number(r.w), height: Number(r.h) } } : {}),
      ...(r.tb64 ? { thumb: { base64: r.tb64, width: Number(r.tw), height: Number(r.th) } } : {}),
    };
  }

  async cursor(): Promise<ComputerPoint> {
    const r = await this.client.request<{ x: number; y: number }>("cursor", undefined, { idempotent: true });
    return { x: Number(r.x), y: Number(r.y) };
  }

  async glide(to: ComputerPoint, ms: number): Promise<void> {
    await this.client.request("glide", { x: to.x, y: to.y, ms }, { timeoutMs: 5000 + ms });
  }

  async button(button: ComputerButton, act: "down" | "up" | "click", count = 1): Promise<void> {
    await this.client.request("button", { b: button, act, n: count }, { timeoutMs: 5000 });
  }

  async drag(from: ComputerPoint, to: ComputerPoint, button: ComputerButton, ms: number): Promise<void> {
    await this.client.request("drag", { x0: from.x, y0: from.y, x1: to.x, y1: to.y, b: button, ms }, { timeoutMs: 8000 + ms });
  }

  async wheel(dx: number, dy: number): Promise<void> {
    await this.client.request("wheel", { dx, dy });
  }

  async type(text: string, delayMs: number): Promise<void> {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    await this.client.request("type", { b64, delay: delayMs }, { timeoutMs: 5000 + text.length * (delayMs + 1) });
  }

  async keys(act: "press" | "down" | "up", keys: string[]): Promise<void> {
    const vks = keys.map(key => winKey(key).vk);
    await this.client.request("keys", { act, vks });
  }

  async releaseAll(): Promise<void> {
    if (!this.client.running) return;
    await this.client.request("releaseAll", undefined, { timeoutMs: 3000 }).catch(() => undefined);
  }

  abort(): void { this.client.abort(); }

  async reset(): Promise<void> { await this.client.reset(); }

  async windows(): Promise<ComputerWindowInfo[]> {
    const r = await this.client.request<{ windows: RawWindow[] }>("windows", undefined, { idempotent: true });
    return (Array.isArray(r.windows) ? r.windows : []).map(decodeWindow);
  }

  async windowAt(point: ComputerPoint): Promise<ComputerWindowInfo | undefined> {
    const r = await this.client.request<{ window?: RawWindow | null }>("windowAt", { x: point.x, y: point.y }, { idempotent: true });
    return r.window ? decodeWindow(r.window) : undefined;
  }

  async foreground(): Promise<ComputerWindowInfo | undefined> {
    const r = await this.client.request<{ window?: RawWindow | null }>("foreground", undefined, { idempotent: true });
    return r.window ? decodeWindow(r.window) : undefined;
  }

  async focus(id: string): Promise<boolean> {
    if (!/^0x[0-9a-f]{1,16}$/i.test(id)) throw new ComputerError("BAD_ARGUMENT", "Invalid window id.");
    const r = await this.client.request<{ fg: boolean }>("focus", { id }, { timeoutMs: 3000 });
    return r.fg === true;
  }

  private async startApps(): Promise<StartApp[]> {
    if (this.appsCache && Date.now() - this.appsCache.at < 5 * 60_000) return this.appsCache.apps;
    const result = await this.run(POWERSHELL(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", APPS_SCRIPT], { timeoutMs: 8000 });
    if (result.timedOut) throw new ComputerError("TIMEOUT", "Listing installed applications timed out.");
    const apps = parseStartApps(result.stdout);
    if (apps.length === 0) throw new ComputerError("DRIVER", `Could not list installed applications. ${result.stderr.slice(0, 200)}`.trim());
    this.appsCache = { at: Date.now(), apps };
    return apps;
  }

  private async pickApp(name: string): Promise<StartApp> {
    const { app, candidates } = resolveApp(await this.startApps(), name);
    if (!app) {
      throw new ComputerError("NOT_FOUND", candidates.length
        ? `"${name}" matches several applications: ${candidates.join(", ")}. Use the full name.`
        : `No installed application named "${name}" was found.`);
    }
    return app;
  }

  async resolveApp(name: string): Promise<string> { return (await this.pickApp(name)).name; }

  async launch(name: string): Promise<string> {
    const app = await this.pickApp(name);
    const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
    // explorer.exe returns a non-zero exit code even when the launch worked.
    await this.run(explorer, [`shell:AppsFolder\\${app.id}`], { timeoutMs: 5000 });
    return app.name;
  }

  async focusedPassword(): Promise<boolean> {
    try { return (await this.client.request<{ password: boolean }>("focusedPassword", undefined, { timeoutMs: 3000 })).password === true; }
    catch { return true; } // the check failed or timed out: treat the focused field as a password field (fail closed)
  }

  async secureDesktop(): Promise<boolean> {
    try { return (await this.client.request<{ secure: boolean }>("desktopState", undefined, { idempotent: true, timeoutMs: 3000 })).secure === true; }
    catch { return false; }
  }

  async dispose(): Promise<void> { await this.client.dispose(); }

  // ---- SPEC8b-uac-service: the already-elevated helper creates a transient LocalSystem service (SCM) that spawns a SYSTEM worker on Winlogon.
  /** Compiles+locks the worker exe, creates the DACL'd pipe and the transient service, and resolves with the worker's pid and the service name, or throws. */
  async uacServiceStart(sourcePath: string, secret: string, sourceSha256: string): Promise<{ pid: number; service: string }> {
    // OcHelper verifies the source hash, then compiles the exe and writes the secret into a fresh admin-only directory it creates (not next to `source`, which may be on a portable/USB data root).
    const r = await this.client.request<{ ok: boolean; pid?: number; service?: string; reason?: string }>("uacServiceStart", { source: sourcePath, secret, sha256: sourceSha256 }, { timeoutMs: 20_000 });
    if (!r.ok || typeof r.pid !== "number" || typeof r.service !== "string") throw new ComputerError("DRIVER", r.reason || "could not start the UAC service");
    return { pid: r.pid, service: r.service };
  }
  uacSend(line: string): void { this.client.request("uacSend", { line }, { timeoutMs: 2000 }).catch(() => undefined); }
  uacServiceStop(): void { this.client.request("uacServiceStop", undefined, { timeoutMs: 5000 }).catch(() => undefined); }
  onUac(onLine: (line: string) => void, onExit: () => void): void { this.client.setUacListeners(onLine, onExit); }
}
