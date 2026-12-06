/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// UAC prompt handling, desktop (Windows) side of SPEC8-uac. Everything that touches the OS sits behind the
// `UacService` interface so host.ts (and its tests) never depend on a real SYSTEM token, a real helper process
// or a real prompt: tests use a scripted fake (see uac.test.ts). The pure parsing/validation helpers below have
// no OS dependency and are exercised directly.
//
// Mechanism (see SPEC8b-uac-service.md): on demand, the already-elevated OpenCursor helper creates a TRANSIENT
// LocalSystem Windows service through the Service Control Manager (OpenSCManager/CreateService/StartService). That
// service, being SYSTEM, CreateProcessAsUser-launches a short-lived worker into the interactive console session on
// the Winlogon desktop, so it can see and click the UAC consent dialog a normal admin process cannot reach — no
// winlogon token duplication anywhere (the old, fragile CreateProcessWithTokenW path is gone). Nothing is persisted:
// the service and worker are stopped and DELETED when the prompt is answered, on idle, on dispose, when the pipe
// closes, and swept away on the next launch after a crash. This file never changes a Windows policy.
import type { ComputerRect, ComputerUacCheckResult, ComputerUacHelperState, ComputerUacInfo, ComputerUacProbe, ComputerUacRespondRequest, ComputerUacRespondResult } from "@opencursor/core/agent/computer/types";
import { sanitizeUacInfo } from "@opencursor/core/agent/computer/uac";

// ---------------------------------------------------------------- pure helpers (fully unit-tested, no OS calls)

/** The real UAC consent host. A lookalike binary elsewhere is rejected. */
export const CONSENT_IMAGE_NAME = "consent.exe";

/** `%SystemRoot%\System32\consent.exe` with the env var expanded and the comparison case-insensitive. Rejects any other path, including a
 * same-named file in another directory (a possible spoof). `systemRoot` defaults to `C:\Windows` like the rest of the codebase does. */
export function isRealConsentPath(imagePath: string, systemRoot = process.env.SystemRoot || "C:\\Windows"): boolean {
  const expected = `${systemRoot.replace(/[\\/]+$/, "")}\\System32\\${CONSENT_IMAGE_NAME}`.toLowerCase();
  return imagePath.trim().toLowerCase() === expected;
}

/** One UI Automation button on the consent dialog, as the helper would report it. */
export interface ConsentButton { name: string; rect: ComputerRect; order: number }

/**
 * Picks the Yes and No buttons from the dialog's buttons, independent of locale or left-to-right order: first by
 * name (English and the handful of other languages UAC ships with), else by their UI Automation tab order
 * (Yes is first), never by on-screen position alone (RTL layouts mirror it).
 */
export function classifyConsentButtons(buttons: readonly ConsentButton[]): { yes?: ConsentButton; no?: ConsentButton } {
  const YES_NAMES = /^(yes|ja|oui|s[íi]|sim|да|是|はい|예|evet|tak)$/i;
  const NO_NAMES = /^(no|nein|non|nao|não|нет|否|いいえ|아니요|hay[ıi]r|nie)$/i;
  const byName = (re: RegExp) => buttons.find(b => re.test(b.name.trim()));
  let yes = byName(YES_NAMES);
  let no = byName(NO_NAMES);
  if (!yes || !no) {
    const sorted = [...buttons].sort((a, b) => a.order - b.order);
    yes ??= sorted[0];
    no ??= sorted.find(b => b !== yes) ?? sorted[1];
  }
  return { yes, no };
}

/** Rejects a dialog that is not a plain Yes/No consent prompt: any text-entry control marks a credential prompt. */
export function hasCredentialField(controls: readonly { type: string }[]): boolean {
  return controls.some(c => /edit|password|text/i.test(c.type));
}

/** The helper's own allow-list: only these ops ever reach the Winlogon desktop. Enforced again inside the helper. */
export const UAC_HELPER_OPS = ["ping", "probe", "capture", "respond", "shutdown"] as const;
export type UacHelperOp = typeof UAC_HELPER_OPS[number];
export function isAllowedHelperOp(op: string): op is UacHelperOp { return (UAC_HELPER_OPS as readonly string[]).includes(op); }

/** Keys the helper may ever send on the secure desktop: Yes/No accelerators and plain focus navigation. Nothing else, ever. */
export const UAC_HELPER_KEYS = ["alt+y", "alt+n", "escape", "enter", "tab", "left", "right"] as const;
export function isAllowedHelperKey(key: string): boolean { return (UAC_HELPER_KEYS as readonly string[]).includes(key.toLowerCase()); }

