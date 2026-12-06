/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-memory ComputerHost for unit tests of the tool, the loop and the chat host. Records every call, never
// touches the real machine. Not imported by production code.
import { resolveSharedDisplays } from "./displayScope";
import {
  ComputerError,
  type ComputerAuditEntry, type ComputerCapture, type ComputerCaptureRequest, type ComputerDisplayInfo, type ComputerHost,
  type ComputerHostStatus, type ComputerInputOp, type ComputerPoint, type ComputerUacCheckResult, type ComputerUacProbe, type ComputerUacRespondRequest, type ComputerUacRespondResult, type ComputerTarget, type ComputerUseConfig, type ComputerView, type ComputerWindowInfo,
} from "./types";

export const NOTEPAD: ComputerTarget = { app: "notepad.exe", title: "Untitled - Notepad", pid: 10, windowId: "0x10" };

export interface FakeHostOptions {
  physical?: { width: number; height: number };
  scale?: number;
  windows?: ComputerWindowInfo[];
  target?: ComputerTarget;
  foreground?: ComputerTarget;
  status?: Partial<ComputerHostStatus>;
  /** Extra displays to the right of the primary one (1920x1080 each unless given). */
  extraDisplays?: Array<{ id: string; width?: number; height?: number }>;
  /** Simulated latency of every host call, ms (benchmarks). */
  latencyMs?: number;
}

export class FakeComputerHost implements ComputerHost {
  readonly platform = "win32" as const;
  calls: Array<{ method: string; arg?: unknown }> = [];
  inputs: ComputerInputOp[] = [];
  captures: ComputerCaptureRequest[] = [];
  auditLog: ComputerAuditEntry[] = [];
  clipboardText = "";
  stopped = false;
  held = 0;
  releaseCount = 0;
  begun: string[] = [];
  disposed = 0;
  activities: string[] = [];
  /** Throw this from the next input() call. */
  failNextInput?: Error;
  /** input() blocks until its signal aborts (to test mid-action abort). */
  blockInput = false;
  failCapture?: Error;
  /** Change signature returned by captures; set a new value to simulate the screen changing. */
  signature = "sig-1";
  prewarmed = 0;
  /** UAC prompt handling: what uacProbe() reports, and what uacRespond() answers (scripted). */
  uacProbeValue: ComputerUacProbe = { kind: "none" };
  uacResponses: ComputerUacRespondRequest[] = [];
  uacResult: ComputerUacRespondResult = { ok: true, clicked: "no", decidedBy: "agent", closed: true };
  /** uacRespond() blocks until its signal aborts (a Yes waiting for the physical chord). */
  blockUac = false;
  uacCheckValue: ComputerUacCheckResult = { ok: true, message: "ok", helper: "idle" };
  identified: string[] = [];
  private displayListeners = new Set<() => void>();
  saved: string[] = [];
  views = new Map<string, ComputerView>();
  target: ComputerTarget;
  fg: ComputerTarget;
  windowList: ComputerWindowInfo[];
  statusValue: ComputerHostStatus;
  settings?: ComputerUseConfig;
  private listeners = new Set<(reason: string) => void>();
  private viewSeq = 0;
  private epoch = 1;
  readonly audit = {
    append: (entry: ComputerAuditEntry) => { this.auditLog.push(entry); },
    list: async (limit?: number) => this.auditLog.slice(-(limit ?? 100)).reverse(),
    clear: async () => { this.auditLog = []; },
  };
  readonly clipboard = {
    read: async () => { this.calls.push({ method: "clipboard.read" }); return this.clipboardText; },
    write: async (text: string) => { this.calls.push({ method: "clipboard.write", arg: text }); this.clipboardText = text; },
  };

  constructor(private readonly options: FakeHostOptions = {}) {
    this.target = options.target ?? NOTEPAD;
    this.fg = options.foreground ?? this.target;
    this.windowList = options.windows ?? [{ id: "0x10", pid: 10, app: "notepad.exe", title: "Untitled - Notepad", bounds: { x: 100, y: 100, width: 800, height: 600 }, focused: true, minimized: false }];
    this.statusValue = {
      available: true, platform: "win32", driver: { name: "fake", ready: true }, capture: { ready: true }, permissions: { screen: "n/a", accessibility: "n/a" },
      elevated: false, displays: 1, shortcutRegistered: true, running: false, hints: [], ...options.status,
    };
  }

  get physical() { return this.options.physical ?? { width: 1920, height: 1080 }; }
  /** Simulates a monitor layout change: older views become invalid. */
  bumpEpoch() { this.epoch++; }

