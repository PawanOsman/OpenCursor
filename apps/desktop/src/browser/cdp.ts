/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Chrome DevTools Protocol access to one tab (Electron webContents.debugger), plus the console/network capture buffers.
// Electron allows a single debugger client per webContents, so everything (page dialogs, picker metadata, automation) shares this one.
import type { WebContents } from "electron";

export type CdpHandler = (params: any, sessionId?: string) => void;
export interface Cdp {
  send<T = any>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number): Promise<T>;
  on(method: string, fn: CdpHandler): () => void;
}

export class CdpError extends Error {
  constructor(readonly method: string, message: string) { super(`${method}: ${message}`); }
}

const COMMAND_TIMEOUT_MS = 15_000;
/** Domains re-enabled after the debugger had to be re-attached (DevTools opening detaches the client). */
const DOMAINS = ["Page", "Runtime", "DOM", "Network", "Log", "Accessibility"] as const;

export class ElectronCdp implements Cdp {
  private handlers = new Map<string, Set<CdpHandler>>();
  private wantEnabled = false;
  private listening = false;

  constructor(private readonly wc: WebContents) {}

  private get alive(): boolean { return !this.wc.isDestroyed(); }

  private ensureAttached(): void {
    if (!this.alive) throw new CdpError("attach", "the tab was closed");
    const dbg = this.wc.debugger;
    if (!this.listening) {
      this.listening = true;
      dbg.on("message", (_event, method: string, params: unknown, sessionId?: string) => {
        const set = this.handlers.get(method);
        if (set) for (const fn of [...set]) { try { fn(params, sessionId || undefined); } catch (error) { console.warn(`cdp handler ${method} failed`, error); } }
      });
    }
    if (!dbg.isAttached()) {
      dbg.attach("1.3");
      if (this.wantEnabled) void this.replayEnables();
    }
  }

  private async replayEnables(): Promise<void> {
    // Each enable has its own short timeout: a domain the page cannot answer must not hold up the whole tab.
    for (const d of DOMAINS) await this.send(`${d}.enable`, undefined, undefined, 4000).catch(error => console.warn("browser cdp enable failed", d, error instanceof Error ? error.message : error));
    await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, undefined, 4000).catch(() => undefined);
  }

  /** Turns on the domains automation needs (idempotent). */
  async enable(): Promise<void> {
    this.ensureAttached();
    if (this.wantEnabled) return;
    this.wantEnabled = true;
    await this.replayEnables();
  }

  async send<T = any>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    this.ensureAttached();
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CdpError(method, `no answer after ${Math.round(timeoutMs / 1000)}s (the page may be busy or showing a dialog)`)), timeoutMs); });
    try {
      return await Promise.race([sessionId ? this.wc.debugger.sendCommand(method, params, sessionId) : this.wc.debugger.sendCommand(method, params), timeout]) as T;
    } catch (error) {
      if (error instanceof CdpError) throw error;
      throw new CdpError(method, error instanceof Error ? error.message : String(error));
    } finally { if (timer) clearTimeout(timer); if (process.env.OPENCURSOR_BROWSER_DEBUG && Date.now() - started > 150) console.log("cdp slow", method, Date.now() - started, "ms"); }
  }

  on(method: string, fn: CdpHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, set = new Set());
    set.add(fn);
    return () => { set!.delete(fn); };
  }
}

// ---------------------------------------------------------------- capture buffers

export interface ConsoleEntry { at: number; level: string; text: string; source?: string }
export interface NetworkEntry {
  id: string; method: string; url: string; type: string; status?: number; mime?: string; size?: number; failure?: string; start: number; end?: number;
}

export const CAPTURE_LIMITS = { console: 500, consoleText: 200, network: 300, queryChars: 120 } as const;
const LEVEL_RANK: Record<string, number> = { debug: 0, log: 1, info: 1, warning: 2, warn: 2, error: 3 };
export const levelAtLeast = (level: string, min: string): boolean => (LEVEL_RANK[level] ?? 1) >= (LEVEL_RANK[min] ?? 0);

const redactUrl = (url: string): string => {
  if (url.startsWith("data:")) return url.slice(0, 40) + "…";
  const i = url.indexOf("?");
  return i < 0 || url.length - i <= CAPTURE_LIMITS.queryChars ? url : `${url.slice(0, i + CAPTURE_LIMITS.queryChars)}…`;
};

/** Ring buffers fed from CDP events. Safe to construct against any Cdp, so tests can drive it with a fake. */
export class TabCapture {
  readonly console: ConsoleEntry[] = [];
  private readonly requests = new Map<string, NetworkEntry>();
  private readonly order: string[] = [];
  inflight = 0;
  lastNetworkAt = Date.now();
  private errorsSeen = 0;
  private disposers: (() => void)[] = [];

