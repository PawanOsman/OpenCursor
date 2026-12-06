/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// No real SCM, no real service, no real pipe, no real prompt anywhere in this file: WindowsUacService is driven through a
// fake UacServiceDriver that plays the SYSTEM worker's side of the wire protocol in memory.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NullUacService, WindowsUacService, classifyConsentButtons, clampToDialog, hasCredentialField, isAllowedHelperKey, isAllowedHelperOp, isPhysicalKeyEvent,
  isRealConsentPath, promptInstanceId, readConsentInfo, type ConsentButton, type UacServiceDriver, type UacService,
} from "./uac";

describe("pure helpers", () => {
  it("isRealConsentPath accepts only the exact System32 path, case-insensitively", () => {
    expect(isRealConsentPath("C:\\Windows\\System32\\consent.exe", "C:\\Windows")).toBe(true);
    expect(isRealConsentPath("c:\\windows\\system32\\CONSENT.EXE", "C:\\Windows")).toBe(true);
    expect(isRealConsentPath("C:\\Windows\\consent.exe", "C:\\Windows")).toBe(false);
    expect(isRealConsentPath("C:\\Temp\\consent.exe", "C:\\Windows")).toBe(false);
    expect(isRealConsentPath("C:\\Windows\\System32\\consent2.exe", "C:\\Windows")).toBe(false);
  });

  it("classifyConsentButtons finds Yes/No by name in several locales", () => {
    const b = (name: string, order: number): ConsentButton => ({ name, rect: { x: 0, y: 0, width: 10, height: 10 }, order });
    expect(classifyConsentButtons([b("No", 1), b("Yes", 0)])).toMatchObject({ yes: { name: "Yes" }, no: { name: "No" } });
    expect(classifyConsentButtons([b("Nein", 1), b("Ja", 0)])).toMatchObject({ yes: { name: "Ja" }, no: { name: "Nein" } });
    expect(classifyConsentButtons([b("はい", 0), b("いいえ", 1)])).toMatchObject({ yes: { name: "はい" }, no: { name: "いいえ" } });
  });
  it("falls back to tab order when names are unrecognised (an unseen locale)", () => {
    const b = (name: string, order: number): ConsentButton => ({ name, rect: { x: 0, y: 0, width: 10, height: 10 }, order });
    expect(classifyConsentButtons([b("Buton A", 0), b("Buton B", 1)])).toMatchObject({ yes: { name: "Buton A" }, no: { name: "Buton B" } });
  });
  it("handles too few buttons without throwing", () => {
    expect(classifyConsentButtons([])).toEqual({ yes: undefined, no: undefined });
    const only: ConsentButton = { name: "Yes", rect: { x: 0, y: 0, width: 1, height: 1 }, order: 0 };
    expect(classifyConsentButtons([only])).toEqual({ yes: only, no: undefined });
  });

  it("hasCredentialField flags any edit or password control", () => {
    expect(hasCredentialField([{ type: "Button" }, { type: "Static" }])).toBe(false);
    expect(hasCredentialField([{ type: "Edit" }])).toBe(true);
    expect(hasCredentialField([{ type: "PasswordBox" }])).toBe(true);
  });

  it("the helper op and key allow-lists reject everything else", () => {
    for (const op of ["ping", "probe", "capture", "respond", "shutdown"]) expect(isAllowedHelperOp(op)).toBe(true);
    for (const op of ["type", "click", "key", "exec", ""]) expect(isAllowedHelperOp(op)).toBe(false);
    for (const key of ["alt+y", "alt+n", "escape", "Enter", "Tab", "left", "right"]) expect(isAllowedHelperKey(key)).toBe(true);
    for (const key of ["ctrl+alt+delete", "win", "a", "F4", ""]) expect(isAllowedHelperKey(key)).toBe(false);
  });

  it("isPhysicalKeyEvent rejects anything injected", () => {
    expect(isPhysicalKeyEvent({ injected: false, lowerIlInjected: false })).toBe(true);
    expect(isPhysicalKeyEvent({ injected: true, lowerIlInjected: false })).toBe(false);
    expect(isPhysicalKeyEvent({ injected: false, lowerIlInjected: true })).toBe(false);
  });

  it("clampToDialog never returns a point outside the dialog's own rectangle", () => {
    const dialog = { x: 100, y: 100, width: 50, height: 40 };
    expect(clampToDialog({ x: 0, y: 0 }, dialog)).toEqual({ x: 100, y: 100 });
    expect(clampToDialog({ x: 9999, y: 9999 }, dialog)).toEqual({ x: 149, y: 139 });
    expect(clampToDialog({ x: 120, y: 110 }, dialog)).toEqual({ x: 120, y: 110 });
  });

  it("promptInstanceId ties the id to the window handle and the moment it first appeared", () => {
    expect(promptInstanceId("0x1a2b", 1000)).toBe("0x1a2b@1000");
    expect(promptInstanceId("0x1a2b", 1000)).not.toBe(promptInstanceId("0x1a2b", 2000));
  });

  it("readConsentInfo sanitises and labels untrusted text the same way the core module does", () => {
    const info = readConsentInfo({ program: "Setup.exe\u0000<script>", publisher: "Contoso", verified: "verified", windowHandle: "0x1", firstSeenAt: 1000 });
    expect(info.program).not.toMatch(/\u0000/);
    expect(info.instance).toBe("0x1@1000");
    expect(info.verified).toBe("verified");
    expect(readConsentInfo({ verified: "verified", windowHandle: "0x1", firstSeenAt: 1 }).verified).toBe("unreadable"); // no program: never "verified"
  });
});