  private async lag(): Promise<void> { if (this.options.latencyMs) await new Promise(resolve => setTimeout(resolve, this.options.latencyMs)); }
  async prewarm() { this.prewarmed++; }
  onDisplaysChanged(listener: () => void) { this.displayListeners.add(listener); return { dispose: () => { this.displayListeners.delete(listener); } }; }
  /** Simulates a monitor being plugged in or out. */
  fireDisplaysChanged() { this.epoch++; for (const l of [...this.displayListeners]) l(); }
  async identifyDisplay(id: string) { this.identified.push(id); }

  async status() { this.calls.push({ method: "status" }); await this.lag(); return this.statusValue; }
  async test() { return { ok: true, status: this.statusValue, input: { ok: true, ms: 1 }, hints: [] }; }
  async displays(): Promise<ComputerDisplayInfo[]> {
    const list: ComputerDisplayInfo[] = [{ id: "1001", index: 1, name: "Display 1", primary: true, bounds: { x: 0, y: 0, ...this.physical }, scaleFactor: this.options.scale ?? 1 }];
    let x = this.physical.width;
    for (const extra of this.options.extraDisplays ?? []) {
      const width = extra.width ?? 1920, height = extra.height ?? 1080;
      list.push({ id: extra.id, index: list.length + 1, name: `Display ${list.length + 1}`, primary: false, bounds: { x, y: 0, width, height }, scaleFactor: 1 });
      x += width;
    }
    return list;
  }

  private checkView(viewId: string | undefined) {
    if (viewId === undefined) return;
    const view = this.views.get(viewId);
    if (!view || view.epoch !== this.epoch) throw new ComputerError("BAD_VIEW", "error: the screen layout changed; take a new screenshot");
  }

  async capture(request: ComputerCaptureRequest, signal?: AbortSignal): Promise<ComputerCapture> {
    this.calls.push({ method: "capture", arg: request });
    this.captures.push(request);
    signal?.throwIfAborted();
    if (this.failCapture) throw this.failCapture;
    let origin: ComputerPoint = { x: 0, y: 0 };
    let physical = this.physical;
    this.checkView(request.viewId);
    await this.lag();
    // Display scope: the shared displays form one bounding box (multi-display view).
    let displayIds: string[] | undefined;
    let regions: ComputerView["regions"];
    let layout: ComputerCapture["layout"];
    if (!request.region && !request.display && !request.window) {
      const all = await this.displays();
      const scoped = request.scope ? resolveSharedDisplays(all, { displayScope: request.scope.scope, displays: request.scope.displays }).shared : all.slice(0, 1);
      if (scoped.length > 1) {
        const x0 = Math.min(...scoped.map(d => d.bounds.x)), y0 = Math.min(...scoped.map(d => d.bounds.y));
        const x1 = Math.max(...scoped.map(d => d.bounds.x + d.bounds.width)), y1 = Math.max(...scoped.map(d => d.bounds.y + d.bounds.height));
        origin = { x: x0, y: y0 };
        physical = { width: x1 - x0, height: y1 - y0 };
        displayIds = scoped.map(d => d.id);
        regions = scoped.map(d => ({ ...d.bounds }));
        layout = [];
      } else if (scoped.length === 1) {
        origin = { x: scoped[0].bounds.x, y: scoped[0].bounds.y };
        physical = { width: scoped[0].bounds.width, height: scoped[0].bounds.height };
      }
    }
    if (request.region && request.viewId) {
      const base = this.views.get(request.viewId)!;
      const [x0, y0, x1, y1] = request.region;
      const sx = base.physical.width / base.image.width;
      const sy = base.physical.height / base.image.height;
      origin = { x: base.origin.x + Math.round(x0 * sx), y: base.origin.y + Math.round(y0 * sy) };
      physical = { width: Math.round((x1 - x0) * sx), height: Math.round((y1 - y0) * sy) };
    }
    const scale = request.maxEdge === 0 ? 1 : Math.min(1, request.maxEdge / Math.max(physical.width, physical.height));
    const image = { width: Math.max(1, Math.round(physical.width * scale)), height: Math.max(1, Math.round(physical.height * scale)) };
    const view: ComputerView = { viewId: `v${++this.viewSeq}`, displayId: request.display ?? displayIds?.join("+") ?? "1001", origin, physical, image, epoch: this.epoch, ...(regions ? { regions, displayIds } : {}) };
    if (layout) {
      const all = await this.displays();
      for (const d of all.filter(x => displayIds!.includes(x.id))) layout.push({ id: d.id, index: d.index, name: d.name, primary: d.primary, physical: { ...d.bounds }, rect: { x: Math.round((d.bounds.x - origin.x) * scale), y: Math.round((d.bounds.y - origin.y) * scale), width: Math.round(d.bounds.width * scale), height: Math.round(d.bounds.height * scale) } });
    }
    if (request.purpose === "probe") return { image: { mime: "image/jpeg", base64: "", ...image }, windows: [], masked: 0, signature: this.signature };
    if (request.viewOnly) {
      if (request.purpose === "view") this.views.set(view.viewId, view);
      return { view, image: { mime: "image/jpeg", base64: "", ...image }, windows: [], masked: 0, signature: this.signature };
    }
    if (request.unlessSignature && request.unlessSignature === this.signature) return { unchanged: true, image: { mime: "image/jpeg", base64: "", ...image }, windows: [], masked: 0, signature: this.signature };
    if (request.purpose === "view") this.views.set(view.viewId, view);
    return {
      view: request.purpose === "view" ? view : undefined,
      signature: this.signature,
      ...(layout ? { layout } : {}),
      image: { mime: "image/jpeg", base64: "QUJD", ...image },
      thumb: request.thumbnail ? { mime: "image/jpeg", base64: "dA==", width: 8, height: 4 } : undefined,
      windows: this.windowList, cursor: { x: 5, y: 6 }, masked: 0,
    };
  }