  attach(cdp: Cdp): void {
    const off = (method: string, fn: CdpHandler) => this.disposers.push(cdp.on(method, fn));
    off("Runtime.consoleAPICalled", p => {
      const text = (p.args ?? []).map((a: any) => a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : a.description ?? a.type ?? "").join(" ");
      this.pushConsole({ level: p.type === "warning" ? "warning" : p.type === "assert" ? "error" : p.type, text, source: p.stackTrace?.callFrames?.[0]?.url });
    });
    off("Runtime.exceptionThrown", p => {
      const d = p.exceptionDetails ?? {};
      this.pushConsole({ level: "error", text: d.exception?.description ?? d.text ?? "Uncaught exception", source: d.url });
    });
    off("Log.entryAdded", p => this.pushConsole({ level: p.entry?.level === "verbose" ? "debug" : p.entry?.level ?? "info", text: p.entry?.text ?? "", source: p.entry?.url }));
    off("Network.requestWillBeSent", p => {
      const redirected = p.redirectResponse && this.requests.get(p.requestId);
      if (redirected) { redirected.status = p.redirectResponse.status; redirected.end = Date.now(); this.inflight = Math.max(0, this.inflight - 1); }
      const key = redirected ? `${p.requestId}#${Date.now()}` : p.requestId;
      if (redirected) { this.requests.delete(p.requestId); this.requests.set(key, redirected); this.order[this.order.indexOf(p.requestId)] = key; }
      this.requests.set(p.requestId, { id: p.requestId, method: p.request?.method ?? "GET", url: redactUrl(p.request?.url ?? ""), type: p.type ?? "Other", start: Date.now() });
      this.order.push(p.requestId);
      if (this.order.length > CAPTURE_LIMITS.network) { const old = this.order.shift()!; this.requests.delete(old); }
      this.inflight++; this.lastNetworkAt = Date.now();
    });
    off("Network.responseReceived", p => { const r = this.requests.get(p.requestId); if (r) { r.status = p.response?.status; r.mime = p.response?.mimeType; } });
    off("Network.loadingFinished", p => { const r = this.requests.get(p.requestId); if (r) { r.size = p.encodedDataLength; r.end = Date.now(); } this.inflight = Math.max(0, this.inflight - 1); this.lastNetworkAt = Date.now(); });
    off("Network.loadingFailed", p => { const r = this.requests.get(p.requestId); if (r) { r.failure = p.canceled ? "canceled" : p.errorText ?? "failed"; r.end = Date.now(); r.status ??= 0; } this.inflight = Math.max(0, this.inflight - 1); this.lastNetworkAt = Date.now(); });
  }

  detach(): void { for (const d of this.disposers) d(); this.disposers = []; }

  private pushConsole(entry: Omit<ConsoleEntry, "at">): void {
    this.console.push({ at: Date.now(), ...entry, text: entry.text.slice(0, CAPTURE_LIMITS.consoleText) });
    if (this.console.length > CAPTURE_LIMITS.console) this.console.shift();
  }

  /** Console rows at or above `level`, newest last. */
  readConsole(opts: { level?: string; since?: number; limit?: number; clear?: boolean }): ConsoleEntry[] {
    const rows = this.console.filter(e => levelAtLeast(e.level, opts.level ?? "debug") && e.at >= (opts.since ?? 0)).slice(-(opts.limit ?? 200));
    if (opts.clear) this.console.length = 0;
    return rows;
  }
  /** Errors logged since the previous call (for the snapshot header). */
  newErrors(): number {
    const total = this.console.filter(e => e.level === "error").length;
    const added = Math.max(0, total - this.errorsSeen);
    this.errorsSeen = total;
    return added;
  }

  readNetwork(opts: { filter?: string; status?: number; type?: string; limit?: number; clear?: boolean }): NetworkEntry[] {
    const all = this.order.map(id => this.requests.get(id)).filter((x): x is NetworkEntry => !!x);
    const rows = all.filter(r =>
      (!opts.filter || r.url.toLowerCase().includes(opts.filter.toLowerCase())) &&
      (opts.status === undefined || (r.status ?? -1) === opts.status) &&
      (!opts.type || r.type.toLowerCase() === opts.type.toLowerCase())).slice(-(opts.limit ?? 100));
    if (opts.clear) { this.requests.clear(); this.order.length = 0; }
    return rows;
  }
}

export function formatConsole(rows: ConsoleEntry[]): string {
  if (!rows.length) return "(no console messages)";
  return rows.map(r => `[${r.level}] ${r.text}${r.source ? `  (${r.source.slice(0, 120)})` : ""}`).join("\n");
}
export function formatNetwork(rows: NetworkEntry[]): string {
  if (!rows.length) return "(no network requests recorded)";
  return rows.map(r => `${r.id} ${r.method} ${r.status ?? "…"} ${r.type} ${r.url}${r.failure ? ` FAILED ${r.failure}` : ""}${r.size !== undefined ? ` ${r.size}B` : ""}${r.end ? ` ${r.end - r.start}ms` : ""}`).join("\n");
}