/** The physical-only guard on the low-level keyboard hook: both injected-input flags must be clear. */
export function isPhysicalKeyEvent(flags: { injected: boolean; lowerIlInjected: boolean }): boolean {
  return !flags.injected && !flags.lowerIlInjected;
}

/** Clamps a click target inside the dialog's own rectangle (never trusts a coordinate that strays outside it). */
export function clampToDialog(point: { x: number; y: number }, dialog: ComputerRect): { x: number; y: number } {
  return { x: Math.min(dialog.x + dialog.width - 1, Math.max(dialog.x, Math.round(point.x))), y: Math.min(dialog.y + dialog.height - 1, Math.max(dialog.y, Math.round(point.y))) };
}

/** Stable instance id of one prompt occurrence: a changed window or a reused handle for a new prompt both get a new id. */
export function promptInstanceId(windowHandle: string, firstSeenAt: number): string { return `${windowHandle}@${firstSeenAt}`; }

/** Best-effort program / publisher text, bounded and stripped before it ever reaches the model (also done again in agent/computer/uac.ts). */
export function readConsentInfo(raw: { program?: unknown; publisher?: unknown; verified?: unknown; windowHandle: string; firstSeenAt: number; onInputDesktop?: boolean }): ComputerUacInfo {
  return sanitizeUacInfo({
    program: typeof raw.program === "string" ? raw.program : undefined,
    publisher: typeof raw.publisher === "string" ? raw.publisher : undefined,
    verified: raw.verified === "verified" || raw.verified === "unknown" ? raw.verified : "unreadable",
    requestedAt: raw.firstSeenAt,
    instance: promptInstanceId(raw.windowHandle, raw.firstSeenAt),
    ...(raw.onInputDesktop ? { onInputDesktop: true } : {}),
  } as ComputerUacInfo);
}

// ---------------------------------------------------------------- the service

/** What host.ts needs; apps/desktop supplies one real instance per host, built only on win32. */
export interface UacService {
  /** Looks at the desktop right now. Starts the SYSTEM helper lazily, only when a secure desktop is actually up. Never throws. */
  probe(): Promise<ComputerUacProbe>;
  /** A screenshot of the consent dialog; only meaningful right after a `probe()` that returned `kind: "consent"`. */
  capture(maxEdge: number, quality: number): Promise<{ base64: string; width: number; height: number } | undefined>;
  respond(request: ComputerUacRespondRequest, signal?: AbortSignal): Promise<ComputerUacRespondResult>;
  /** Settings "Check UAC support": a dry run that reports whether the feature can apply (elevated + local session), without creating the service or touching a prompt. */
  check(): Promise<ComputerUacCheckResult>;
  helperState(): ComputerUacHelperState;
  /** Emergency stop / settings turned off / app exit: kills the helper immediately. Idempotent. */
  dispose(): Promise<void>;
}

/** Used on macOS/Linux, and on Windows when the feature cannot apply (container, remote session, not elevated and no input-desktop prompt). */
export class NullUacService implements UacService {
  constructor(private readonly reason: string) {}
  async probe(): Promise<ComputerUacProbe> { return { kind: "unreachable", reason: this.reason }; }
  async capture() { return undefined; }
  async respond(): Promise<ComputerUacRespondResult> { return { ok: false, reason: "unreachable", message: this.reason }; }
  async check(): Promise<ComputerUacCheckResult> { return { ok: false, message: this.reason, helper: "idle" }; }
  helperState(): ComputerUacHelperState { return "idle"; }
  async dispose(): Promise<void> { /* nothing to tear down */ }
}


// ---------------------------------------------------------------- the real (Windows) service
//
// UNVERIFIED past the protocol shown here: creating the transient SYSTEM service (windowsHelper.ts "uacServiceStart") and the worker's own
// window/button/capture logic (uacHelper.ts) have never run against a real secure desktop (SPEC8b-uac-service.md §8). Only this class's own
// request multiplexing is exercised, and only through a fake driver (uac.test.ts), never a real service.

import { createHash, randomBytes } from "node:crypto";
import * as path from "node:path";
import { uacServiceSource } from "./uacHelper";