describe("NullUacService", () => {
  it("is always unreachable and never throws", async () => {
    const service: UacService = new NullUacService("not available here");
    expect(await service.probe()).toEqual({ kind: "unreachable", reason: "not available here" });
    expect(await service.capture(100, 70)).toBeUndefined();
    expect(await service.respond({ answer: "no", instance: "x", approval: "agent", timeoutMs: 0 })).toMatchObject({ ok: false, reason: "unreachable" });
    expect((await service.check()).ok).toBe(false);
    expect(service.helperState()).toBe("idle");
    await service.dispose();
  });
});

// ---------------------------------------------------------------- WindowsUacService, against a fake child transport

/** Plays the elevated main helper + the SYSTEM worker in memory: uacServiceStart "creates+starts" it, uacSend delivers to a scripted responder. */
function fakeDriver(scripted: { onRequest?: (op: string, a: Record<string, unknown> | undefined) => Record<string, unknown> | undefined; bootstrapFails?: string; readyFails?: boolean } = {}): UacServiceDriver & { sent: string[]; fireExit(): void } {
  let onLine: ((line: string) => void) | undefined;
  let onExit: (() => void) | undefined;
  const sent: string[] = [];
  return {
    sent,
    async uacServiceStart() {
      if (scripted.bootstrapFails) throw new Error(scripted.bootstrapFails);
      queueMicrotask(() => onLine?.(JSON.stringify({ ready: !scripted.readyFails })));
      return { pid: 4242, service: "OcUacSvc_deadbeefdeadbeef" };
    },
    uacSend(line: string) {
      sent.push(line);
      const m = JSON.parse(line) as { id: number; op: string; a?: Record<string, unknown> };
      const body = m.op === "hello" ? { ok: true } : scripted.onRequest ? scripted.onRequest(m.op, m.a) : { ok: true };
      if (body === undefined) return; // the fake worker never answers (simulates a hang)
      queueMicrotask(() => onLine?.(JSON.stringify({ id: m.id, ...body })));
    },
    uacServiceStop() { /* no-op */ },
    onUac(line, exit) { onLine = line; onExit = exit; },
    fireExit() { onExit?.(); },
    async secureDesktop() { return true; },
    async windows() { return []; },
  };
}

function service(driver: ReturnType<typeof fakeDriver>, over: Partial<{ enabled: boolean; applicable: boolean }> = {}) {
  const states: Array<{ state: string; detail?: string }> = [];
  const svc = new WindowsUacService({
    driver, dir: "C:/fake", writeFile: vi.fn(async () => undefined),
    enabled: () => over.enabled ?? true, applicable: () => over.applicable ?? true,
    onHelperState: (state, detail) => states.push({ state, detail }),
  });
  return { svc, states };
}

