/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  COMPUTER_LIMITS, ComputerError, DEFAULT_COMPUTER_USE, LAUNCHER_APPS, TERMINAL_APPS,
  type ComputerAuditEntry, type ComputerCapture, type ComputerCaptureRequest, type ComputerDisplayInfo, type ComputerDisplayLayout, type ComputerHost, type ComputerHostStatus,
  type ComputerImage, type ComputerInputOp, type ComputerInputResult, type ComputerPlatform, type ComputerPoint, type ComputerRect, type ComputerTarget,
  type ComputerTestResult, type ComputerUacCheckResult, type ComputerUacProbe, type ComputerUacRespondRequest, type ComputerUacRespondResult, type ComputerUseConfig, type ComputerView, type ComputerWindowInfo, type Disposable,
} from "@opencursor/core/agent/computer/types";
import type { UacService } from "./uac";
import { normalizeComputerUse } from "@opencursor/core/agent/computer/settings";
import { chordPolicy, effectiveLimits, isFullAccess, permissionFor, protectedApps } from "@opencursor/core/agent/computer/policy";
import { resolveSharedDisplays } from "@opencursor/core/agent/computer/displayScope";
import { UNLIMITED_CEILINGS, isUnlimited } from "@opencursor/core/agent/computer/limits";
import type { ComputerRuntimeState } from "../protocol";
import { buildView, imageSizeFor, intersectRects, physicalInView, rectContains, regionToPhysical, toImage, toPhysical } from "./coords";
import type { Frame, GrabHint, ScreenDisplay, ScreenEnv } from "./env";
import { FrameCache } from "./frameCache";
import type { IndicatorLike } from "./indicator";
import { chordInsertsText, isForbiddenChord, isModifier, normalizeKeyList } from "./keys";
import type { KillSwitch } from "./killSwitch";
import { matchAny, maskedWindows } from "./match";
import { INDICATOR_TITLE, type DriverState, type PlatformDriver } from "./platform";
import { buildStatus } from "./status";

const TIMEOUT = { capture: 10_000, input: 5000, windows: 5000, open: 8000, focus: 3000 } as const;
const GLIDE_MS = 110;
const IDLE_MS = 20_000;
const MAX_VIEWS = 16;
const FLASH_MS = 2000;
/** Second and third choices for the emergency stop when the configured shortcut is taken by another app. */
const FALLBACK_SHORTCUTS = ["Ctrl+Alt+Shift+F12", "Ctrl+Alt+Shift+Pause"];
/** Long text is typed in chunks so the focused window can be re-checked between them (an Enter may open another window). */
const TYPE_CHUNK = 160;
const SHORTCUT_PROBE_TTL_MS = 60_000;
/** A longest edge no screen reaches: "native resolution". */
const NATIVE_EDGE = 100_000;
/** Longest edge of a change-detection grab (nothing is encoded). */
const PROBE_EDGE = 256;
/** How long the foreground window / password flag looked up by the policy is reused by the input that follows it. */
const UNLIMITED_IDLE_GUARD_MS = 12 * 60 * 60 * 1000;
const FG_CACHE_MS = 30; // short on purpose: a focus or window change by the user must not hide behind a stale pre-flight check
const IDENTIFY_MS = 1500;

export interface HostEnv {
  platform: ComputerPlatform;
  driver: PlatformDriver;
  screen: ScreenEnv;
  clipboard: { read(): string | Promise<string>; write(text: string): void | Promise<void> };
  audit: ComputerHost["audit"];
  indicator: IndicatorLike;
  killSwitch: KillSwitch;
  selfPids(): number[];
  permissions(): ComputerHostStatus["permissions"];
  pickFolder(): Promise<string | undefined>;
  onState(state: ComputerRuntimeState): void;
  /** Smoke runs: no indicator, no shortcut. */
  smoke?: boolean;
  /** Dead-run guard: a session with no action and nothing in flight for this long is ended. Default 20 s. */
  idleMs?: number;
  /** Whether OpenCursor itself runs elevated (known without starting the input helper). */
  elevated?(): boolean;
  /** SPEC8-uac: the UAC prompt service. Absent on non-Windows platforms and in remote/service sessions. */
  uac?: UacService;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
/** A point is inside the shared rects of a multi-display view (no rects: the whole view is shared). */
const inRegions = (regions: readonly ComputerRect[] | undefined, p: ComputerPoint): boolean => !regions || regions.some(r => rectContains(r, p));
const label = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 120);

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.round(value) < min || Math.round(value) > max) throw new ComputerError("BAD_ARGUMENT", `${name} must be a number between ${min} and ${max}.`);
  return Math.round(value);
}

function abortableSleep(ms: number, signals: (AbortSignal | undefined)[]): Promise<void> {
  const live = signals.filter((s): s is AbortSignal => !!s);
  return new Promise(resolve => {
    if (live.some(s => s.aborted)) { resolve(); return; }
    const done = () => { clearTimeout(timer); live.forEach(s => s.removeEventListener("abort", done)); resolve(); };
    const timer = setTimeout(done, ms);
    live.forEach(s => s.addEventListener("abort", done, { once: true }));
  });
}

export function selectDisplay(displays: readonly ScreenDisplay[], wanted: string | undefined): ScreenDisplay {
  if (displays.length === 0) throw new ComputerError("DRIVER", "No display is available.");
  const key = (wanted ?? "").trim();
  if (!key) return displays.find(d => d.primary) ?? displays[0];
  const byId = displays.find(d => d.id === key);
  if (byId) return byId;
  if (/^\d{1,3}$/.test(key) && Number(key) >= 1 && Number(key) <= displays.length) return displays[Number(key) - 1];
  throw new ComputerError("NOT_FOUND", `Unknown display "${key}". Use list_displays for the ids.`);
}

export function toDisplayInfo(display: ScreenDisplay, index: number): ComputerDisplayInfo {
  return { id: display.id, index: index + 1, name: display.name, primary: display.primary, bounds: { ...display.input }, scaleFactor: display.scaleFactor };
}

interface Session { token: symbol; runKey: string; label: string; timer?: ReturnType<typeof setTimeout> }

export function createComputerHost(env: HostEnv): ComputerHost & { dispose(): Promise<void>; runtimeState(): ComputerRuntimeState; screenshotCount(): number } {
  return new Host(env);
}