/** What the Windows driver (OcHelper, input/windows.ts) exposes to drive the transient SYSTEM service. */
export interface UacServiceDriver {
  /**
   * Compile+hash-lock the worker exe, create the DACL'd pipe, then OpenSCManager/CreateService/StartService a transient LocalSystem service
   * that spawns the worker onto the Winlogon desktop; resolve once the worker connects (or throw with a Win32-tagged reason). `sourceSha256`
   * is the hex digest of the exact C# source text at `sourcePath`: the elevated helper refuses to compile a file that does not match it, and
   * holds the compiled exe open against writes until the service is deleted. Returns the worker pid and the created service name.
   */
  uacServiceStart(sourcePath: string, secret: string, sourceSha256: string): Promise<{ pid: number; service: string }>;
  /** Write a line to the worker over the named pipe. */
  uacSend(line: string): void;
  /** Stop + delete the transient service, close the pipe, kill the worker. Idempotent. */
  uacServiceStop(): void;
  onUac(onLine: (line: string) => void, onExit: () => void): void;
  /** Reused from the main input helper: OpenInputDesktop failing means a secure desktop (of some kind) is up. */
  secureDesktop(): Promise<boolean>;
  windows(): Promise<ReadonlyArray<{ id: string; elevated?: boolean }>>;
}

interface Pending { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

const UAC_REQUEST_TIMEOUT_MS = 5000;
const UAC_IDLE_MS = 60_000;
const UAC_MAX_LIFETIME_MS = 5 * 60_000;
const UAC_START_TIMEOUT_MS = 10_000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/**
 * Talks to the SYSTEM worker over the lines the elevated main helper forwards from the named pipe ("uacSend" / the pipe reader), using the exact
 * line-JSON shape uacHelper.ts expects: `{"id":N,"op":"...","a":{...}}` in, `{"id":N,"ok":bool,...}` out, plus one unsolicited `{"ready":...}`.
 */
class UacChildTransport {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readyResolve?: (ok: boolean) => void;
  readonly ready: Promise<boolean>;
  private exited = false;

  constructor(private readonly driver: UacServiceDriver) {
    this.ready = new Promise(resolve => { this.readyResolve = resolve; });
    driver.onUac(
      line => {
        let m: Record<string, unknown>;
        try { m = JSON.parse(line) as Record<string, unknown>; } catch { return; }
        if (this.readyResolve && "ready" in m) { const ok = m.ready === true; this.readyResolve(ok); this.readyResolve = undefined; return; }
        if (typeof m.id === "number") {
          const entry = this.pending.get(m.id);
          if (!entry) return;
          this.pending.delete(m.id);
          clearTimeout(entry.timer);
          // "ok: false" from the child is itself an answer (a prompt that closed or changed, an unreadable field...), not a
          // transport failure: the caller reads it. Only a child that never answers at all (timeout / exit) rejects.
          entry.resolve(m);
        }
      },
      () => {
        this.exited = true;
        this.readyResolve?.(false);
        for (const [id, entry] of [...this.pending]) { this.pending.delete(id); clearTimeout(entry.timer); entry.reject(new Error("the UAC helper exited")); }
      },
    );
  }

  request(op: string, a?: Record<string, unknown>, timeoutMs = UAC_REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
    if (this.exited) return Promise.reject(new Error("the UAC helper exited"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`the UAC helper did not answer "${op}" in time`)); }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.driver.uacSend(JSON.stringify({ id, op, ...(a ? { a } : {}) }));
    });
  }
}

export interface WindowsUacServiceOptions {
  driver: UacServiceDriver;
  /** Directory the SYSTEM-side worker source / exe / secret files live in (per-user; the app's own storage dir). */
  dir: string;
  writeFile(path: string, content: string): Promise<void>;
  /** Whether the owner enabled the feature right now (settings.uacPrompts !== "off"); checked before every bootstrap. */
  enabled(): boolean;
  /** The host is actually elevated and this is a local, non-container, non-remote session. */
  applicable(): boolean;
  onHelperState?(state: ComputerUacHelperState, detail?: string): void;
}

/**
 * The real UacService. Starts the SYSTEM child lazily (only once a secure desktop shows and the feature is on), reuses it while a
 * prompt is being worked with, and lets it go idle out on its own. See the module header for what is, and is not, verified.
 */
export class WindowsUacService implements UacService {
  private transport?: UacChildTransport;
  private state: ComputerUacHelperState = "idle";
  private detail?: string;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private lifetimeTimer?: ReturnType<typeof setTimeout>;
  private lastConsentWindow?: string;
  private consent?: { window: string; firstSeenAt: number };
  /** Bumped by every dispose(): a startChild() in flight checks it after each await and tears down instead of committing a service that is no longer wanted. */
  private generation = 0;