afterEach(() => vi.restoreAllMocks());

/** Probes and returns the instance id the core would decide on. */
async function trackedInstance(svc: WindowsUacService): Promise<string> {
  const probe = await svc.probe();
  if (probe.kind !== "consent") throw new Error("expected a consent probe");
  return probe.info.instance;
}

describe("WindowsUacService", () => {
  it("probe() returns none without starting the helper when no secure desktop is up", async () => {
    const driver = fakeDriver(); driver.secureDesktop = async () => false;
    const { svc, states } = service(driver);
    expect(await svc.probe()).toEqual({ kind: "none" });
    expect(states).toEqual([]);
  });
  it("is unreachable when the feature is off or not applicable, even with a secure desktop up", async () => {
    const driver = fakeDriver();
    expect(await service(driver, { enabled: false }).svc.probe()).toMatchObject({ kind: "unreachable" });
    expect(await service(driver, { applicable: false }).svc.probe()).toMatchObject({ kind: "unreachable" });
  });
  it("bootstraps the helper, probes a consent dialog and reports it ready", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "hello" ? { ok: true } : op === "probe" ? { ok: true, kind: "consent", window: "0x55" } : { ok: true }) });
    const { svc, states } = service(driver);
    const probe = await svc.probe();
    expect(probe).toMatchObject({ kind: "consent", helper: "ready" });
    if (probe.kind === "consent") expect(probe.info.instance).toMatch(/^0x55@/);
    expect(states.map(s => s.state)).toEqual(["starting", "ready"]);
    expect(svc.helperState()).toBe("ready");
  });
  it("reuses the running helper for a second probe instead of bootstrapping again", async () => {
    let bootstraps = 0;
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true }) });
    const original = driver.uacServiceStart.bind(driver);
    driver.uacServiceStart = async (...args) => { bootstraps++; return original(...args); };
    const { svc } = service(driver);
    await svc.probe();
    await svc.probe();
    expect(bootstraps).toBe(1);
  });
  it("reports other-secure for a lock screen or credential prompt, without starting a click", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "other-secure", reason: "lock screen" } : { ok: true }) });
    const { svc } = service(driver);
    expect(await svc.probe()).toEqual({ kind: "other-secure", reason: "lock screen" });
  });
  it("marks itself failed when the helper cannot attach to Winlogon", async () => {
    const driver = fakeDriver({ readyFails: true });
    const { svc, states } = service(driver);
    expect(await svc.probe()).toMatchObject({ kind: "unreachable" });
    expect(svc.helperState()).toBe("failed");
    expect(states.at(-1)?.state).toBe("failed");
  });
  it("marks itself failed when the service start call itself throws", async () => {
    const driver = fakeDriver({ bootstrapFails: "StartService failed (error 1314)" });
    const { svc } = service(driver);
    expect(await svc.probe()).toMatchObject({ kind: "unreachable", reason: expect.stringContaining("1314") });
    expect(svc.helperState()).toBe("failed");
  });
  it("respond() answers through the tracked consent window and reports the click result", async () => {
    const driver = fakeDriver({
      onRequest: (op, a) => op === "probe" ? { ok: true, kind: "consent", window: "0x77" } : op === "respond" ? { ok: true, closed: true, echo: a } : { ok: true },
    });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    const result = await svc.respond({ answer: "yes", instance, approval: "agent", timeoutMs: 0 });
    expect(result).toEqual({ ok: true, clicked: "yes", decidedBy: "agent", closed: true });
    expect(driver.sent.some(line => line.includes("\"respond\"") && line.includes("0x77"))).toBe(true);
  });
  it("a card approval is reported as decided by a human", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true, closed: true }) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    expect(await svc.respond({ answer: "yes", instance, approval: "card", timeoutMs: 0 })).toMatchObject({ ok: true, decidedBy: "human" });
  });
  it("a chord approval never clicks: the key chord is not implemented, so it fails closed", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true, closed: true }) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    const before = driver.sent.length;
    expect(await svc.respond({ answer: "yes", instance, approval: "chord", timeoutMs: 1000 })).toMatchObject({ ok: false, reason: "hook-unavailable" });
    expect(driver.sent.length).toBe(before); // nothing was sent to the SYSTEM helper
  });
  it("an unknown approval value never clicks", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true, closed: true }) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    const before = driver.sent.length;
    expect(await svc.respond({ answer: "yes", instance, approval: "human" as never, timeoutMs: 0 })).toMatchObject({ ok: false });
    expect(driver.sent.length).toBe(before);
  });
  it("a decision made for another prompt instance is not clicked", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true, closed: true }) });
    const { svc } = service(driver);
    await svc.probe();
    const before = driver.sent.length;
    expect(await svc.respond({ answer: "yes", instance: "0x1@1", approval: "agent", timeoutMs: 0 })).toMatchObject({ ok: false, reason: "changed" });
    expect(driver.sent.length).toBe(before);
  });
  it("passes the program / publisher / verified text the worker read through to the probe info", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1", program: "regedit.exe", publisher: "Microsoft Windows", verified: "verified" } : { ok: true }) });
    const { svc } = service(driver);
    const probe = await svc.probe();
    expect(probe).toMatchObject({ kind: "consent" });
    if (probe.kind === "consent") {
      expect(probe.info.program).toBe("regedit.exe");
      expect(probe.info.publisher).toBe("Microsoft Windows");
      expect(probe.info.verified).toBe("verified");
    }
  });
  it("a dispose() landing while the service is still starting stops it and never commits a running service", async () => {
    let release = (): void => {};
    let entered = (): void => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const atStart = new Promise<void>(resolve => { entered = resolve; });
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true }) });
    const stop = vi.spyOn(driver, "uacServiceStop");
    // Park the start inside uacServiceStart (and never fire the worker's "ready"): the service exists but the transport is not assigned yet.
    driver.uacServiceStart = async () => { entered(); await gate; return { pid: 1, service: "OcUacSvc_deadbeefdeadbeef" }; };
    const { svc } = service(driver);
    const probing = svc.probe();
    await atStart;         // startChild() is now mid-flight, awaiting uacServiceStart
    await svc.dispose();   // dispose lands while the service is still coming up
    release();
    expect(await probing).toMatchObject({ kind: "unreachable" });
    expect(stop).toHaveBeenCalled();   // the service that was coming up is torn down, not left running
    expect(svc.helperState()).toBe("idle");
  });
  it("the same dialog keeps one instance id across probes; a new window gets a new one", async () => {
    let window = "0x1";
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window } : { ok: true }) });
    const { svc } = service(driver);
    const first = await trackedInstance(svc);
    expect(await trackedInstance(svc)).toBe(first);
    window = "0x2";
    expect(await trackedInstance(svc)).not.toBe(first);
  });
  it("hands the service start the SHA-256 of the exact source it wrote", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true }) });
    const bootstrap = vi.spyOn(driver, "uacServiceStart");
    const writeFile = vi.fn(async () => undefined);
    const svc = new WindowsUacService({ driver, dir: "C:/fake", writeFile, enabled: () => true, applicable: () => true });
    await svc.probe();
    const written = writeFile.mock.calls[0] as unknown as [string, string];
    const { createHash } = await import("node:crypto");
    expect(bootstrap.mock.calls[0][2]).toBe(createHash("sha256").update(written[1], "utf8").digest("hex"));
    expect(bootstrap.mock.calls[0][2]).toMatch(/^[0-9a-f]{64}$/);
  });
  it("kills a helper that was launched but never became usable", async () => {
    const driver = fakeDriver({ readyFails: true });
    const kill = vi.spyOn(driver, "uacServiceStop");
    const { svc, states } = service(driver);
    expect(await svc.probe()).toMatchObject({ kind: "unreachable" });
    expect(kill).toHaveBeenCalled();
    expect(states.at(-1)?.state).toBe("failed");
  });
  it("two probes at once bootstrap a single helper", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true }) });
    const bootstrap = vi.spyOn(driver, "uacServiceStart");
    const { svc } = service(driver);
    await Promise.all([svc.probe(), svc.probe()]);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });
  it("respond() without a tracked prompt reports closed, never guesses a window", async () => {
    const driver = fakeDriver();
    const { svc } = service(driver);
    expect(await svc.respond({ answer: "no", instance: "x", approval: "agent", timeoutMs: 0 })).toMatchObject({ ok: false, reason: "closed" });
    expect(driver.sent).toEqual([]);
  });
  it("respond() reports the dialog closing or changing", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: false, reason: "changed" }) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    expect(await svc.respond({ answer: "no", instance, approval: "agent", timeoutMs: 0 })).toMatchObject({ ok: false, reason: "changed" });
  });
  it("respond() is cancellable", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : undefined) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    const ac = new AbortController();
    const pending = svc.respond({ answer: "yes", instance, approval: "card", timeoutMs: 60_000 }, ac.signal);
    ac.abort();
    expect(await pending).toEqual({ ok: false, reason: "cancelled", message: "stopped" });
  });
  it("check() never starts the helper", async () => {
    const driver = fakeDriver();
    const bootstrap = vi.spyOn(driver, "uacServiceStart");
    const { svc } = service(driver);
    expect((await svc.check()).ok).toBe(true);
    expect((await service(driver, { applicable: false }).svc.check()).ok).toBe(false);
    expect(bootstrap).not.toHaveBeenCalled();
  });
  it("dispose() kills the helper and forgets the tracked prompt", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : { ok: true }) });
    const kill = vi.spyOn(driver, "uacServiceStop");
    const { svc } = service(driver);
    await svc.probe();
    await svc.dispose();
    expect(kill).toHaveBeenCalledTimes(1);
    expect(svc.helperState()).toBe("idle");
    expect(await svc.respond({ answer: "no", instance: "x", approval: "agent", timeoutMs: 0 })).toMatchObject({ ok: false, reason: "closed" });
  });
  it("the child exiting on its own rejects anything still waiting", async () => {
    const driver = fakeDriver({ onRequest: op => (op === "probe" ? { ok: true, kind: "consent", window: "0x1" } : undefined) });
    const { svc } = service(driver);
    const instance = await trackedInstance(svc);
    const pending = svc.respond({ answer: "no", instance, approval: "agent", timeoutMs: 0 });
    driver.fireExit();
    const result = await pending;
    expect(result.ok).toBe(false);
  });
});