class Host implements ComputerHost {
  readonly platform: ComputerPlatform;
  readonly audit: ComputerHost["audit"];
  readonly clipboard: ComputerHost["clipboard"];
  private settings: ComputerUseConfig = { ...DEFAULT_COMPUTER_USE };
  private stoppedFlag = false;
  private readonly stateListeners = new Set<() => void>();
  private stopCtl = new AbortController();
  private session?: Session;
  private readonly listeners = new Set<(reason: string) => void>();
  private readonly views = new Map<string, ComputerView>();
  private epoch = 1;
  private viewCounter = 0;
  private shots = 0;
  private saved = 0;
  private driverState?: DriverState;
  private readonly screenSub: Disposable;
  private disposed = false;
  /** Operations (capture, input, focus...) currently running; the watchdog never ends a session while one is in flight. */
  private busy = 0;
  private probe?: { accelerator: string; ok: boolean; at: number };
  private readonly frameCache = new FrameCache();
  /** Consecutive failures of the driver's own capture; after two the Electron capturer is used for the rest of the session. */
  private nativeFailures = 0;
  private get driver(): PlatformDriver { return this.env.driver; }
  /** Counts finished inputs: a cached screen grab or focus lookup older than the last input is stale. */
  private inputSeq = 0;
  private fgCache?: { at: number; seq: number; window?: ComputerWindowInfo; password: boolean };
  /** The window under the point the policy just looked at; the click that follows reuses it for its pre-check. */
  private atCache?: { at: number; seq: number; x: number; y: number; window?: ComputerWindowInfo };
  private appliedKey?: string;
  private appliedSession?: Session;
  private readonly displayListeners = new Set<() => void>();
  private identifyTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly env: HostEnv) {
    this.platform = env.platform;
    this.audit = env.audit;
    this.clipboard = {
      read: async () => {
        this.assertClipboard("read_clipboard");
        return String(await env.clipboard.read()).slice(0, effectiveLimits(this.settings).clipboardChars);
      },
      write: async (text: string) => {
        this.assertClipboard("write_clipboard");
        const cap = effectiveLimits(this.settings).clipboardChars;
        if (typeof text !== "string" || text.length > cap || text.includes("\0")) throw new ComputerError("BAD_ARGUMENT", `Clipboard text must be a string of at most ${cap} characters.`);
        await env.clipboard.write(text);
      },
    };
    this.screenSub = env.screen.onChange(() => {
      this.epoch++; this.views.clear(); this.frameCache.clear(); this.fgCache = undefined; this.atCache = undefined;
      for (const listener of [...this.displayListeners]) { try { listener(); } catch { /* listener errors must not break the host */ } }
    });
  }

  get stopped(): boolean { return this.stoppedFlag; }

  /** Defence in depth: the core already refuses a denied permission; Full access allows everything. */
  private assertClipboard(action: "read_clipboard" | "write_clipboard"): void {
    if (permissionFor(this.settings, action) === "deny") throw new ComputerError("BLOCKED", "Clipboard access is turned off in Settings > Computer use.");
  }

  private get full(): boolean { return isFullAccess(this.settings); }

  /** Typing / key presses into a password-like field are refused unless the guard is off or Full access is active. */
  private get guardPasswords(): boolean { return !this.full && this.settings.blockPasswordFields; }

  // ------------------------------------------------------------------ settings, state

  applySettings(settings: ComputerUseConfig, runKey?: string): void {
    // Another chat owns the host: a refused run must not replace the settings its owner is judged with.
    if (runKey !== undefined && this.session && this.session.runKey !== runKey) return;
    const wasOn = this.settings.uacPrompts !== "off";
    this.settings = normalizeComputerUse(settings);
    // Turning UAC prompt handling off kills the helper immediately: the master switch for this feature cannot be bypassed by a lingering process.
    if (wasOn && this.settings.uacPrompts === "off") void this.env.uac?.dispose().catch(() => undefined);
    // Called before every agent action: with unchanged settings and the same session there is nothing to redo (no indicator, shortcut or IPC churn).
    const key = JSON.stringify(this.settings);
    if (key === this.appliedKey && this.appliedSession === this.session) return;
    this.appliedKey = key;
    this.appliedSession = this.session;
    // After an emergency stop the "Stopped" flash must stay; nothing is re-shown or re-armed for a stopped run.
    if (this.session && !this.stoppedFlag) {
      if (!this.settings.showIndicator && !this.full) this.env.indicator.hide();
      else this.env.indicator.show(this.session.label, this.displayDip(), this.full);
      // The chosen shortcut may have just become unavailable: a fallback keeps the stop reachable; with none, the run is stopped.
      if (!this.env.smoke && !this.armEmergencyStop()) void this.emergencyStop("shortcut unavailable");
    }
    this.pushState();
  }

  runtimeState(): ComputerRuntimeState {
    return {
      controlling: !!this.session, ...(this.session ? { label: this.session.label } : {}), stopped: this.stoppedFlag, ...(this.full ? { fullAccess: true } : {}),
      ...(this.env.killSwitch.registered ? { shortcut: this.env.killSwitch.accelerator } : {}),
    };
  }

  screenshotCount(): number { return this.shots; }

  private pushState(): void {
    if (this.disposed) return;
    try { this.env.onState(this.runtimeState()); } catch { /* the window may be gone */ }
    for (const listener of [...this.stateListeners]) { try { listener(); } catch { /* a listener must not break the run */ } }
  }

  private displayDip(): ComputerRect | undefined {
    try { return this.sharedDisplays(this.env.screen.displays())[0]?.dip; } catch { return undefined; }
  }

  // ------------------------------------------------------------------ guards

  private async ready(): Promise<DriverState> {
    if (!this.driverState?.ready) this.driverState = await this.env.driver.start();
    const state = this.driverState;
    // SPEC8b §4: being elevated no longer refuses computer use at the host. Input still only ever reaches non-elevated windows (refuseElevated,
    // below) or the verified UAC consent dialog (uac_respond / UacService); the pure policy keeps the default-off elevated refusal per action.
    if (!state.ready) {
      const permission = this.platform === "darwin" && /permission|accessib/i.test(state.detail ?? "");
      throw new ComputerError(permission ? "PERMISSION" : this.platform === "win32" ? "DRIVER" : "UNSUPPORTED", state.detail || "The input driver is not ready.");
    }
    return state;
  }

  private checkStopped(): void {
    if (this.stoppedFlag) throw new ComputerError("STOPPED", "The user stopped computer control. Stop and tell the user what you did so far.");
  }

  /** Runs `fn` with a timeout and cancellation (caller signal + emergency stop); an abort interrupts the driver and releases input. */
  private guarded<T>(name: string, ms: number, signal: AbortSignal | undefined, fn: () => Promise<T>, internal = false): Promise<T> {
    if (!internal) { try { this.checkStopped(); } catch (error) { return Promise.reject(error); } }
    const signals = [internal ? undefined : this.stopCtl.signal, signal].filter((s): s is AbortSignal => !!s);
    if (signals.some(s => s.aborted)) return Promise.reject(new ComputerError("STOPPED", "Stopped."));
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      this.busy++;
      if (this.session) this.touch(this.session);
      const finish = (action: () => void) => {
        if (finished) return;
        finished = true;
        this.busy = Math.max(0, this.busy - 1);
        if (this.session) this.touch(this.session);
        clearTimeout(timer);
        signals.forEach(s => s.removeEventListener("abort", onAbort));
        action();
      };
      const onAbort = () => {
        this.env.driver.abort();
        void this.env.driver.releaseAll().catch(() => undefined);
        finish(() => reject(new ComputerError("STOPPED", "Stopped.")));
      };
      const timer = setTimeout(() => {
        this.env.driver.abort();
        finish(() => reject(new ComputerError("TIMEOUT", `${name} did not finish within ${Math.round(ms / 1000)}s.`)));
      }, ms);
      timer.unref?.();
      signals.forEach(s => s.addEventListener("abort", onAbort, { once: true }));
      fn().then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
    });
  }

  private toTarget(w: ComputerWindowInfo): ComputerTarget {
    return { app: w.app, ...(w.path !== undefined ? { path: w.path } : {}), title: w.title, pid: w.pid, windowId: w.id, elevated: w.elevated, isSelf: this.isSelf(w) };
  }

  private isSelf(w: ComputerWindowInfo): boolean { return this.env.selfPids().includes(w.pid); }

  /** OpenCursor's own "controlling your computer" pill: never offered to the model. */
  private isIndicator(w: ComputerWindowInfo): boolean { return w.title === INDICATOR_TITLE && this.isSelf(w); }

  private view(viewId: string | undefined): ComputerView {
    const view = viewId ? this.views.get(viewId) : undefined;
    if (!view || view.epoch !== this.epoch) throw new ComputerError("BAD_VIEW", "That screenshot is unknown or out of date (the screen layout changed). Take a new screenshot and use its coordinates.");
    return view;
  }

  /**
   * An elevated target window is always refused here, whether or not OpenCursor itself is elevated: a non-elevated OpenCursor would have its
   * input silently dropped by Windows (UIPI), and an elevated OpenCursor must not become an administrator-level remote operator (SPEC8-uac
   * section 5.3) — the one exception, the verified UAC consent dialog, is never reached through this path (it goes through uac_respond /
   * UacService, on the secure desktop, not through ordinary input).
   */
  private async refuseElevated(w: ComputerWindowInfo | undefined): Promise<void> {
    if (!w?.elevated) return;
    const why = this.driverState?.elevated ? "while OpenCursor is running as administrator only non-elevated windows can be controlled" : "Windows would silently drop the input";
    throw new ComputerError("ELEVATED", `"${w.title || w.app}" runs with administrator rights, so ${why}. Ask the user to act on it themselves.`);
  }

  /** Before every driver call of a multi-step action: a stop that landed between two calls must win. */
  private step(signal?: AbortSignal): void {
    if (this.stoppedFlag || this.stopCtl.signal.aborted || signal?.aborted) throw new ComputerError("STOPPED", "Stopped.");
  }

  private secureError(): ComputerError {
    return new ComputerError("SECURE_DESKTOP", "A secure desktop (UAC prompt or lock screen) is active. Input cannot be sent; ask the user to handle it.");
  }

  private async preflightPoint(phys: ComputerPoint, signal?: AbortSignal, secure?: Promise<boolean>): Promise<void> {
    this.step(signal);
    const cached = this.atCache;
    const reuse = cached && cached.seq === this.inputSeq && cached.x === phys.x && cached.y === phys.y && Date.now() - cached.at < FG_CACHE_MS;
    const [w, isSecure] = await Promise.all([reuse ? Promise.resolve(cached.window) : this.env.driver.windowAt(phys).catch(() => undefined), secure ?? Promise.resolve(false)]);
    if (isSecure) throw this.secureError();
    await this.refuseElevated(w);
    this.step(signal);
  }

  /**
   * The window that receives keyboard input (and, when asked, whether its focused field is a password field), looked up together with the
   * secure-desktop check. The lookup the policy just made (host.foreground) is reused for a moment, so a type / key action does not repeat it.
   */
  private async keyboardState(signal: AbortSignal | undefined, secure: Promise<boolean> | undefined, opts: { password: boolean; fresh?: boolean }): Promise<{ window?: ComputerWindowInfo; password: boolean }> {
    this.step(signal);
    const cached = this.fgCache;
    let window: ComputerWindowInfo | undefined;
    let password = false;
    let isSecure = false;
    if (!opts.fresh && cached && cached.seq === this.inputSeq && Date.now() - cached.at < FG_CACHE_MS) {
      window = cached.window; password = cached.password;
      isSecure = await (secure ?? Promise.resolve(false));
    } else {
      [window, password, isSecure] = await Promise.all([
        this.env.driver.foreground().catch(() => undefined),
        opts.password ? this.env.driver.focusedPassword() : Promise.resolve(false),
        secure ?? Promise.resolve(false),
      ]);
    }
    if (isSecure) throw this.secureError();
    await this.refuseElevated(window);
    this.step(signal);
    return { window, password };
  }

  // ------------------------------------------------------------------ status

  async displays(): Promise<ComputerDisplayInfo[]> {
    return this.env.screen.displays().map(toDisplayInfo);
  }

  /**
   * Starts the resident input helper so the first action of a run is not a cold start. The screen capturer is only primed once Computer use
   * is enabled in the settings (the tiny grab is never kept or sent), so nothing is captured ahead of consent.
   */
  async prewarm(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ready();
      await Promise.all([
        this.env.driver.windows().catch(() => undefined),
        (async () => {
          if (!this.settings.enabled) return;
          const primary = this.sharedDisplays(this.env.screen.displays())[0];
          if (primary) await this.env.screen.grab(primary, { size: { width: 64, height: 36 } }).catch(() => undefined);
        })(),
      ]);
    } catch { /* prewarming is best effort */ }
  }

  invalidateFrames(): void { this.inputSeq++; this.frameCache.clear(); }

  onStateChanged(listener: () => void): Disposable {
    this.stateListeners.add(listener);
    return { dispose: () => { this.stateListeners.delete(listener); } };
  }

  onDisplaysChanged(listener: () => void): Disposable {
    this.displayListeners.add(listener);
    return { dispose: () => { this.displayListeners.delete(listener); } };
  }

  /** Labels a display with its number on the existing always-on-top indicator (no new window). Refused while a run is controlling. */
  async identifyDisplay(id: string): Promise<void> {
    if (this.session) throw new ComputerError("BUSY", "A run is controlling the computer right now.");
    const all = this.env.screen.displays();
    const display = all.find(d => d.id === id);
    if (!display) throw new ComputerError("NOT_FOUND", "That display is not connected.");
    const text = `Display ${all.indexOf(display) + 1}`;
    this.env.indicator.show(text, display.dip);
    // The pill's page loads asynchronously: replace its text with the number once it is there.
    setTimeout(() => { if (!this.session) this.env.indicator.flash(text, IDENTIFY_MS); }, 150).unref?.();
    if (this.identifyTimer) clearTimeout(this.identifyTimer);
    this.identifyTimer = setTimeout(() => { if (!this.session) this.env.indicator.hide(); }, IDENTIFY_MS + 300);
    this.identifyTimer.unref?.();
  }

  /** Whether the OS accepts the emergency shortcut; probing grabs the key combination briefly, so the answer is cached. */
  private shortcutAvailable(accelerator: string, passive: boolean): boolean {
    if (this.session) return this.env.killSwitch.registered;
    if (this.env.smoke) return true;
    const cached = this.probe;
    if (cached && cached.accelerator === accelerator && (passive || Date.now() - cached.at < SHORTCUT_PROBE_TTL_MS)) return cached.ok;
    if (passive) return true;
    const ok = this.env.killSwitch.probe(accelerator);
    this.probe = { accelerator, ok, at: Date.now() };
    return ok;
  }

  async status(opts: { passive?: boolean } = {}): Promise<ComputerHostStatus> {
    const status = await this.hostStatus(opts);
    // Saving screenshots fails quietly during a run, so a folder that has gone away is reported here.
    if (this.settings.saveScreenshots && this.settings.screenshotFolder) {
      const stat = await fs.stat(this.settings.screenshotFolder).catch(() => undefined);
      if (!stat?.isDirectory()) status.hints = [...status.hints, "The screenshot folder no longer exists, so screenshots are not being saved. Choose another folder."];
    }
    return status;
  }

  private async hostStatus(opts: { passive?: boolean }): Promise<ComputerHostStatus> {
    const passive = opts.passive === true;
    if (passive && !this.driverState) {
      // Looking at the settings page must not spawn the resident input helper: report the driver as ready to start on first use.
      const preview: DriverState = { ready: true, elevated: this.env.elevated?.() === true, sessionType: this.platform === "win32" ? "win32" : this.platform === "darwin" ? "quartz" : "x11", detail: "Starts on first use" };
      return buildStatus({
        platform: this.platform, driverName: this.env.driver.name, driver: preview, displays: this.env.screen.displays().length, permissions: this.env.permissions(),
        shortcutRegistered: this.shortcutAvailable(this.settings.emergencyShortcut, true), shortcut: this.settings.emergencyShortcut, running: !!this.session,
      });
    }
    if (!passive || !this.driverState) this.driverState = await this.env.driver.start();
    const displays = this.env.screen.displays().length;
    const accelerator = this.settings.emergencyShortcut;
    return buildStatus({
      platform: this.platform, driverName: this.env.driver.name, driver: this.driverState!, displays, permissions: this.env.permissions(),
      shortcutRegistered: this.shortcutAvailable(accelerator, passive), shortcut: accelerator, running: !!this.session,
      uac: this.env.uac ? { mode: this.settings.uacPrompts, active: this.driverState?.elevated === true && this.settings.uacPrompts !== "off", helper: this.env.uac.helperState() } : undefined,
    });
  }

  async test(): Promise<ComputerTestResult> {
    const status = await this.status();
    const hints = [...status.hints];
    let capture: ComputerTestResult["capture"];
    let preview: string | undefined;
    const t0 = Date.now();
    try {
      const shot = await this.guarded("capture", TIMEOUT.capture, undefined, () => this.doCapture({ maxEdge: 960, quality: 60, purpose: "zoom", mask: protectedApps(this.settings), thumbnail: false }, true), true);
      capture = { ok: true, ms: Date.now() - t0, width: shot.image.width, height: shot.image.height };
      preview = `data:${shot.image.mime};base64,${shot.image.base64}`;
    } catch (error) {
      capture = { ok: false, ms: Date.now() - t0, width: 0, height: 0, error: error instanceof Error ? error.message : String(error) };
      hints.push("Screen capture failed. See the status above.");
    }
    const t1 = Date.now();
    let input: ComputerTestResult["input"];
    try {
      await this.guarded("input check", TIMEOUT.input, undefined, async () => {
        if (!status.driver.ready) throw new ComputerError("DRIVER", status.driver.detail || "The input driver is not ready.");
        await this.env.driver.cursor();
        await this.env.driver.windows();
      }, true);
      input = { ok: true, ms: Date.now() - t1 };
    } catch (error) {
      input = { ok: false, ms: Date.now() - t1, error: error instanceof Error ? error.message : String(error) };
    }
    return { ok: status.available && capture.ok && input.ok, status, capture, ...(preview ? { preview } : {}), input, hints };
  }

  // ------------------------------------------------------------------ capture

  capture(request: ComputerCaptureRequest, signal?: AbortSignal): Promise<ComputerCapture> {
    return this.guarded("Screenshot", TIMEOUT.capture, signal, async () => (await this.uacCapture(request)) ?? this.doCapture(request));
  }

  /**
   * While a UAC consent prompt is up on the secure desktop (UAC prompt handling on, OpenCursor elevated), the screenshot is the prompt itself,
   * taken by the UAC helper: the ordinary capturer cannot see that desktop. Undefined in every other case, which falls back to the normal capture.
   * There is no coordinate view: clicks and typing cannot reach the prompt, only uac_respond can.
   */
  private async uacCapture(request: ComputerCaptureRequest): Promise<ComputerCapture | undefined> {
    const uac = this.env.uac;
    if (!uac || request.purpose === "probe" || this.settings.uacPrompts === "off") return undefined;
    try {
      await this.ready();
      if (!this.driverState?.elevated || !(await this.env.driver.secureDesktop())) return undefined;
      const probe = await uac.probe();
      if (probe.kind !== "consent") return undefined;
      const edge = request.maxEdge === 0 ? NATIVE_EDGE : clamp(Math.round(request.maxEdge) || DEFAULT_COMPUTER_USE.maxEdge, 64, COMPUTER_LIMITS.maxEdge[1]);
      const shot = await uac.capture(edge, clamp(Math.round(request.quality) || DEFAULT_COMPUTER_USE.quality, COMPUTER_LIMITS.quality[0], COMPUTER_LIMITS.quality[1]));
      if (!shot) return undefined;
      return { image: { mime: "image/jpeg", base64: shot.base64, width: shot.width, height: shot.height }, windows: [], masked: 0, uac: probe.info };
    } catch { return undefined; }
  }

  /** Displays the agent may see right now (scope from the request, else the settings). */
  private sharedDisplays(all: readonly ScreenDisplay[], request?: ComputerCaptureRequest): ScreenDisplay[] {
    const scope = request?.scope ? { displayScope: request.scope.scope, displays: request.scope.displays } : { displayScope: this.settings.displayScope, displays: this.settings.displays };
    return resolveSharedDisplays(all, scope).shared;
  }

  /** A full-resolution grab is reused for a moment by zoom / region captures (nothing was sent to the machine since). */
  private async grabFrames(used: ScreenDisplay[], hints: Array<GrabHint | undefined>): Promise<Frame[]> {
    const screenEnv = this.env.screen;
    const frames: Array<Frame | undefined> = used.map((d, i) => hints[i] ? undefined : this.frameCache.get(d.id, this.inputSeq, this.epoch));
    const missing = used.map((d, i) => ({ d, i })).filter(({ i }) => !frames[i]);
    if (missing.length > 0) {
      const grabbed = missing.length > 1 && screenEnv.grabMany
        ? await screenEnv.grabMany(missing.map(m => m.d), missing.map(m => hints[m.i]))
        : await Promise.all(missing.map(m => screenEnv.grab(m.d, hints[m.i])));
      missing.forEach((m, k) => {
        frames[m.i] = grabbed[k];
        if (!hints[m.i]) this.frameCache.set(m.d.id, grabbed[k], this.inputSeq, this.epoch);
      });
    }
    return frames as Frame[];
  }

  private async doCapture(request: ComputerCaptureRequest, internal = false): Promise<ComputerCapture> {
    if (!internal) await this.ready();
    if (request.window && request.region) throw new ComputerError("BAD_ARGUMENT", "Use either window or region, not both.");
    const probe = request.purpose === "probe";
    const zoom = request.purpose === "zoom";
    if (probe) this.frameCache.clear();
    const viewOnly = request.viewOnly === true && !probe && !zoom;
    // maxEdge 0 = native resolution; an image that is too large for the model is still re-encoded smaller below.
    const native = request.maxEdge === 0;
    const baseEdge = native ? NATIVE_EDGE : clamp(Math.round(request.maxEdge) || DEFAULT_COMPUTER_USE.maxEdge, 64, COMPUTER_LIMITS.maxEdge[1]);
    const baseQuality = clamp(Math.round(request.quality) || DEFAULT_COMPUTER_USE.quality, COMPUTER_LIMITS.quality[0], COMPUTER_LIMITS.quality[1]);
    const quality = zoom ? Math.min(COMPUTER_LIMITS.quality[1], baseQuality + 15) : baseQuality;
    const all = this.env.screen.displays();
    const shared = this.sharedDisplays(all, request);

    // Which displays and which physical area are captured. `regions` (several displays) keeps everything else solid black.
    let used: ScreenDisplay[];
    let area: ComputerRect;
    let regions: ComputerRect[] | undefined;
    let multi = false;
    if (request.region) {
      const base = this.view(request.viewId);
      used = all.filter(d => base.displayIds ? base.displayIds.includes(d.id) : d.id === base.displayId);
      if (used.length === 0) throw new ComputerError("BAD_VIEW", "That display is no longer available. Take a new screenshot.");
      area = regionToPhysical(base, request.region);
      regions = base.regions;
      multi = !!base.displayIds && base.displayIds.length > 1;
    } else if (request.display) {
      const chosen = selectDisplay(all, request.display);
      if (!internal && !this.full && !shared.some(d => d.id === chosen.id)) throw new ComputerError("NOT_FOUND", `Display ${all.indexOf(chosen) + 1} is not shared with the agent (see Settings > Computer use).`);
      used = [chosen];
      area = chosen.input;
    } else {
      if (shared.length === 0) throw new ComputerError("DRIVER", "No display is available.");
      used = shared;
      if (shared.length === 1) area = shared[0].input;
      else {
        multi = true;
        const x0 = Math.min(...shared.map(d => d.input.x)), y0 = Math.min(...shared.map(d => d.input.y));
        const x1 = Math.max(...shared.map(d => d.input.x + d.input.width)), y1 = Math.max(...shared.map(d => d.input.y + d.input.height));
        area = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        regions = shared.map(d => ({ ...d.input }));
      }
    }

    const needsWindows = !probe && !viewOnly;
    const windowsPromise: Promise<ComputerWindowInfo[]> = needsWindows
      ? this.env.driver.windows().catch((error: unknown) => {
        if (request.mask.length > 0 || request.window) throw error;
        return [] as ComputerWindowInfo[];
      })
      : Promise.resolve([]);

    // The window (if any) is resolved before grabbing so the grab can be sized for it.
    let windows: ComputerWindowInfo[] = [];
    if (request.window) {
      windows = await windowsPromise;
      const win = windows.find(w => w.id.toLowerCase() === request.window!.toLowerCase());
      if (!win) throw new ComputerError("NOT_FOUND", `Window "${request.window}" was not found. Use list_windows for current ids.`);
      const clipped = intersectRects(win.bounds, area);
      if (!clipped) throw new ComputerError("NOT_FOUND", "That window is not on the selected display.");
      area = clipped;
      used = used.filter(d => intersectRects(d.input, area));
      multi = used.length > 1;
      if (!multi) regions = undefined;
    }

    // Image size the model will get; for views the screen is grabbed at about that size (scale early) instead of at full resolution.
    const budget = (): number => native ? NATIVE_EDGE : multi ? Math.min(COMPUTER_LIMITS.maxEdge[1], baseEdge * Math.min(used.length, 2)) : baseEdge;
    let edge = budget();
    const targetSize = probe ? imageSizeFor(area, PROBE_EDGE) : imageSizeFor(area, edge);
    const needDetail = zoom || !!request.region;

    if (viewOnly) {
      const view = this.makeView(zoom, used, area, multi, regions, edge);
      return { view, image: { mime: "image/jpeg", base64: "", width: view.image.width, height: view.image.height }, windows: [], masked: 0 };
    }

    // Fast path: the driver captures, scales and encodes in one go. Any problem falls back to the Electron capturer (and is remembered, so a
    // broken fast path costs one failed attempt, not one per screenshot).
    if (this.driver.capture && this.nativeFailures < 2 && process.env.OPENCURSOR_CAPTURE !== "electron") {
      try {
        if (!request.window) windows = await windowsPromise;
        const nativeShot = await this.nativeCapture(request, { all, used, area, regions, multi, zoom, probe, edge, quality, windows });
        if (nativeShot) { this.nativeFailures = 0; return nativeShot; }
      } catch (error) {
        if (error instanceof ComputerError && (error.code === "STOPPED" || error.code === "BAD_VIEW" || error.code === "NOT_FOUND" || error.code === "BLOCKED")) throw error;
        this.nativeFailures++;
      }
    }

    const hints = used.map((d): GrabHint | undefined => {
      if (needDetail) return undefined;
      const scale = Math.min(1, targetSize.width / Math.max(1, area.width), targetSize.height / Math.max(1, area.height));
      return scale >= 1 ? undefined : { size: { width: Math.max(1, Math.round(d.capture.width * scale)), height: Math.max(1, Math.round(d.capture.height * scale)) } };
    });
    const [frames, listedWindows] = await Promise.all([this.grabFrames(used, hints), request.window ? Promise.resolve(windows) : windowsPromise]);
    windows = listedWindows;

    // Crop / compose the captured area.
    const ratio = (d: ScreenDisplay, f: Frame) => ({ x: f.width / d.input.width, y: f.height / d.input.height });
    let image: Frame;
    let maskScaleX: number, maskScaleY: number, originX = area.x, originY = area.y;
    if (!multi) {
      const display = used[0], frame = frames[0];
      const r = ratio(display, frame);
      const cropRect: ComputerRect = {
        x: clamp(Math.round((area.x - display.input.x) * r.x), 0, frame.width - 1),
        y: clamp(Math.round((area.y - display.input.y) * r.y), 0, frame.height - 1),
        width: 1, height: 1,
      };
      cropRect.width = clamp(Math.round(area.width * r.x), 1, frame.width - cropRect.x);
      cropRect.height = clamp(Math.round(area.height * r.y), 1, frame.height - cropRect.y);
      const full = cropRect.x === 0 && cropRect.y === 0 && cropRect.width === frame.width && cropRect.height === frame.height;
      image = full ? frame : frame.crop(cropRect);
      maskScaleX = r.x; maskScaleY = r.y;
    } else {
      if (!this.env.screen.compose) throw new ComputerError("DRIVER", "Capturing several displays is not supported by this screen environment.");
      const parts = used.flatMap((d, i) => {
        const hit = intersectRects(d.input, area);
        if (!hit) return [];
        const r = ratio(d, frames[i]);
        return [{
          frame: frames[i],
          src: { x: (hit.x - d.input.x) * r.x, y: (hit.y - d.input.y) * r.y, width: hit.width * r.x, height: hit.height * r.y },
          dest: { x: (hit.x - area.x) * targetSize.width / area.width, y: (hit.y - area.y) * targetSize.height / area.height, width: Math.max(1, hit.width * targetSize.width / area.width), height: Math.max(1, hit.height * targetSize.height / area.height) },
        }];
      });
      image = this.env.screen.compose(parts, targetSize);
      maskScaleX = targetSize.width / area.width; maskScaleY = targetSize.height / area.height;
    }

    const masked = maskedWindows(windows, request.mask);
    const maskRects: ComputerRect[] = [];
    for (const w of masked) {
      const hit = intersectRects(w.bounds, area);
      if (hit) maskRects.push({ x: (hit.x - originX) * maskScaleX, y: (hit.y - originY) * maskScaleY, width: hit.width * maskScaleX, height: hit.height * maskScaleY });
    }
    if (maskRects.length) image = image.fill(maskRects);
    if (this.platform === "darwin" && !probe && image.isBlank()) throw new ComputerError("PERMISSION", "The screen capture is blank. Allow OpenCursor in System Settings > Privacy & Security > Screen Recording and restart it.");

    const signature = image.signature?.();
    if (probe) return { image: { mime: "image/jpeg", base64: "", width: 0, height: 0 }, windows: [], masked: 0, ...(signature ? { signature } : {}) };
    if (request.unlessSignature && signature && request.unlessSignature === signature) {
      return { unchanged: true, image: { mime: "image/jpeg", base64: "", width: 0, height: 0 }, windows: [], masked: masked.length, signature };
    }

    let q = quality;
    let encoded: ComputerImage | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      encoded = image.encode(imageSizeFor(area, edge), q, { fast: !zoom });
      if (encoded.base64.length <= COMPUTER_LIMITS.imageBase64Bytes) break;
      q = Math.max(30, q - 15);
      edge = Math.max(64, Math.round(Math.min(edge, Math.max(area.width, area.height)) * 0.8));
    }
    if (!encoded || encoded.base64.length > COMPUTER_LIMITS.imageBase64Bytes) throw new ComputerError("DRIVER", "The screenshot is too large to send. Lower the screenshot size in Settings > Computer use.");

    const thumb = request.thumbnail ? image.encode(imageSizeFor(area, COMPUTER_LIMITS.thumbEdge), COMPUTER_LIMITS.thumbQuality, { fast: true }) : undefined;
    return this.finishCapture(request, { all, used, area, regions, multi, zoom, edge, windows, masked: masked.length }, encoded, thumb, signature);
  }

  /** Everything after the pixels exist (any capture engine): the coordinate view, the cursor, the window list and the display map. */
  private async finishCapture(
    request: ComputerCaptureRequest,
    c: { all: readonly ScreenDisplay[]; used: ScreenDisplay[]; area: ComputerRect; regions: ComputerRect[] | undefined; multi: boolean; zoom: boolean; edge: number; windows: ComputerWindowInfo[]; masked: number },
    encoded: ComputerImage, thumb: ComputerImage | undefined, signature: string | undefined,
  ): Promise<ComputerCapture> {
    const view = this.makeView(c.zoom, c.used, c.area, c.multi, c.regions, c.edge);
    let cursor: ComputerPoint | undefined;
    try {
      const phys = await this.env.driver.cursor();
      if (physicalInView(view, phys) && inRegions(view.regions, phys)) cursor = toImage(view, phys);
    } catch { /* cursor is optional */ }

    // Windows that are entirely on a display the agent does not see are not offered (like protected apps).
    const visibleRects = c.multi ? (c.regions ?? []) : c.used.map(d => d.input);
    const listed = c.windows
      .filter(w => !w.minimized && !this.isIndicator(w) && !(request.mask.length > 0 && matchAny(request.mask, w)) && visibleRects.some(r => intersectRects(w.bounds, r)))
      .map(w => ({ ...w, isSelf: this.isSelf(w) }));
    const layout = c.multi ? this.layoutOf(c.all, c.used, c.area, view) : undefined;
    return { ...(c.zoom ? {} : { view }), image: encoded, ...(thumb ? { thumb } : {}), windows: listed, ...(cursor ? { cursor } : {}), masked: c.masked, ...(signature ? { signature } : {}), ...(layout ? { layout } : {}) };
  }

  /**
   * The driver's own screen grab (Windows helper: GDI copy, scale and JPEG encode in one process, about a tenth of the time of the Electron capturer).
   * Returns undefined when it should not be used for this capture (blank result, unsupported); throws only for a stop.
   */
  private async nativeCapture(
    request: ComputerCaptureRequest,
    c: { all: readonly ScreenDisplay[]; used: ScreenDisplay[]; area: ComputerRect; regions: ComputerRect[] | undefined; multi: boolean; zoom: boolean; probe: boolean; edge: number; quality: number; windows: ComputerWindowInfo[] },
  ): Promise<ComputerCapture | undefined> {
    const driver = this.env.driver;
    const masked = maskedWindows(c.windows, request.mask);
    const masks = masked.flatMap(w => { const hit = intersectRects(w.bounds, c.area); return hit ? [hit] : []; });
    const keep = c.regions ? c.regions.flatMap(r => { const hit = intersectRects(r, c.area); return hit ? [hit] : []; }) : [];
    let edge = c.edge;
    let quality = c.quality;
    for (let attempt = 0; attempt < 4; attempt++) {
      const out = c.probe ? imageSizeFor(c.area, PROBE_EDGE) : imageSizeFor(c.area, edge);
      const result = await driver.capture!({
        area: c.area, keep, masks, out, quality,
        ...(request.thumbnail && !c.probe ? { thumb: { ...imageSizeFor(c.area, COMPUTER_LIMITS.thumbEdge), quality: COMPUTER_LIMITS.thumbQuality } } : {}),
        ...(c.probe ? { signatureOnly: true } : {}),
        ...(request.unlessSignature && !c.probe ? { unlessSignature: request.unlessSignature } : {}),
      });
      // An all-black grab is what protected content or a locked screen looks like: let the other engine have a look.
      if (result.blank && masks.length === 0) return undefined;
      const none = { mime: "image/jpeg" as const, base64: "", width: 0, height: 0 };
      if (c.probe) return { image: none, windows: [], masked: 0, signature: result.signature };
      if (result.unchanged) return { unchanged: true, image: none, windows: [], masked: masked.length, signature: result.signature };
      if (!result.image) return undefined;
      const encoded: ComputerImage = { mime: "image/jpeg", ...result.image };
      if (encoded.base64.length > COMPUTER_LIMITS.imageBase64Bytes) {
        quality = Math.max(30, quality - 15);
        edge = Math.max(64, Math.round(Math.min(edge, Math.max(c.area.width, c.area.height)) * 0.8));
        continue;
      }
      const thumb: ComputerImage | undefined = result.thumb ? { mime: "image/jpeg", ...result.thumb } : undefined;
      return this.finishCapture(request, { ...c, edge, masked: masked.length }, encoded, thumb, result.signature);
    }
    throw new ComputerError("DRIVER", "The screenshot is too large to send. Lower the screenshot size in Settings > Computer use.");
  }

  /** Builds (and for non-zoom captures registers) the coordinate view of a capture. */
  private makeView(zoom: boolean, used: ScreenDisplay[], area: ComputerRect, multi: boolean, regions: ComputerRect[] | undefined, edge: number): ComputerView {
    const ids = used.map(d => d.id);
    const view = buildView({ viewId: zoom ? "zoom" : `v${++this.viewCounter}`, displayId: multi ? ids.join("+") : used[0].id, origin: { x: area.x, y: area.y }, physical: { width: area.width, height: area.height }, maxEdge: edge, epoch: this.epoch });
    if (regions) {
      const clipped = regions.map(r => intersectRects(r, area)).filter((r): r is ComputerRect => !!r);
      if (clipped.length > 0) view.regions = clipped;
    }
    if (multi) view.displayIds = ids;
    if (!zoom) {
      this.views.set(view.viewId, view);
      while (this.views.size > MAX_VIEWS) this.views.delete(this.views.keys().next().value as string);
      this.shots++;
    }
    return view;
  }

  private layoutOf(all: readonly ScreenDisplay[], used: readonly ScreenDisplay[], area: ComputerRect, view: ComputerView): ComputerDisplayLayout[] {
    const sx = view.image.width / area.width, sy = view.image.height / area.height;
    return used.flatMap(d => {
      const hit = intersectRects(d.input, area);
      if (!hit) return [];
      return [{
        id: d.id, index: all.indexOf(d) + 1, name: d.name, primary: d.primary, physical: { ...d.input },
        rect: { x: Math.round((hit.x - area.x) * sx), y: Math.round((hit.y - area.y) * sy), width: Math.max(1, Math.round(hit.width * sx)), height: Math.max(1, Math.round(hit.height * sy)) },
      }];
    });
  }

  async targetAt(viewId: string, point: ComputerPoint): Promise<ComputerTarget | undefined> {
    const phys = toPhysical(this.view(viewId), point);
    const w = await this.guarded("Target lookup", TIMEOUT.windows, undefined, () => this.env.driver.windowAt(phys), true);
    this.atCache = { at: Date.now(), seq: this.inputSeq, x: phys.x, y: phys.y, window: w };
    return w ? this.toTarget(w) : undefined;
  }

  async foreground(): Promise<ComputerTarget | undefined> {
    // The window and its password flag are asked together (two round trips in flight at once), and remembered for the input that follows.
    const [w, password] = await Promise.all([
      this.guarded("Foreground lookup", TIMEOUT.windows, undefined, () => this.env.driver.foreground(), true),
      // A check that fails or times out counts as a password field (fail closed), like the driver's own answer.
      this.guarded("Password check", TIMEOUT.windows, undefined, () => this.env.driver.focusedPassword(), true).catch(() => true),
    ]);
    this.fgCache = { at: Date.now(), seq: this.inputSeq, window: w, password };
    if (!w) return undefined;
    const target = this.toTarget(w);
    // Keyboard policy and the audit log need to know whether the focused field is a password field.
    if (password) target.passwordField = true;
    return target;
  }

  async cursor(viewId: string): Promise<{ point: ComputerPoint; inView: boolean }> {
    const view = this.view(viewId);
    const phys = await this.guarded("Cursor lookup", TIMEOUT.windows, undefined, () => this.env.driver.cursor(), true);
    return { point: toImage(view, phys), inView: physicalInView(view, phys) && inRegions(view.regions, phys) };
  }

  // ------------------------------------------------------------------ input

  input(op: ComputerInputOp, signal?: AbortSignal): Promise<ComputerInputResult> {
    const typeMs = isUnlimited(this.settings.maxTypeChars) ? UNLIMITED_CEILINGS.typeMs : 50_000;
    const extra = op.kind === "hold" ? op.durationMs : op.kind === "drag" ? op.durationMs + 4000 : op.kind === "type" ? Math.min(typeMs, op.text.length * (op.delayMs + 1)) : 0;
    // Whatever was cached about the screen / focus before this input is stale once it has run.
    return this.guarded("Input", TIMEOUT.input + extra, signal, () => this.doInput(op, signal))
      .finally(() => { this.inputSeq++; this.fgCache = undefined; this.atCache = undefined; });
  }

  private modifiers(list: string[]): string[] {
    if (list.length === 0) return [];
    const keys = normalizeKeyList(list);
    if (!keys.every(isModifier)) throw new ComputerError("BAD_ARGUMENT", "Only ctrl, shift and alt can be held during a click.");
    return keys;
  }

  /** The point must be on a display the agent is allowed to see (view regions, then the configured scope). */
  private assertShared(phys: ComputerPoint, view?: ComputerView): void {
    const message = "That point is on a display that is not shared with the agent (Settings > Computer use > Display scope).";
    if (view && !inRegions(view.regions, phys)) throw new ComputerError("BAD_ARGUMENT", message);
    if (this.full) return;
    const shared = this.sharedDisplays(this.env.screen.displays());
    // Fails closed: with no resolvable shared display (hot-plug, env error) nothing is reachable.
    if (!shared.some(d => rectContains(d.input, phys))) throw new ComputerError("BAD_ARGUMENT", message);
  }

  private async moveTo(at: ComputerPoint | undefined, viewId: string | undefined, signal?: AbortSignal, secure?: Promise<boolean>): Promise<ComputerPoint> {
    if (!at) {
      this.step(signal);
      const phys = await this.env.driver.cursor();
      this.assertShared(phys);
      await this.preflightPoint(phys, signal, secure);
      return phys;
    }
    const view = this.view(viewId);
    const phys = toPhysical(view, at);
    this.assertShared(phys, view);
    await this.preflightPoint(phys, signal, secure);
    await this.glideTo(phys, signal);
    return phys;
  }

  /** Instant jump by default; a smooth glide (and a short settle) when the user chose human-like pointer motion. */
  private async glideTo(phys: ComputerPoint, signal?: AbortSignal): Promise<void> {
    const smooth = this.settings.pointerMotion === "smooth";
    await this.env.driver.glide(phys, smooth ? GLIDE_MS : 0);
    if (smooth) await abortableSleep(30, [this.stopCtl.signal, signal]);
    this.step(signal);
  }

  /** Types in chunks; between chunks the same window must still have the focus. */
  private async typeChunked(text: string, delay: number, first: ComputerWindowInfo | undefined, signal: AbortSignal | undefined): Promise<void> {
    const driver = this.env.driver;
    const chars = Array.from(text);
    for (let at = 0; at < chars.length; at += TYPE_CHUNK) {
      if (at > 0 && first) {
        const now = await this.keyboardState(signal, undefined, { password: this.guardPasswords, fresh: true });
        if (!now.window || now.window.id !== first.id) throw new ComputerError("BLOCKED", "The focused window changed while typing, so the rest of the text was not typed. Take a screenshot to see where the text went.");
        if (this.guardPasswords && now.password) throw new ComputerError("BLOCKED", "The focused field now looks like a password field. Typing stopped; ask the user to enter it themselves.");
      }
      this.step(signal);
      await driver.type(chars.slice(at, at + TYPE_CHUNK).join(""), delay);
    }
  }

  private async doInput(op: ComputerInputOp, signal: AbortSignal | undefined): Promise<ComputerInputResult> {
    await this.ready();
    this.step(signal);
    const driver = this.env.driver;
    // The secure-desktop check runs alongside the first window lookup of the action (one round trip of waiting, not two); the lookup
    // helpers await it before anything is sent.
    const secure = driver.secureDesktop();
    void secure.catch(() => undefined);
    let pointer = true;
    /** Where the pointer ended when the operation knows it (saves a cursor round trip). */
    let end: ComputerPoint | undefined;
    switch (op.kind) {
      case "move": {
        const view = this.view(op.viewId);
        const phys = toPhysical(view, op.to);
        this.assertShared(phys, view);
        await this.preflightPoint(phys, signal, secure);
        await this.glideTo(phys, signal);
        end = phys;
        break;
      }
      case "click": {
        if (![1, 2, 3].includes(op.count)) throw new ComputerError("BAD_ARGUMENT", "count must be 1, 2 or 3.");
        const mods = this.modifiers(op.modifiers ?? []);
        end = await this.moveTo(op.at, op.viewId, signal, secure);
        try {
          this.step(signal);
          if (mods.length) await driver.keys("down", mods);
          this.step(signal);
          await driver.button(op.button, "click", op.count);
        } finally { if (mods.length) await driver.keys("up", mods).catch(() => undefined); }
        break;
      }
      case "down":
      case "up":
        end = await this.moveTo(op.at, op.viewId, signal, secure);
        this.step(signal);
        await driver.button(op.button, op.kind, 1);
        break;
      case "drag": {
        const view = this.view(op.viewId);
        const from = toPhysical(view, op.from);
        const to = toPhysical(view, op.to);
        this.assertShared(from, view);
        this.assertShared(to, view);
        const ms = integer(op.durationMs, "durationMs", COMPUTER_LIMITS.dragMs[0], COMPUTER_LIMITS.dragMs[1]);
        await this.preflightPoint(from, signal, secure);
        await driver.drag(from, to, op.button, ms);
        end = to;
        break;
      }
      case "scroll": {
        const tickCap = effectiveLimits(this.settings).scrollTicks;
        const dx = integer(op.dx, "dx", -tickCap, tickCap);
        const dy = integer(op.dy, "dy", -tickCap, tickCap);
        end = await this.moveTo(op.at, op.viewId, signal, secure);
        this.step(signal);
        await driver.wheel(dx, dy);
        break;
      }
      case "type": {
        pointer = false;
        const typeCap = effectiveLimits(this.settings).typeChars;
        if (typeof op.text !== "string" || op.text.length === 0 || op.text.length > typeCap || op.text.includes("\0")) throw new ComputerError("BAD_ARGUMENT", `text must be 1 to ${typeCap} characters.`);
        const delay = integer(op.delayMs ?? 0, "delayMs", 0, 50);
        const state = await this.keyboardState(signal, secure, { password: this.guardPasswords });
        if (this.guardPasswords && state.password) throw new ComputerError("BLOCKED", "The focused field looks like a password field. Typing into it is refused; ask the user to enter it themselves.");
        await this.typeChunked(op.text, delay, state.window, signal);
        break;
      }
      case "key": {
        pointer = false;
        const guards = chordPolicy(this.settings);
        const keys = normalizeKeyList(op.keys, guards);
        const forbidden = isForbiddenChord(keys, this.env.killSwitch.accelerator ?? this.settings.emergencyShortcut, guards.allowDangerous);
        if (forbidden) throw new ComputerError("BLOCKED", forbidden);
        // Every chord that can insert text is checked (printable keys, the numpad, ctrl+v / cmd+v / shift+insert), not only single-character keys.
        const insertsText = this.guardPasswords && chordInsertsText(keys);
        const state = await this.keyboardState(signal, secure, { password: insertsText });
        if (insertsText && state.password) throw new ComputerError("BLOCKED", "The focused field looks like a password field.");
        this.step(signal);
        await driver.keys("press", keys);
        break;
      }
      case "hold": {
        pointer = false;
        const guards = chordPolicy(this.settings);
        const keys = normalizeKeyList(op.keys, guards);
        const forbidden = isForbiddenChord(keys, this.env.killSwitch.accelerator ?? this.settings.emergencyShortcut, guards.allowDangerous);
        if (forbidden) throw new ComputerError("BLOCKED", forbidden);
        const ms = integer(op.durationMs, "durationMs", COMPUTER_LIMITS.holdSeconds[0] * 1000, effectiveLimits(this.settings).holdSeconds * 1000);
        // A held printable key auto-repeats into the focused field, so the password guard applies here too.
        const holdInsertsText = this.guardPasswords && chordInsertsText(keys);
        const holdState = await this.keyboardState(signal, secure, { password: holdInsertsText });
        if (holdInsertsText && holdState.password) throw new ComputerError("BLOCKED", "The focused field looks like a password field.");
        this.step(signal);
        await driver.keys("down", keys);
        try { await abortableSleep(ms, [this.stopCtl.signal, signal]); }
        finally { await driver.keys("up", [...keys].reverse()).catch(() => undefined); }
        break;
      }
      default:
        throw new ComputerError("BAD_ARGUMENT", "Unknown input operation.");
    }
    const result: ComputerInputResult = {};
    try {
      if (pointer && end) {
        result.physical = end;
        const w = await driver.windowAt(end);
        if (w) result.target = this.toTarget(w);
      } else {
        const [cursor, w] = await Promise.all([driver.cursor(), driver.foreground()]);
        result.physical = cursor;
        if (w) result.target = this.toTarget(w);
      }
    } catch { /* result details are optional */ }
    return result;
  }

  async releaseAll(): Promise<void> {
    try { await this.env.driver.releaseAll(); } catch { /* helper may be gone */ }
  }

  // ------------------------------------------------------------------ UAC prompts (SPEC8-uac)

  async uacProbe(): Promise<ComputerUacProbe> {
    if (!this.env.uac) return { kind: "unreachable", reason: "UAC prompt handling is not available on this computer" };
    return this.guarded("UAC probe", TIMEOUT.windows, undefined, () => this.env.uac!.probe(), true);
  }

  async uacRespond(request: ComputerUacRespondRequest, signal?: AbortSignal): Promise<ComputerUacRespondResult> {
    if (!this.env.uac) return { ok: false, reason: "unreachable", message: "UAC prompt handling is not available on this computer" };
    // Not the usual timeout: a Yes waiting for a human (request.timeoutMs) can legitimately take up to a minute.
    return this.guarded("UAC respond", Math.max(TIMEOUT.input, request.timeoutMs + 2000), signal, () => this.env.uac!.respond(request, signal), true);
  }

  async uacCheck(): Promise<ComputerUacCheckResult> {
    if (!this.env.uac) return { ok: false, message: "UAC prompt handling is available in OpenCursor Desktop on Windows only.", helper: "idle" };
    return this.env.uac.check();
  }

  // ------------------------------------------------------------------ windows and apps

  windows(): Promise<ComputerWindowInfo[]> {
    return this.guarded("Window list", TIMEOUT.windows, undefined, async () => {
      await this.ready();
      const rects = this.full ? undefined : this.sharedDisplays(this.env.screen.displays()).map(d => d.input);
      return (await this.env.driver.windows())
        .filter(w => !this.isIndicator(w) && (!rects || rects.length === 0 || rects.some(r => intersectRects(w.bounds, r))))
        .map(w => ({ ...w, isSelf: this.isSelf(w) }));
    }, true);
  }

  focusWindow(id: string, signal?: AbortSignal): Promise<ComputerTarget> {
    return this.guarded("Focus", TIMEOUT.focus, signal, async () => {
      await this.ready();
      const wanted = String(id).toLowerCase();
      const list = await this.env.driver.windows();
      const win = list.find(w => w.id.toLowerCase() === wanted);
      if (!win) throw new ComputerError("NOT_FOUND", `Window "${id}" was not found. Use list_windows for current ids.`);
      if (!this.full) {
        const rects = this.sharedDisplays(this.env.screen.displays()).map(d => d.input);
        if (!rects.some(r => intersectRects(win.bounds, r))) throw new ComputerError("NOT_FOUND", `Window "${id}" was not found. Use list_windows for current ids.`);
      }
      await this.refuseElevated(win);
      this.invalidateFrames();
      if (!(await this.env.driver.focus(win.id))) throw new ComputerError("DRIVER", `The system refused to bring "${win.title || win.app}" to the front (focus-stealing prevention). Try again or ask the user to click it.`);
      const after = (await this.env.driver.windows()).find(w => w.id === win.id) ?? win;
      return this.toTarget({ ...after, focused: true });
    });
  }

  /** Display names such as "Windows Terminal" or "1Password" against the protected lists, with and without spaces. */
  private assertLaunchAllowed(displayName: string): void {
    const names = [displayName, displayName.replace(/\s+/g, "")].map(app => ({ app, title: "" }));
    const hit = (list: readonly string[]) => names.some(target => matchAny(list, target));
    if (this.full) return; // Full access: the lists, launchers and terminals no longer apply
    if (hit(this.settings.deniedApps) || hit(this.settings.blockedApps) || (this.settings.blockLaunchers && hit(LAUNCHER_APPS))) throw new ComputerError("BLOCKED", `"${displayName}" is a protected application and will not be opened.`);
    if (!this.settings.allowTerminals && hit(TERMINAL_APPS)) throw new ComputerError("BLOCKED", `"${displayName}" can run commands; use the Shell tool instead (or allow terminals in Settings > Computer use).`);
  }

  openApplication(name: string, signal?: AbortSignal): Promise<ComputerTarget | undefined> {
    return this.guarded("Open application", TIMEOUT.open, signal, async () => {
      await this.ready();
      if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\u0000-\u001f\\/:"<>|]/.test(name)) throw new ComputerError("BAD_ARGUMENT", "Give the installed application's name only (no paths or arguments).");
      // An elevated OpenCursor would start the application with its own administrator token. Not even Full access changes that.
      if (this.driverState?.elevated) throw new ComputerError("ELEVATED", "OpenCursor is running as administrator, so an application it opened would also run as administrator. Ask the user to open it themselves.");
      // Resolve first, judge the application that would really start, then launch exactly that one (no substring surprises).
      const wanted = this.env.driver.resolveApp ? await this.env.driver.resolveApp(name.trim()) : name.trim();
      this.assertLaunchAllowed(wanted);
      const before = new Set((await this.env.driver.windows().catch(() => [] as ComputerWindowInfo[])).map(w => w.id));
      this.invalidateFrames();
      const resolved = await this.env.driver.launch(wanted);
      // The name launch() really matched is judged too (a driver without resolveApp matches substrings of the typed text): never hand out the window of a protected app.
      if (typeof resolved === "string" && resolved.trim().toLowerCase() !== wanted.trim().toLowerCase()) this.assertLaunchAllowed(resolved);
      const deadline = Date.now() + 5500;
      while (Date.now() < deadline) {
        await abortableSleep(350, [this.stopCtl.signal, signal]);
        if (this.stoppedFlag || signal?.aborted) break;
        const fresh = (await this.env.driver.windows().catch(() => [] as ComputerWindowInfo[])).find(w => !before.has(w.id) && !this.isSelf(w));
        if (fresh) return this.toTarget(fresh);
      }
      return undefined;
    });
  }

  // ------------------------------------------------------------------ run control

  begin(runKey: string, runLabel: string): Disposable & { activity(label: string): void } {
    if (this.session && this.session.runKey !== runKey) throw new ComputerError("BUSY", "Another chat is controlling the computer. Wait for it to finish.");
    // The agent calls begin() before every action: while the same run still holds its session there is nothing to set up again (no helper
    // reset, indicator, shortcut or state push), only the dead-run guard is re-armed.
    if (this.session && this.session.runKey === runKey && !this.stoppedFlag && !this.stopCtl.signal.aborted) {
      this.touch(this.session);
      return this.handleFor(this.session);
    }
    // No run controls the computer without a working emergency stop: if no shortcut can be armed, refuse to start.
    if (!this.env.smoke && !this.armEmergencyStop()) {
      throw new ComputerError("BLOCKED", "Computer use did not start: the emergency stop shortcut (" + this.settings.emergencyShortcut + ") and its fallbacks are all in use by other apps. Choose a different shortcut in Settings > Computer use, or close the app that holds it.");
    }
    if (this.session?.timer) clearTimeout(this.session.timer);
    if (this.stoppedFlag || this.stopCtl.signal.aborted) this.stopCtl = new AbortController();
    this.stoppedFlag = false;
    const session: Session = { token: Symbol("session"), runKey, label: label(runLabel) || "Working" };
    this.session = session;
    // A new session starts clean: an earlier stop's abort latch in the input helper is lifted.
    void this.env.driver.reset?.().catch(() => undefined);
    this.open(session);
    return this.handleFor(session);
  }

  private handleFor(session: Session): Disposable & { activity(label: string): void } {
    return {
      dispose: () => this.end(session),
      activity: (text: string) => {
        // The watchdog may have ended an idle session (a long pause between actions): the next action revives it.
        if (this.session !== session) {
          if (this.session || this.stoppedFlag || this.disposed) return;
          if (!this.env.smoke && !this.armEmergencyStop()) return;
          this.session = session;
          this.open(session);
        }
        const next = label(text) || session.label;
        const changed = next !== session.label;
        session.label = next;
        this.touch(session);
        if (changed) {
          this.env.indicator.update(this.indicatorLabel(session), this.full);
          this.pushState();
        }
      },
    };
  }

  /** Shows the indicator and arms the emergency shortcut for a (re)started session. */
  private open(session: Session): void {
    this.touch(session);
    const area = this.displayDip();
    if ((this.settings.showIndicator || this.full) && !this.env.smoke) this.env.indicator.show(this.indicatorLabel(session), area, this.full);
    if (!this.env.smoke) this.armEmergencyStop();
    this.pushState();
  }

  /** Accelerators tried, in order, when the chosen emergency shortcut cannot be registered (another app owns it). */
  private shortcutFallback?: string;
  private armEmergencyStop(): string | undefined {
    const preferred = this.settings.emergencyShortcut;
    for (const accelerator of [preferred, ...FALLBACK_SHORTCUTS.filter(item => item !== preferred)]) {
      if (this.env.killSwitch.arm(accelerator, () => void this.emergencyStop("shortcut"))) {
        const changed = this.shortcutFallback !== (accelerator === preferred ? undefined : accelerator);
        this.shortcutFallback = accelerator === preferred ? undefined : accelerator;
        if (changed && this.session) this.env.indicator.update(this.indicatorLabel(this.session), this.full);
        return accelerator;
      }
    }
    this.shortcutFallback = undefined;
    return undefined;
  }
  /** The indicator's text; it warns when the stop shortcut is not the one chosen. */
  private indicatorLabel(session: Session): string {
    return this.shortcutFallback ? `${session.label} (stop: ${this.shortcutFallback})` : session.label;
  }

  /**
   * Dead-run guard, not an idle timer for live runs: it ends a session that has had no action and nothing in flight for a while
   * (a crashed or abandoned run). While an operation is running, or the run goes on calling the tool, it keeps being re-armed.
   */
  private touch(session: Session): void {
    if (session.timer) { clearTimeout(session.timer); session.timer = undefined; }
    // "Never" still arms a very long guard, so a crashed run cannot leave the indicator, emergency shortcut and input session up for good.
    const ms = this.env.idleMs ?? (isUnlimited(this.settings.inactivityTimeoutSec) ? UNLIMITED_IDLE_GUARD_MS : this.settings.inactivityTimeoutSec * 1000);
    session.timer = setTimeout(() => {
      if (this.busy > 0 && this.session === session) { this.touch(session); return; }
      this.end(session);
    }, ms);
    session.timer.unref?.();
  }

  private end(session: Session): void {
    if (this.session !== session) return;
    if (session.timer) clearTimeout(session.timer);
    this.session = undefined;
    if (!this.stoppedFlag) this.env.indicator.hide();
    this.env.killSwitch.disarm();
    void this.releaseAll();
    this.pushState();
  }

  onEmergencyStop(listener: (reason: string) => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  async emergencyStop(reason: string): Promise<void> {
    const already = this.stoppedFlag;
    this.stoppedFlag = true;
    this.stopCtl.abort();
    this.env.driver.abort();
    this.env.killSwitch.disarm();
    if (this.session?.timer) { clearTimeout(this.session.timer); this.session.timer = undefined; }
    this.env.indicator.flash("Stopped", FLASH_MS);
    if (!already) void this.env.uac?.dispose().catch(() => undefined);
    const entry: ComputerAuditEntry = {
      at: Date.now(), action: "wait", summary: `emergency stop (${label(reason) || "unknown"})`, result: "stopped", durationMs: 0,
      ...(this.session ? { convId: this.session.runKey } : {}),
    };
    if (!already) this.env.audit.append(entry);
    await this.releaseAll();
    if (!already) for (const listener of [...this.listeners]) { try { listener(reason); } catch { /* listener errors must not block the stop */ } }
    // Nothing was running: there is no run to keep stopped, so the latch must not fail the next run's first action.
    if (!this.session) { this.stoppedFlag = false; this.stopCtl = new AbortController(); }
    this.pushState();
  }

  // ------------------------------------------------------------------ files and folders

  async saveScreenshot(image: ComputerImage, name: string): Promise<string | undefined> {
    if (!this.settings.saveScreenshots || !this.settings.screenshotFolder) return undefined;
    const folder = this.settings.screenshotFolder;
    const stat = await fs.stat(folder).catch(() => undefined);
    if (!stat?.isDirectory()) throw new ComputerError("NOT_FOUND", "The screenshot folder does not exist. Pick another one in Settings > Computer use.");
    const now = new Date();
    const pad = (n: number, w = 2) => String(n).padStart(w, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const file = path.join(folder, `opencursor-${stamp}-${++this.saved}${image.mime === "image/png" ? ".png" : ".jpg"}`);
    void name;
    await fs.writeFile(file, Buffer.from(image.base64, "base64"), { flag: "wx" });
    return file;
  }

  pickFolder(): Promise<string | undefined> { return this.env.pickFolder(); }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.stopCtl.abort();
    if (this.session?.timer) clearTimeout(this.session.timer);
    this.session = undefined;
    this.listeners.clear();
    this.stateListeners.clear();
    this.screenSub.dispose();
    this.env.killSwitch.disarm();
    this.env.indicator.dispose();
    try { await this.env.driver.releaseAll(); } catch { /* ignore */ }
    await this.env.driver.dispose().catch(() => undefined);
    await this.env.uac?.dispose().catch(() => undefined);
    // Entries are written in the background: let the last ones reach the disk before the app quits.
    await (this.env.audit as { flush?(): Promise<void> }).flush?.().catch(() => undefined);
    this.disposed = true;
  }
}