  constructor(private readonly opts: WindowsUacServiceOptions) {}

  helperState(): ComputerUacHelperState { return this.state; }

  private setState(state: ComputerUacHelperState, detail?: string): void {
    this.state = state; this.detail = detail;
    this.opts.onHelperState?.(state, detail);
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.dispose(), UAC_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private starting?: Promise<UacChildTransport | undefined>;

  private ensureChild(): Promise<UacChildTransport | undefined> {
    if (this.transport) { this.touch(); return Promise.resolve(this.transport); }
    if (!this.opts.enabled() || !this.opts.applicable()) return Promise.resolve(undefined);
    // One start at a time: a second probe while the first is still bootstrapping must not spawn a second SYSTEM child.
    this.starting ??= this.startChild().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async startChild(): Promise<UacChildTransport | undefined> {
    // A dispose() (settings off / emergency stop / exit) landing during any await below bumps the generation; we then stop the service we started
    // and return without committing it, so the master switch can never be bypassed by a service that was mid-start when it was thrown.
    const gen = this.generation;
    const abandoned = (): boolean => this.generation !== gen;
    this.setState("starting");
    let started = false;
    try {
      // The app embeds the worker's C# source and its digest; the elevated helper compiles it (csc), verifies the digest and locks the exe
      // before CreateService (SPEC8b §1.4). The compiled-exe hash is unpredictable, so the digest passed gates the SOURCE it compiles.
      const source = uacServiceSource();
      const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
      const file = path.join(this.opts.dir, "ocUacSvc.cs");
      await this.opts.writeFile(file, source);
      const secret = randomBytes(32).toString("hex");
      const transport = new UacChildTransport(this.opts.driver);
      await this.opts.driver.uacServiceStart(file, secret, sha256);
      started = true;
      if (abandoned()) { try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ } return undefined; }
      const ready = await withTimeout(transport.ready, UAC_START_TIMEOUT_MS, "the UAC worker did not report in time");
      if (abandoned()) { try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ } return undefined; }
      if (!ready) { this.failStart("the UAC worker could not attach to the Winlogon desktop"); return undefined; }
      const hello = await transport.request("hello", { secret });
      if (abandoned()) { try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ } return undefined; }
      if (hello.ok !== true) { this.failStart("the UAC worker rejected its own secret"); return undefined; }
      this.transport = transport;
      this.setState("ready");
      this.touch();
      this.lifetimeTimer = setTimeout(() => void this.dispose(), UAC_MAX_LIFETIME_MS);
      this.lifetimeTimer.unref?.();
      return transport;
    } catch (error) {
      // A service that was created but never became usable must not be left on the machine.
      if (started) { try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ } }
      if (abandoned()) { this.setState("idle"); return undefined; }
      this.setState("failed", error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  private failStart(detail: string): void {
    try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ }
    this.setState("failed", detail);
  }


  async check(): Promise<ComputerUacCheckResult> {
    // A dry run only: never creates the service or touches a prompt, so it is safe to offer on the settings page at any time.
    if (!this.opts.applicable()) return { ok: false, message: "UAC prompt handling needs OpenCursor to run as administrator, on a local session.", helper: this.state };
    return { ok: true, message: "OpenCursor is elevated and on a local session; a transient SYSTEM service will be created on demand the next time a UAC prompt shows.", helper: this.state };
  }

  async probe(): Promise<ComputerUacProbe> {
    let secure: boolean;
    try { secure = await this.opts.driver.secureDesktop(); } catch { secure = false; }
    // Only the secure desktop is handled. A prompt shown on the normal desktop (Windows policy "prompt for consent", not on the secure
    // desktop) is not detected here: it is an ordinary elevated window, which computer use refuses to touch.
    if (!secure) return { kind: "none" };
    if (!this.opts.enabled() || !this.opts.applicable()) return { kind: "unreachable", reason: "UAC prompt handling is off or not applicable" };
    const child = await this.ensureChild();
    if (!child) return { kind: "unreachable", reason: this.detail ?? "the UAC helper could not be started" };
    let reply: Record<string, unknown>;
    try { reply = await child.request("probe"); } catch (error) { return { kind: "unreachable", reason: error instanceof Error ? error.message : String(error) }; }
    const kind = reply.kind;
    if (kind === "none") return { kind: "none" };
    if (kind === "other-secure") return { kind: "other-secure", reason: typeof reply.reason === "string" ? reply.reason : "a secure desktop screen that is not a UAC prompt" };
    if (kind === "consent") {
      const windowHandle = String(reply.window ?? "");
      // The same dialog keeps its first-seen time (and so its instance id) across probes: "already answered" and the causality guard need that.
      if (this.consent?.window !== windowHandle) this.consent = { window: windowHandle, firstSeenAt: Date.now() };
      this.lastConsentWindow = windowHandle;
      const firstSeenAt = this.consent.firstSeenAt;
      // Carry the program / publisher / verified text the worker read from the dialog (untrusted; re-sanitised in readConsentInfo). Without it the
      // protected/denied-program guard in core/uac.ts would always see an empty program and never fire (see SPEC8b-uac-service.md §8).
      return { kind: "consent", helper: this.state, info: readConsentInfo({ windowHandle, firstSeenAt, program: reply.program, publisher: reply.publisher, verified: reply.verified }) };
    }
    return { kind: "other-secure", reason: "unrecognised secure desktop state" };
  }