describe("SYSTEM service source guards (static checks on the generated sources; nothing is compiled or run)", () => {
  it("the elevated helper verifies the worker source hash and locks the exe before creating the service", async () => {
    const { HELPER_CSHARP } = await import("./windowsHelper");
    expect(HELPER_CSHARP).toContain("FileShare.Read");      // the source is locked across the hash and the exe until the service is deleted
    expect(HELPER_CSHARP).toContain("SHA256.Create()");
    expect(HELPER_CSHARP).toContain("refusing to run it");  // a modified source is never compiled
  });
  it("the elevated helper drives the SCM and the DACL'd pipe, never a duplicated token", async () => {
    const { HELPER_CSHARP } = await import("./windowsHelper");
    expect(HELPER_CSHARP).toContain("OpenSCManager");
    expect(HELPER_CSHARP).toContain("CreateService");
    expect(HELPER_CSHARP).toContain("DeleteService");
    expect(HELPER_CSHARP).toContain("OcUacSvc_");                       // the transient-service name prefix (sweep key)
    expect(HELPER_CSHARP).toContain("D:(A;;GA;;;SY)(A;;GA;;;BA)");      // SYSTEM + Administrators only on the pipe
    expect(HELPER_CSHARP).not.toMatch(/CreateProcessWithTokenW|DuplicateTokenEx/); // the old token-dup path is gone
  });
  it("compiles the SYSTEM service binary into a fresh admin-only directory, never the (portable) data root", async () => {
    const { HELPER_CSHARP } = await import("./windowsHelper");
    expect(HELPER_CSHARP).toContain("CreateDirectory");                 // a dedicated working dir is created...
    expect(HELPER_CSHARP).toContain("D:P(A;;FA;;;SY)(A;;FA;;;BA)");      // ...with a PROTECTED DACL: SYSTEM + Administrators full control only
    expect(HELPER_CSHARP).toContain("OcUac-");                          // its random name prefix, swept on crash
    expect(HELPER_CSHARP).not.toContain("Path.GetDirectoryName(source)"); // the exe is never hosted next to the (possibly world-writable) source
  });
  it("the crash sweep pages through every service instead of only the first bufferful", async () => {
    const { HELPER_CSHARP } = await import("./windowsHelper");
    expect(HELPER_CSHARP).toContain("ERROR_MORE_DATA");                 // continues on a too-small buffer...
    expect(HELPER_CSHARP).toMatch(/resume == 0/);                       // ...until the resume handle is exhausted
  });
  it("the worker source is a LocalSystem service + a Winlogon worker chosen by argv, and only ever sends Alt+Y / Alt+N or a verified click", async () => {
    const { UAC_HELPER_CSHARP, uacServiceSource, uacServiceDigest } = await import("./uacHelper");
    expect(UAC_HELPER_CSHARP).toContain("Accelerator(");
    expect(UAC_HELPER_CSHARP).toContain("credential");
    expect(UAC_HELPER_CSHARP).toContain("ServiceBase");                 // the SCM entrypoint
    expect(UAC_HELPER_CSHARP).toContain("CreateProcessAsUser");         // the service drops the worker into the console session (no token theft)
    expect(UAC_HELPER_CSHARP).toMatch(/role == "worker"/);              // argv role dispatch
    expect(UAC_HELPER_CSHARP).toMatch(/role == "service"/);
    expect(UAC_HELPER_CSHARP).not.toMatch(/KEYEVENTF_UNICODE|SendKeys/);
    expect(uacServiceSource()).toContain(UAC_HELPER_CSHARP.trim().slice(0, 40));
    expect(uacServiceDigest()).toMatch(/^[0-9a-f]{64}$/);
  });
  it("the worker reads the handshake secret from the request args and preserves a respond refusal's ok:false", async () => {
    const { UAC_HELPER_CSHARP } = await import("./uacHelper");
    expect(UAC_HELPER_CSHARP).toContain("S(a, \"secret\")");             // the secret is a.secret, matching how the host serializes requests
    expect(UAC_HELPER_CSHARP).not.toContain("S(m, \"secret\")");         // the old top-level read (which never matched) is gone
    expect(UAC_HELPER_CSHARP).toContain("!body.ContainsKey(\"ok\")");    // a respond refusal's ok:false is not clobbered to true
  });
  it("the worker captures only the consent dialog (plus an 8 px margin, clamped to the screen), never the whole secure desktop", async () => {
    const { UAC_HELPER_CSHARP } = await import("./uacHelper");
    const start = UAC_HELPER_CSHARP.indexOf('case "capture": {');
    const capture = UAC_HELPER_CSHARP.slice(start, UAC_HELPER_CSHARP.indexOf('case "respond": {', start));
    expect(start).toBeGreaterThan(0);
    // the dialog's own rectangle comes from the same classification the click is validated against, and anything else is not captured
    expect(capture).toContain("Classify(desktop)");
    expect(capture).toMatch(/!= "consent"\) return D\("ok", false/);
    // dialog rectangle +/- 8 px, clamped to the virtual screen
    expect(capture).toContain("Math.Max(vx, dx - 8)");
    expect(capture).toContain("Math.Max(vy, dy - 8)");
    expect(capture).toContain("Math.Min(vx + vw, dx + dw + 8) - sx");
    expect(capture).toContain("Math.Min(vy + vh, dy + dh + 8) - sy");
    // only that rectangle is copied, and its (scaled) size is what comes back
    expect(capture).toContain("BitBlt(dst, 0, 0, sw, sh, src, sx, sy,");
    expect(capture).not.toMatch(/sw = GetSystemMetrics\(78\)/);
    expect(capture).toMatch(/"w", ow, "h", oh/);
  });
  it("the worker reads the program and publisher the consent dialog displays", async () => {
    const { UAC_HELPER_CSHARP } = await import("./uacHelper");
    expect(UAC_HELPER_CSHARP).toContain("ConsentDetails");               // so the protected/denied-program guard is not blind
    expect(UAC_HELPER_CSHARP).toMatch(/"program"/);
    expect(UAC_HELPER_CSHARP).toMatch(/"publisher"/);
  });
});