  async targetAt(viewId: string, point: ComputerPoint) { this.calls.push({ method: "targetAt", arg: { viewId, point } }); return this.target; }
  async foreground() { this.calls.push({ method: "foreground" }); return this.fg; }
  async cursor(viewId: string) { this.checkView(viewId); return { point: { x: 5, y: 6 }, inView: true }; }

  async input(op: ComputerInputOp, signal?: AbortSignal) {
    this.calls.push({ method: "input", arg: op });
    await this.lag();
    if ("viewId" in op) this.checkView(op.viewId);
    if (this.failNextInput) { const error = this.failNextInput; this.failNextInput = undefined; throw error; }
    if (this.blockInput) {
      this.held++;
      await new Promise<void>((_, reject) => {
        if (signal?.aborted) return reject(new ComputerError("STOPPED", "stopped"));
        signal?.addEventListener("abort", () => reject(new ComputerError("STOPPED", "stopped")), { once: true });
      });
    }
    this.inputs.push(op);
    return { target: this.target };
  }
  async releaseAll() { this.releaseCount++; this.held = 0; }
  async windows() { this.calls.push({ method: "windows" }); return this.windowList; }
  async focusWindow(id: string) {
    this.calls.push({ method: "focusWindow", arg: id });
    const window = this.windowList.find(w => w.id === id);
    if (!window) throw new ComputerError("NOT_FOUND", "error: no such window");
    return { app: window.app, title: window.title, pid: window.pid, windowId: window.id };
  }
  async uacProbe(): Promise<ComputerUacProbe> { this.calls.push({ method: "uacProbe" }); return this.uacProbeValue; }
  async uacRespond(request: ComputerUacRespondRequest, signal?: AbortSignal): Promise<ComputerUacRespondResult> {
    this.calls.push({ method: "uacRespond", arg: request });
    this.uacResponses.push(request);
    if (this.blockUac) {
      await new Promise<void>(resolve => {
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return { ok: false, reason: "cancelled", message: "cancelled" };
    }
    // A chord or card approval is a person; only the agent's own request is decided by the agent.
    return this.uacResult.ok ? { ...this.uacResult, clicked: request.answer, decidedBy: request.approval === "agent" ? "agent" : "human" } : this.uacResult;
  }
  async uacCheck(): Promise<ComputerUacCheckResult> { return this.uacCheckValue; }
  async openApplication(name: string) { this.calls.push({ method: "openApplication", arg: name }); return this.target; }

  begin(runKey: string, _label: string) {
    this.begun.push(runKey);
    this.stopped = false;
    return { dispose: () => { this.disposed++; }, activity: (label: string) => { this.activities.push(label); } };
  }
  onEmergencyStop(listener: (reason: string) => void) {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }
  async emergencyStop(reason: string) {
    this.stopped = true;
    this.held = 0;
    for (const listener of [...this.listeners]) listener(reason);
  }
  applySettings(settings: ComputerUseConfig, _runKey?: string) { this.settings = settings; }
  async saveScreenshot(_image: unknown, label: string) { this.saved.push(label); return `C:/shots/${this.saved.length}.jpg`; }
  async pickFolder() { return "C:/shots"; }
}