  async capture(maxEdge: number, quality: number): Promise<{ base64: string; width: number; height: number } | undefined> {
    if (!this.transport) return undefined;
    try {
      const r = await this.transport.request("capture", { ow: maxEdge, oh: maxEdge, q: quality }, 8000);
      if (typeof r.b64 !== "string") return undefined;
      return { base64: r.b64, width: Number(r.w) || maxEdge, height: Number(r.h) || maxEdge };
    } catch { return undefined; }
  }

  async respond(request: ComputerUacRespondRequest, signal?: AbortSignal): Promise<ComputerUacRespondResult> {
    // The physical key chord is not implemented anywhere, so it can never count as a human decision: fail closed, never click. The caller
    // falls back to the in-chat card. Only "agent" (the policy already allowed it) and "card" (a person approved it) may click.
    if (request.approval === "chord") return { ok: false, reason: "hook-unavailable", message: "the physical approval key is not available; approve with the card or click Yes on the prompt yourself" };
    if (request.approval !== "agent" && request.approval !== "card") return { ok: false, reason: "failed", message: "unknown approval" };
    if (request.answer !== "yes" && request.answer !== "no") return { ok: false, reason: "failed", message: "answer must be yes or no" };
    const transport = this.transport;
    const tracked = this.consent;
    if (!transport || !tracked || !this.lastConsentWindow) return { ok: false, reason: "closed", message: "no UAC prompt is being tracked" };
    if (request.instance !== promptInstanceId(tracked.window, tracked.firstSeenAt)) return { ok: false, reason: "changed", message: "the UAC prompt is not the one that was decided on" };
    if (signal?.aborted) return { ok: false, reason: "cancelled", message: "stopped" };
    let onAbort: (() => void) | undefined;
    try {
      this.touch();
      const wait = signal ? new Promise<never>((_, reject) => { onAbort = () => reject(new Error("cancelled")); signal.addEventListener("abort", onAbort, { once: true }); }) : undefined;
      // The helper re-looks right before clicking: the dialog must still be the real consent prompt with the same window handle,
      // otherwise it refuses and nothing is clicked.
      const call = transport.request("respond", { answer: request.answer, window: tracked.window }, UAC_REQUEST_TIMEOUT_MS);
      const r = wait ? await Promise.race([call, wait]) : await call;
      if (r.ok !== true) {
        const reason = r.reason === "closed" || r.reason === "changed" || r.reason === "credential" ? r.reason : "failed";
        return { ok: false, reason, message: reason === "credential" ? "this prompt asks for credentials" : reason === "changed" ? "the UAC prompt changed, so nothing was clicked" : reason === "closed" ? "the UAC prompt is gone" : "could not answer the prompt" };
      }
      return { ok: true, clicked: request.answer, decidedBy: request.approval === "agent" ? "agent" : "human", closed: r.closed === true };
    } catch (error) {
      if (signal?.aborted) return { ok: false, reason: "cancelled", message: "stopped" };
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  async dispose(): Promise<void> {
    // Bump the generation so any startChild() in flight abandons and tears down the service it is bringing up, then stop unconditionally: the
    // service may already exist even though `this.transport` is not assigned yet (the start awaits uacServiceStart before assigning it).
    this.generation++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
    this.idleTimer = undefined; this.lifetimeTimer = undefined;
    try { this.opts.driver.uacServiceStop(); } catch { /* best effort */ }
    this.transport = undefined;
    this.lastConsentWindow = undefined;
    this.consent = undefined;
    this.setState("idle");
  }
}
