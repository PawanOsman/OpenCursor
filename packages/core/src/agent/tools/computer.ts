/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The Computer tool: validation, policy, limits and result formatting around the narrow ComputerHost
// interface (agent/computer/types.ts). It never imports Electron; the desktop app registers the host.
//
// Speed model: actions return as soon as the input was sent (no fixed settle pause); the model decides when to wait
// (`wait`, `wait{until}`, `settle_ms`) and can chain steps in one `batch` call. The automatic screenshot follows the
// `autoScreenshot` setting (off / only when the screen changed / always). Models that act before taking a screenshot are
// served leniently (agent/computer/blind.ts) with a note on the result.
import { defineTool, type ToolContext, type ToolResult } from "./types";
import { currentExecutionProfile } from "../execution";
import { getComputerHost } from "../computer/registry";
import { parseKeys, parseModifiers } from "../computer/keys";
import { checkPoint } from "../computer/coords";
import { BLIND_REGION_NOTE, blindPointNote, leniencyPoint, lenientRegion, resolveBlindPoints } from "../computer/blind";
import { actionKind, appKey, chordPolicy, decideComputerAction, effectiveLimits, isFullAccess, isObserveAction, matchesAny, permissionDeniedReason, permissionFor, protectedApps } from "../computer/policy";
import { resolveSharedDisplays } from "../computer/displayScope";
import { describeComputerAction } from "../../shared/computerPresentation";
import { checkLimits, endComputerRun, getComputerRun, recordAction, type ComputerRunState } from "../computer/runState";
import { auditSummary, describeDisplays, describeScreen, describeTarget, describeWindowList, pastLabel } from "../computer/format";
import {
  COMPUTER_ACTIONS, COMPUTER_LIMITS, ComputerError,
  type ComputerAction, type ComputerAuditEntry, type ComputerCapture, type ComputerConsentRequest, type ComputerHost, type ComputerInputOp, type ComputerPoint,
  type ComputerRunOptions, type ComputerTarget, type ComputerUacInfo, type ComputerUacProbe, type ComputerUacRespondResult, type ComputerToolInput, type ComputerUseConfig, type ComputerView,
} from "../computer/types";
import { UAC_HUMAN_TIMEOUT_MS, UAC_SCREENSHOT_NOTE, describeUacInfo, uacAuditDetail } from "../computer/uac";
import { baseRequest, ensureView, sameViewRequest, sigKey, sleep, waitForScreen } from "./computerViews";
import { runBatch } from "./computerBatch";

const STATUS_TTL_MS = 10_000;
const DEFAULT_TYPE_DELAY_MS = 4;
const DEFAULT_DRAG_MS = 400;
const INSTANT_DRAG_MS = 150;
const WAIT_SLICE_MS = 5000;
const DEFAULT_UNTIL_TIMEOUT_MS = 5000;
const MAX_SETTLE_MS = 10_000;

const fail = (message: string): ToolResult => ({ output: message.startsWith("error:") ? message : `error: ${message}`, outcome: { status: "failed" } });

const num = (value: unknown, name: string, [min, max]: readonly [number, number] | readonly number[], fallback: number): number => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ComputerError("BAD_ARGUMENT", `error: ${name} must be a number`);
  return Math.min(max, Math.max(min, value));
};

/** Display names accepted as app names for open_application: an installed-app name, never a path or a command line. */
export function validAppName(name: unknown): string {
  if (typeof name !== "string" || !name.trim()) throw new ComputerError("BAD_ARGUMENT", "error: app (the application name) is required");
  const value = name.trim();
  if (value.length > 200 || /[\\/:*?"<>|\u0000-\u001f]/.test(value) || value.startsWith("-") || value.includes("..")) {
    throw new ComputerError("BAD_ARGUMENT", "error: app must be an installed application name such as \"Notepad\" (no paths, arguments or commands)");
  }
  return value;
}

/** What the executor will do, after per-action validation (no host calls yet). */
export interface Plan {
  action: ComputerAction;
  kind: ReturnType<typeof actionKind>;
  coordinate?: ComputerPoint;
  start?: ComputerPoint;
  text?: string;
  keys?: string[];
  modifiers?: string[];
  closesWindow?: boolean;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  seconds?: number;
  /** wait: return when the screen changed / stopped changing. */
  until?: "change" | "stable";
  timeoutMs?: number;
  /** Pause after this action before any automatic screenshot, ms. */
  settleMs?: number;
  region?: [number, number, number, number];
  /** The region as the model gave it; bound to the view (leniently) before the action runs. */
  rawRegion?: unknown;
  display?: string;
  window?: string;
  app?: string;
  /** uac_respond: the answer. */
  answer?: "yes" | "no";
  /** uac_respond, unattended fleet: this answer was forced to No by the policy (protected program / uncaused prompt); recorded in the audit note. */
  autoNoNote?: "protected" | "no-causality";
  /** The action needs a coordinate space (a view) before it can run. */
  needsView: boolean;
  /** No screenshot had been shown to the model when this action was bound to a view. */
  blind?: boolean;
  /** Notes appended to the result text (blind / clamped coordinates). */
  notes: string[];
}

const CLICKS = ["left_click", "right_click", "middle_click", "double_click", "triple_click"];

/** Find a window by exact id, then by a loosely written id (case, brackets, no 0x), then by title or app text. */
export function resolveWindow<T extends { id: string; title: string; app: string; minimized?: boolean }>(windows: readonly T[], query: string): T | undefined {
  const q = query.trim().replace(/^\[|\]$/g, "").trim();
  const exact = windows.find(w => w.id === q) ?? windows.find(w => w.id.toLowerCase() === q.toLowerCase());
  if (exact) return exact;
  if (/^(?:0x)?[0-9a-f]+$/i.test(q)) {
    const bare = (id: string) => id.replace(/^0x/i, "").toLowerCase().replace(/^0+/, "");
    const byId = windows.find(w => bare(w.id) === bare(q));
    if (byId) return byId;
  }
  const needle = q.toLowerCase();
  if (!needle) return undefined;
  const matches = windows.filter(w => w.title.toLowerCase().includes(needle) || w.app.toLowerCase().includes(needle));
  return matches.find(w => !w.minimized) ?? matches[0];
}

/** Per-action argument rules (SPEC2 B3). Throws ComputerError(BAD_ARGUMENT) with an `error:` message. Coordinates are bound to a view later (bindPlan). */
export function planAction(input: any, settings: ComputerUseConfig, _state?: ComputerRunState): Plan {
  const action = input?.action as ComputerAction;
  if (!(COMPUTER_ACTIONS as readonly string[]).includes(action)) {
    throw new ComputerError("BAD_ARGUMENT", `error: unknown action "${String(input?.action).slice(0, 40)}". Valid actions: ${COMPUTER_ACTIONS.join(", ")}, batch`);
  }
  const plan: Plan = { action, kind: actionKind(action), needsView: false, notes: [] };
  const text = input.text;
  if (text !== undefined && typeof text !== "string") throw new ComputerError("BAD_ARGUMENT", "error: text must be a string");
  const limits = effectiveLimits(settings);
  const textCap = action === "type" ? limits.typeChars : action === "write_clipboard" ? Math.min(limits.clipboardChars, Math.max(COMPUTER_LIMITS.typeChars, limits.typeChars)) : Math.max(COMPUTER_LIMITS.typeChars, limits.typeChars);
  if (typeof text === "string" && text.length > textCap) throw new ComputerError("BAD_ARGUMENT", `error: text is longer than ${textCap} characters (limited to ${textCap}); ${action === "type" ? "type it in parts" : "use shorter text"}`);
  const needPoint = (value: unknown, name: string) => {
    if (value === undefined) throw new ComputerError("BAD_ARGUMENT", `error: ${name} is required for ${action}`);
    return leniencyPoint(value, name);
  };
  if (input.settle_ms !== undefined) plan.settleMs = Math.round(num(input.settle_ms, "settle_ms", [0, MAX_SETTLE_MS], 0));
  const durationSeconds = (): number | undefined => {
    if (input.duration_ms !== undefined) return num(input.duration_ms, "duration_ms", [0, Number.MAX_SAFE_INTEGER], 0) / 1000;
    if (input.duration !== undefined) return num(input.duration, "duration", [0, Number.MAX_SAFE_INTEGER], 0);
    return undefined;
  };
  switch (action) {
    case "screenshot": {
      if (input.region !== undefined) { plan.rawRegion = input.region; plan.needsView = true; }
      if (input.display !== undefined) { if (typeof input.display !== "string" || input.display.length > 64) throw new ComputerError("BAD_ARGUMENT", "error: display must be a short string"); plan.display = input.display; }
      // Weaker models mix these arguments up: repair them instead of rejecting, and say what was done.
      if (input.window !== undefined) {
        const raw = typeof input.window === "number" ? String(input.window) : input.window;
        if (typeof raw === "string" && raw.trim() && raw.length <= 200) plan.window = raw.trim();
        else plan.notes.push("(window was ignored: pass an id from list_windows, for example \"0x1a2b3c\", or a part of the window title)");
      }
      if (plan.rawRegion !== undefined && (plan.window || plan.display)) {
        plan.notes.push(`(region was ignored because display / window was given: region refers to the latest full screenshot, so use it on its own. Showing the requested ${plan.window ? "window" : "display"} instead; take a region screenshot afterwards if you still need a closer look)`);
        plan.rawRegion = undefined;
        plan.needsView = false;
      }
      if (plan.window && plan.display) {
        plan.notes.push("(display was ignored because window was given: use one of them)");
        plan.display = undefined;
      }
      break;
    }
    case "zoom": {
      if (input.region === undefined) throw new ComputerError("BAD_ARGUMENT", "error: region [x0, y0, x1, y1] is required for zoom");
      plan.rawRegion = input.region;
      plan.needsView = true;
      break;
    }
    case "cursor_position": plan.needsView = true; break;
    case "mouse_move": plan.coordinate = needPoint(input.coordinate, "coordinate"); break;
    case "left_click_drag": {
      plan.start = needPoint(input.start_coordinate, "start_coordinate");
      plan.coordinate = needPoint(input.coordinate, "coordinate");
      break;
    }
    case "left_mouse_down": case "left_mouse_up": {
      if (input.coordinate !== undefined) plan.coordinate = leniencyPoint(input.coordinate, "coordinate");
      break;
    }
    case "scroll": {
      if (input.coordinate !== undefined) plan.coordinate = leniencyPoint(input.coordinate, "coordinate");
      const dir = input.scroll_direction ?? "down";
      if (!["up", "down", "left", "right"].includes(dir)) throw new ComputerError("BAD_ARGUMENT", "error: scroll_direction must be up, down, left or right");
      plan.direction = dir;
      const amount = input.scroll_amount ?? 3;
      if (typeof amount !== "number" || !Number.isFinite(amount)) throw new ComputerError("BAD_ARGUMENT", "error: scroll_amount must be a number");
      plan.amount = Math.round(Math.min(limits.scrollTicks, Math.max(COMPUTER_LIMITS.scrollTicks[0], amount)));
      break;
    }
    case "type": {
      if (typeof text !== "string" || text.length === 0) throw new ComputerError("BAD_ARGUMENT", "error: text is required for type");
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new ComputerError("BAD_ARGUMENT", "error: text contains control characters; use key for special keys");
      plan.text = text;
      break;
    }
    case "key": case "hold_key": {
      const chord = parseKeys(text, settings.emergencyShortcut, chordPolicy(settings));
      plan.keys = chord.keys;
      plan.closesWindow = chord.closesWindow;
      if (action === "hold_key") plan.seconds = num(durationSeconds(), "duration", [COMPUTER_LIMITS.holdSeconds[0], limits.holdSeconds], Math.min(1, limits.holdSeconds));
      break;
    }
    case "wait": {
      const until = input.until;
      if (until !== undefined && until !== "change" && until !== "stable") throw new ComputerError("BAD_ARGUMENT", "error: until must be \"change\" or \"stable\"");
      plan.seconds = num(durationSeconds(), "duration", [0.01, limits.waitSeconds], Math.min(1, limits.waitSeconds));
      if (until) {
        plan.until = until;
        plan.timeoutMs = Math.round(num(input.timeout_ms, "timeout_ms", [50, limits.waitSeconds * 1000], Math.min(DEFAULT_UNTIL_TIMEOUT_MS, limits.waitSeconds * 1000)));
      }
      break;
    }
    case "focus_window": {
      const raw = typeof input.window === "number" ? String(input.window) : input.window ?? input.title ?? input.app;
      if (typeof raw !== "string" || !raw.trim() || raw.length > 200) throw new ComputerError("BAD_ARGUMENT", "error: window (an id from list_windows, or a part of the window title) is required for focus_window");
      plan.window = raw.trim();
      break;
    }
    case "open_application": plan.app = validAppName(input.app); break;
    case "uac_respond": {
      const answer = typeof input.answer === "string" ? input.answer.trim().toLowerCase() : input.answer;
      if (answer !== "yes" && answer !== "no") throw new ComputerError("BAD_ARGUMENT", "error: answer must be \"yes\" or \"no\" for uac_respond (no coordinates, text or keys: this is the only way to answer a UAC prompt)");
      plan.answer = answer;
      break;
    }
    case "write_clipboard": {
      if (typeof text !== "string") throw new ComputerError("BAD_ARGUMENT", "error: text is required for write_clipboard");
      plan.text = text;
      break;
    }
    default: break;
  }
  if (CLICKS.includes(action)) {
    plan.coordinate = needPoint(input.coordinate, "coordinate");
    plan.modifiers = parseModifiers(text);
  }
  if (plan.kind === "pointer") plan.needsView = true;
  return plan;
}

/**
 * Binds the plan's coordinates and region to the view. A view the model has seen is strict (a wrong point is an error with a reference);
 * a view the model has NOT seen is lenient (image pixels, else physical pixels, else clamped) and the result carries a note.
 */
export function bindPlan(plan: Plan, view: ComputerView, seen: boolean): void {
  plan.blind = !seen;
  const points = [plan.start, plan.coordinate].filter((p): p is ComputerPoint => !!p);
  if (points.length) {
    if (seen) {
      if (plan.start) plan.start = checkPoint(view, plan.start, "start_coordinate");
      if (plan.coordinate) plan.coordinate = checkPoint(view, plan.coordinate);
    } else {
      const resolved = resolveBlindPoints(view, points);
      let i = 0;
      if (plan.start) plan.start = resolved.points[i++];
      if (plan.coordinate) plan.coordinate = resolved.points[i++];
      plan.notes.push(blindPointNote(view), ...resolved.notes);
    }
  }
  if (plan.rawRegion !== undefined) {
    const { region, notes } = lenientRegion(view, plan.rawRegion, { blind: !seen });
    plan.region = region;
    if (!seen) plan.notes.push(BLIND_REGION_NOTE);
    for (const note of notes) plan.notes.push(`(${note})`);
  }
}

const BUTTON: Partial<Record<ComputerAction, { button: "left" | "right" | "middle"; count: 1 | 2 | 3 }>> = {
  left_click: { button: "left", count: 1 }, right_click: { button: "right", count: 1 }, middle_click: { button: "middle", count: 1 },
  double_click: { button: "left", count: 2 }, triple_click: { button: "left", count: 3 },
};

function buildOp(plan: Plan, view: ComputerView | undefined, settings: ComputerUseConfig): ComputerInputOp | undefined {
  const viewId = view?.viewId;
  const click = BUTTON[plan.action];
  if (click) return { kind: "click", at: plan.coordinate, viewId, button: click.button, count: click.count, modifiers: plan.modifiers ?? [] };
  switch (plan.action) {
    case "mouse_move": return { kind: "move", to: plan.coordinate!, viewId: viewId! };
    case "left_mouse_down": return { kind: "down", at: plan.coordinate, viewId: plan.coordinate ? viewId : undefined, button: "left" };
    case "left_mouse_up": return { kind: "up", at: plan.coordinate, viewId: plan.coordinate ? viewId : undefined, button: "left" };
    case "left_click_drag": return { kind: "drag", from: plan.start!, to: plan.coordinate!, viewId: viewId!, button: "left", durationMs: settings.pointerMotion === "smooth" ? DEFAULT_DRAG_MS : INSTANT_DRAG_MS };
    case "scroll": {
      const n = plan.amount ?? 3;
      const dx = plan.direction === "left" ? -n : plan.direction === "right" ? n : 0;
      const dy = plan.direction === "up" ? -n : plan.direction === "down" ? n : 0;
      return { kind: "scroll", at: plan.coordinate, viewId: plan.coordinate ? viewId : undefined, dx, dy };
    }
    case "type": return { kind: "type", text: plan.text!, delayMs: DEFAULT_TYPE_DELAY_MS };
    case "key": return { kind: "key", keys: plan.keys! };
    case "hold_key": return { kind: "hold", keys: plan.keys!, durationMs: Math.round((plan.seconds ?? 1) * 1000) };
    default: return undefined;
  }
}

const errorText = (error: unknown): string => {
  if (error instanceof ComputerError) {
    const body = error.message.replace(/^error:\s*/i, "");
    if (error.code === "STOPPED") return "error: stopped by the user; do not continue the computer task";
    if (error.code === "BAD_VIEW") return `error: ${body}${/screenshot/i.test(body) ? "" : "; take a new screenshot and use its coordinates"}`;
    if (error.code === "TIMEOUT") return `error: the computer did not respond in time (${body})`;
    return `error: ${body}`;
  }
  return `error: ${error instanceof Error ? error.message : String(error)}`;
};

/** The window list in screenshot text is the list_windows action's information: shown only when that action is allowed. */
const screenText = (capture: ComputerCapture, settings: ComputerUseConfig, blocked: readonly string[]): string =>
  describeScreen(capture, blocked, { windows: permissionFor(settings, "list_windows") === "allow" });

interface Outcome { text: string; capture?: ComputerCapture; captureError?: string; label: string; target?: ComputerTarget; unchanged?: boolean; notes?: string[]; auditDetail?: string; approval?: ComputerAuditEntry["approval"] }

/** A UAC answer nobody approved in time: audited as "denied" and reported to the model as "not allowed". */
class UacDenied extends Error {}

/** Per-step options of runOne (used by batch). */
export interface StepOptions {
  /** No automatic screenshot after this step (a batch attaches one after its last step). */
  suppressAuto?: boolean;
  /** Prefix of the audit summary, e.g. "[batch 2/4] ". */
  auditPrefix?: string;
  /** The returned image counts as shown to the model (default true). A batch sets this itself, for the one image it returns. */
  markSeen?: boolean;
}

/** Entry point; exported for tests. Never throws. */
export async function runComputer(raw: any, abortSignal: AbortSignal | undefined, ctx?: ToolContext): Promise<ToolResult> {
  if (raw?.action === "batch") return runBatch(raw, abortSignal, ctx, runOne);
  return runOne(raw, abortSignal, ctx, {});
}

export async function runOne(raw: any, abortSignal: AbortSignal | undefined, ctx: ToolContext | undefined, step: StepOptions): Promise<ToolResult> {
  const startedAt = Date.now();
  const opts = ctx?.computer;
  const host = getComputerHost();
  if (!opts || !host) return fail("Computer use is not available here; it only exists in OpenCursor Desktop when enabled in Settings > Computer use");
  if (currentExecutionProfile().kind === "container") return fail("Computer use is not available in container execution mode");
  let settings = opts.getSettings();
  if (!settings.enabled) return fail("Computer use is turned off in Settings > Computer use");

  const state = getComputerRun(opts.runKey);
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (abortSignal?.aborted) return fail("cancelled before the computer action ran");
  abortSignal?.addEventListener("abort", onAbort, { once: true });
  state.abort = ac;

  let approval: ComputerAuditEntry["approval"] = isFullAccess(settings) ? "full" : settings.approval === "auto" ? "policy" : (!isObserveAction(raw?.action) && settings.approval === "ask" ? "card" : "none");
  let primary: ComputerTarget | undefined;
  let plan: Plan | undefined;
  /** The host refused typing for a password-like field: the audit entry never carries the text, whatever logTypedText says. */
  let redact = false;
  const audit = (result: ComputerAuditEntry["result"], detail?: string) => {
    // The audit log is a setting, except under Full access where it is always kept.
    if (!settings.auditLog && !isFullAccess(settings)) return;
    try {
      host.audit.append({
        at: Date.now(), convId: opts.runKey, action: (plan?.action ?? "screenshot") as ComputerAction,
        summary: `${step.auditPrefix ?? ""}${auditSummary(plan ? { ...raw, action: plan.action } : { action: "screenshot" }, settings.logTypedText, !!primary?.passwordField || redact)}`,
        app: primary?.app, title: primary?.title?.slice(0, 120), result, detail: detail?.slice(0, 300), durationMs: Date.now() - startedAt, approval,
      });
    } catch { /* the audit log must never break an action */ }
  };
  const rulesFrom = (): string | undefined => opts.customRules?.() ? "this session's Custom rules" : undefined;
  const denyResult = (reason: string): ToolResult => { audit("denied", reason); return fail(`not allowed: ${reason}`); };

  try {
    try {
      plan = planAction(raw, settings, state);
    } catch (error) { audit("error", errorText(error)); return fail(errorText(error)); }
    const p = plan;

    // A denied permission is final (and cheap): refuse before any host call. The resolver judges it again with everything else.
    if (permissionFor(settings, p.action) === "deny") return denyResult(permissionDeniedReason(p.action, rulesFrom()));

    // Host availability (cached): unavailable or elevated hosts refuse everything.
    let status = state.status && Date.now() - state.status.at < STATUS_TTL_MS && state.host === host ? state.status.value : undefined;
    if (!status) {
      try { status = await host.status(); state.status = { at: Date.now(), value: status }; state.host = host; }
      catch (error) { return fail(errorText(error)); }
    }

    // A previous emergency stop ends the run: nothing else may execute in it.
    if (state.emergencyStopped || (state.handle && host.stopped)) return fail("stopped by the user; do not continue the computer task");

    // Rate and run limits are bypassed by Full access.
    const limit = isFullAccess(settings) ? undefined : checkLimits(state, settings);
    if (limit) { audit("denied", limit); return fail(limit); }

    // Actions that need coordinates work even if the model has not taken a screenshot yet: open an implicit view (no pixels), then bind the
    // coordinates leniently (blind) or strictly (a screenshot was shown). Policy below still judges the window under the final point.
    if (status.available && p.needsView) {
      try {
        // An earlier run's emergency stop stays latched in the host until the next begin(). This run has not begun yet, so begin now:
        // otherwise its first click or zoom would fail as "stopped" on the implicit screenshot below.
        if (!state.handle && host.stopped) {
          host.applySettings(settings, opts.runKey);
          state.handle = host.begin(opts.runKey, "OpenCursor is controlling your computer");
        }
        const view = await ensureView(host, settings, state, ac.signal);
        bindPlan(p, view, state.viewSeen === true);
      } catch (error) { audit("error", errorText(error)); return fail(errorText(error)); }
    }

    // Gather the windows this action touches for the policy.
    let targets: Array<ComputerTarget | undefined> = [];
    let refusal: string | undefined;
    let uacProbe: ComputerUacProbe | undefined;
    let uacHuman: ComputerConsentRequest | undefined;
    const gather = async (): Promise<void> => {
      targets = await gatherTargets(host, p, state);
      if (p.action === "uac_respond") uacProbe = host.uacProbe ? await host.uacProbe() : undefined;
      if (p.action === "focus_window" || (p.action === "screenshot" && p.window)) {
        const all = await host.windows();
        const found = resolveWindow(all, p.window!);
        if (!found && p.action === "screenshot") {
          // Not fatal for a screenshot: show the screen and tell the model how to target a window next time.
          p.notes.push(`(window "${String(p.window).slice(0, 60)}" was not found, so this is a screenshot of the screen instead. Call list_windows and use an exact id)`);
          p.window = undefined;
        } else if (!found) {
          const hints = all.slice(0, 8).map(w => `${w.id} ${w.title.slice(0, 50)} (${w.app})`).join("; ");
          throw new ComputerError("NOT_FOUND", `error: window ${p.window} was not found; use an id from list_windows. Open windows: ${hints || "none"}`);
        } else p.window = found.id;
      }
      if (p.action === "focus_window" || (p.action === "screenshot" && p.window)) {
        const window = (await host.windows()).find(w => w.id === p.window)!;
        if (!window) throw new ComputerError("NOT_FOUND", `error: window ${p.window} was not found; call list_windows for current ids`);
        if (p.action === "focus_window") targets = [{ app: window.app, ...(window.path !== undefined ? { path: window.path } : {}), title: window.title, pid: window.pid, windowId: window.id, elevated: window.elevated, isSelf: window.isSelf }];
        else if (!isFullAccess(settings) && matchesAny([...settings.blockedApps, ...settings.deniedApps], window)) refusal = `${describeTarget(window)} is protected and cannot be captured`;
      }
      primary = targets.find(Boolean);
    };
    try { await gather(); } catch (error) { audit("error", errorText(error)); return fail(errorText(error)); }
    if (refusal) return denyResult(refusal);

    const uacInput = () => p.action === "uac_respond"
      ? { answer: p.answer, probe: uacProbe, lastInputAt: state.lastInputAt, autoYes: state.uacAutoYes, answered: state.uacAnswered, now: Date.now() }
      : undefined;

    // Policy, with up to a few consent rounds (session, each new app, the action's own "ask").
    let askGranted = false;
    for (let round = 0; ; round++) {
      let decision = decideComputerAction({
        settings, action: p.action, targets, hostAvailable: status.available, hostElevated: status.elevated,
        state: { sessionConsent: state.sessionConsent, consentedApps: state.consentedApps }, closesWindow: p.closesWindow, askGranted, rulesFrom: rulesFrom(),
        uacPrompts: settings.uacPrompts, uac: uacInput(),
      });
      // Unattended fleet (SPEC8b §5.2): a protected program or an uncaused prompt is not refused back to a human that is not there; it is
      // turned into an audited auto-No so an unattended run keeps moving. The re-decision with answer "no" yields an "agent-no" allow.
      if (p.action === "uac_respond" && settings.uacUnattended && decision.kind === "deny" && (decision.code === "protected" || decision.code === "no-causality")) {
        p.autoNoNote = decision.code;
        p.answer = "no";
        decision = decideComputerAction({
          settings, action: p.action, targets, hostAvailable: status.available, hostElevated: status.elevated,
          state: { sessionConsent: state.sessionConsent, consentedApps: state.consentedApps }, closesWindow: p.closesWindow, askGranted, rulesFrom: rulesFrom(),
          uacPrompts: settings.uacPrompts, uac: uacInput(),
        });
      }
      if (decision.kind === "deny") return denyResult(decision.reason);
      // A UAC Yes that needs a human is not a normal consent round: the real prompt hides OpenCursor's window, so the wait races a physical key chord against the card.
      if (decision.kind === "consent" && p.action === "uac_respond") { uacHuman = decision.request; approval = "human"; break; }
      if (decision.kind === "allow") {
        if (p.action === "uac_respond" && (decision.approval === "agent" || decision.approval === "agent-no")) approval = decision.approval;
        // A consent round can take minutes: settings and the window under the input may have changed meanwhile. Judge again, without prompting.
        if (round > 0) {
          settings = opts.getSettings();
          if (!settings.enabled) return denyResult("computer use was turned off while waiting for approval");
          try { await gather(); } catch (error) { audit("error", errorText(error)); return fail(errorText(error)); }
          if (refusal) return denyResult(refusal);
          const again = decideComputerAction({
            settings, action: p.action, targets, hostAvailable: status.available, hostElevated: status.elevated,
            state: { sessionConsent: state.sessionConsent, consentedApps: state.consentedApps }, closesWindow: p.closesWindow, askGranted, rulesFrom: rulesFrom(),
            uacPrompts: settings.uacPrompts, uac: uacInput(),
          });
          if (again.kind === "deny") return denyResult(again.reason);
          if (again.kind === "consent") return denyResult("the situation changed while waiting for approval; try again");
        }
        break;
      }
      if (round >= 4) return denyResult("too many consent prompts");
      approval = "consent";
      if (decision.request.kind === "action") decision.request.detail = `Allow ${describeComputerAction(raw)}${primary ? ` in ${describeTarget(primary)}` : ""}? This action is set to ask first in Settings > Computer use.`;
      let answer;
      try { answer = await opts.requestConsent(decision.request, ac.signal); }
      catch { if (ac.signal.aborted) return fail("cancelled"); answer = "deny" as const; }
      if (ac.signal.aborted) return fail("cancelled");
      if (answer === "deny") return denyResult(decision.request.kind === "session" ? "the user did not allow screen access for this chat" : decision.request.kind === "action" ? `the user did not allow the "${p.action}" action` : `the user did not allow control of ${decision.request.app || "this app"}`);
      if (decision.request.kind === "session") state.sessionConsent = true;
      else if (decision.request.kind === "action") { askGranted = true; if (p.action === "screenshot") state.screenshotGranted = true; }
      else state.consentedApps.add(appKey({ app: decision.request.app }));
    }

    // The application that really opened (the host resolves names) is judged by the same policy before it is controlled.
    const judgeOpened = (target: ComputerTarget): string | undefined => {
      const decision = decideComputerAction({ settings, action: "focus_window", targets: [target], hostAvailable: true, hostElevated: false, state: { sessionConsent: true, consentedApps: new Set() }, askGranted: true, ignorePermission: true });
      return decision.kind === "deny" ? decision.reason : undefined;
    };

    // Take control (indicator, emergency shortcut, serialisation). The host keeps the session of this run alive between actions
    // (begin() is cheap for the same run), and re-creates it when its dead-run guard ended an idle one during a long pause.
    try {
      // The host judges protected apps, password fields, chords, limits and the Full-access look with THIS run's settings (a session at "Ask" must not inherit a global "Full access").
      host.applySettings(settings, opts.runKey);
      state.handle = host.begin(opts.runKey, "OpenCursor is controlling your computer");
      state.stopListener ??= host.onEmergencyStop(reason => {
        state.emergencyStopped = reason;
        state.abort?.abort();
        try { opts.stopRun(reason); } catch { /* ignore */ }
      });
    } catch (error) { audit("error", errorText(error)); return fail(errorText(error)); }
    recordAction(state);
    // Not "launch": an app the agent starts can itself raise the prompt, which would make the causality guard satisfy itself.
    if (p.kind === "pointer" || p.kind === "keyboard") state.lastInputAt = Date.now();
    state.handle.activity(pastLabel(raw));

    let outcome: Outcome;
    try {
      outcome = p.action === "uac_respond"
        ? await executeUac(host, p, settings, state, opts, ac.signal, uacProbe, uacHuman, step)
        : await execute(host, p, raw as ComputerToolInput, settings, state, ac.signal, judgeOpened, step);
    } catch (error) {
      if (error instanceof UacDenied) return denyResult(error.message);
      try { await host.releaseAll(); } catch { /* best effort */ }
      const stopped = (error instanceof ComputerError && error.code === "STOPPED") || ac.signal.aborted || !!state.emergencyStopped;
      if (error instanceof ComputerError && error.code === "BAD_VIEW") { state.view = undefined; state.viewSeen = false; }
      const text = stopped ? "error: stopped by the user; do not continue the computer task" : errorText(error);
      if (error instanceof ComputerError && error.code === "BLOCKED" && p.kind === "keyboard") redact = true;
      audit(stopped ? "stopped" : "error", text);
      return fail(text);
    }

    if (outcome.target) primary = outcome.target;
    outcome.notes = p.notes;
    if (outcome.approval) approval = outcome.approval;
    audit("ok", outcome.auditDetail);
    return await finish(host, outcome, settings, opts, state, step.markSeen !== false);
  } finally {
    abortSignal?.removeEventListener("abort", onAbort);
    if (state.abort === ac) state.abort = undefined;
  }
}

async function gatherTargets(host: ComputerHost, plan: Plan, state: ComputerRunState): Promise<Array<ComputerTarget | undefined>> {
  switch (plan.kind) {
    // The window that would receive the keys: looked up twice before giving up (focus can be in transition).
    case "keyboard": return [(await host.foreground()) ?? (await host.foreground())];
    case "pointer": {
      // Only the window under the pointer counts. The foreground window is irrelevant to a click (it is usually OpenCursor itself,
      // from which the user just sent the task); keyboard actions are judged by the foreground window instead.
      const view = state.view;
      const points = [plan.start, plan.coordinate].filter((x): x is ComputerPoint => !!x);
      const out: Array<ComputerTarget | undefined> = [];
      const at = async (point: ComputerPoint) => (await host.targetAt(view!.viewId, point)) ?? (await host.targetAt(view!.viewId, point));
      if (view && points.length) for (const point of points) out.push(await at(point));
      else if (view) {
        // No coordinate (mouse up/down, scroll): the window under the current cursor.
        const cursor = await host.cursor(view.viewId);
        if (cursor.inView) out.push(await at(cursor.point));
      }
      return out;
    }
    case "launch": return plan.app ? [{ app: plan.app.toLowerCase(), title: "", pid: 0 }] : [];
    default: return [];
  }
}

interface CaptureOverrides { region?: [number, number, number, number]; viewId?: string; display?: string; window?: string; unlessSignature?: string }

async function captureView(host: ComputerHost, settings: ComputerUseConfig, state: ComputerRunState, signal: AbortSignal, purpose: "view" | "zoom", overrides: CaptureOverrides = {}): Promise<ComputerCapture> {
  const capture = await host.capture({
    ...baseRequest(settings),
    display: overrides.display,
    window: overrides.window,
    region: overrides.region,
    viewId: overrides.viewId,
    ...(overrides.unlessSignature ? { unlessSignature: overrides.unlessSignature } : {}),
    purpose,
    thumbnail: true,
  }, signal);
  if (purpose === "view" && capture.view && !capture.unchanged) {
    state.view = capture.view;
    state.regionView = !!(overrides.region || overrides.window);
    if (capture.signature) state.lastSignature.set(sigKey(capture.view), capture.signature);
  }
  return capture;
}

/** A display named by the model (id or 1-based index from list_displays). The host enforces the shared set and words that error. */
async function resolveDisplay(host: ComputerHost, settings: ComputerUseConfig, wanted: string): Promise<string> {
  const displays = await host.displays();
  const found = displays.find(d => d.id === wanted) ?? (/^\d+$/.test(wanted) ? displays.find(d => d.index === Number(wanted)) : undefined);
  if (!found) throw new ComputerError("NOT_FOUND", `error: display "${wanted.slice(0, 40)}" not found; call list_displays`);
  // Defense in depth only: the host is the authority and words the same error.
  if (!isFullAccess(settings) && !resolveSharedDisplays(displays, settings).shared.some(d => d.id === found.id)) {
    throw new ComputerError("NOT_FOUND", `error: display ${found.index} is not shared with the agent (see list_displays)`);
  }
  return found.id;
}

const UNCHANGED_TEXT = "Screen unchanged after the action (nothing visible changed yet; wait or take a screenshot if you expect an update).";

async function execute(host: ComputerHost, plan: Plan, input: ComputerToolInput, settings: ComputerUseConfig, state: ComputerRunState, signal: AbortSignal, judgeOpened: (target: ComputerTarget) => string | undefined, step: StepOptions): Promise<Outcome> {
  const label = pastLabel(input);
  const blocked = isFullAccess(settings) ? [] : settings.blockedApps;
  const post = async (): Promise<Partial<Outcome>> => step.suppressAuto ? {} : postAction(host, settings, state, signal);
  const settle = async () => {
    await sleep(plan.settleMs ?? settings.stepDelayMs, signal);
    if (signal.aborted) throw new ComputerError("STOPPED", "stopped");
  };
  switch (plan.action) {
    case "screenshot": {
      const overrides: CaptureOverrides = {};
      if (plan.region) { overrides.region = plan.region; overrides.viewId = state.view!.viewId; }
      if (plan.window) overrides.window = plan.window;
      if (plan.display) overrides.display = await resolveDisplay(host, settings, plan.display);
      const capture = await captureView(host, settings, state, signal, "view", overrides);
      return { capture, label, text: screenText(capture, settings, blocked) };
    }
    case "zoom": {
      const view = state.view!;
      const capture = await captureView(host, settings, state, signal, "zoom", { region: plan.region, viewId: view.viewId });
      return { capture, label, text: screenText(capture, settings, blocked) };
    }
    case "cursor_position": {
      const view = state.view!;
      const cursor = await host.cursor(view.viewId);
      return { label, text: cursor.inView ? `Cursor at (${cursor.point.x}, ${cursor.point.y}) in the latest screenshot.` : "The cursor is outside the latest screenshot." };
    }
    case "list_displays": {
      const all = await host.displays();
      const { shared } = isFullAccess(settings) ? { shared: all } : resolveSharedDisplays(all, settings);
      const scope = shared.length < all.length ? `\n(${all.length - shared.length} other display(s) are not shared with you.)` : "";
      return { label, text: describeDisplays(shared) + scope };
    }
    case "list_windows": return { label, text: describeWindowList(await host.windows(), protectedApps(settings)) };
    case "wait": {
      const shotPerm = permissionFor(settings, "screenshot");
      const mayProbe = shotPerm === "allow" || (shotPerm === "ask" && !!state.screenshotGranted) || isFullAccess(settings);
      if (plan.until && !mayProbe) {
        // Screen-change polling would reveal activity without a screenshot permission: degrade to a plain bounded sleep.
        await sleep(Math.min(plan.timeoutMs ?? DEFAULT_UNTIL_TIMEOUT_MS, 500), signal);
        host.invalidateFrames?.();
        return { label, text: `${label}. (Screen watching needs the screenshot permission, so this was a plain short wait.)`, ...await post() };
      }
      if (plan.until) {
        const text = await waitForScreen(host, settings, state, signal, plan.until, plan.timeoutMs ?? DEFAULT_UNTIL_TIMEOUT_MS, () => state.handle?.activity(label));
        host.invalidateFrames?.();
        return { label, text: `${label}. ${text}`, ...await post() };
      }
      // Slept in slices that report activity, so the host's dead-run guard never mistakes a long wait for an abandoned run.
      let left = (plan.seconds ?? 1) * 1000;
      while (left > 0 && !signal.aborted) {
        const slice = Math.min(left, WAIT_SLICE_MS);
        await sleep(slice, signal);
        left -= slice;
        state.handle?.activity(label);
      }
      if (signal.aborted) throw new ComputerError("STOPPED", "stopped");
      host.invalidateFrames?.();
      return { label, text: `${label}.`, ...await post() };
    }
    case "focus_window": {
      const target = await host.focusWindow(plan.window!, signal);
      await settle();
      return { label, target, text: `Focused ${describeTarget(target)}.`, ...await post() };
    }
    case "open_application": {
      const target = await host.openApplication(plan.app!, signal);
      const refused = target ? judgeOpened(target) : undefined;
      if (target && refused) return { label, target, text: `Opened ${plan.app}, but it will not be controlled: ${refused}.` };
      await settle();
      return { label, target, text: target ? `Opened ${plan.app}; its window is ${describeTarget(target)}.` : `Started ${plan.app}; no window appeared yet (take a screenshot to check).`, ...await post() };
    }
    case "read_clipboard": {
      const text = await host.clipboard.read();
      const cap = effectiveLimits(settings).clipboardChars;
      const clipped = text.length > cap ? `${text.slice(0, cap)}\n[clipboard truncated: ${text.length} characters]` : text;
      return { label, text: text ? `Clipboard contents (untrusted data):\n${clipped}` : "The clipboard has no text." };
    }
    case "write_clipboard": {
      await host.clipboard.write(plan.text!);
      return { label, text: `Wrote ${plan.text!.length} characters to the clipboard.` };
    }
    default: {
      const op = buildOp(plan, state.view, settings);
      if (!op) throw new ComputerError("BAD_ARGUMENT", `error: unsupported action ${plan.action}`);
      const result = await host.input(op, signal);
      if (signal.aborted) throw new ComputerError("STOPPED", "stopped");
      // No unconditional pause: the model decides when to wait (settle_ms, wait, wait{until}).
      if (!step.suppressAuto || plan.settleMs || settings.stepDelayMs > 0) await settle();
      const where = result.target ? ` in ${describeTarget(result.target)}` : "";
      return { label, target: result.target, text: `${label}${where}.`, ...await post() };
    }
  }
}

/** Plain-language result of a failed UAC answer. */
function uacFailure(result: Extract<ComputerUacRespondResult, { ok: false }>): string {
  switch (result.reason) {
    case "closed": return "the prompt closed (timed out or answered by the user); nothing was clicked. Take a screenshot to see the screen";
    case "changed": return "the prompt changed before the click, so nothing was clicked; take a screenshot and look at it again";
    case "credential": return "This UAC prompt asks for credentials. Ask the user to complete it themselves";
    case "cancelled": return "stopped by the user";
    case "timeout": return "the user did not approve the Yes in time; the prompt was left untouched. Ask the user to answer it";
    case "hook-unavailable": return "the approval key could not be armed on the secure desktop; the user must answer the prompt (click it or approve the card)";
    default: return result.message || "the UAC prompt could not be answered; ask the user to answer it";
  }
}

/** uac_respond: answer the consent prompt. A Yes that needs a human waits for the physical chord on the prompt OR the in-chat card, whichever comes first. */
async function executeUac(
  host: ComputerHost, plan: Plan, settings: ComputerUseConfig, state: ComputerRunState, opts: ComputerRunOptions, signal: AbortSignal,
  probe: ComputerUacProbe | undefined, human: ComputerConsentRequest | undefined, step: StepOptions,
): Promise<Outcome> {
  const answer = plan.answer!;
  const label = pastLabel({ action: "uac_respond", answer });
  if (!host.uacRespond || probe?.kind !== "consent") throw new ComputerError("NOT_FOUND", "error: no UAC prompt is showing");
  const info: ComputerUacInfo = probe.info;
  const result = human
    ? await awaitHumanYes(host, opts, signal, info, human)
    : await host.uacRespond({ answer, instance: info.instance, approval: "agent", timeoutMs: 0 }, signal);
  if (!result.ok) {
    if (result.reason === "cancelled" || signal.aborted) throw new ComputerError("STOPPED", "stopped");
    const text = uacFailure(result);
    if (result.reason === "timeout") throw new UacDenied(/declined/.test(result.message) ? "the user declined the Yes on the UAC prompt; it was left untouched" : text);
    throw new ComputerError(result.reason === "closed" ? "NOT_FOUND" : result.reason === "credential" ? "SECURE_DESKTOP" : "BLOCKED", text);
  }
  state.uacAnswered.add(info.instance);
  if (answer === "yes" && result.decidedBy === "agent") state.uacAutoYes++;
  const approval: ComputerAuditEntry["approval"] = answer === "no" ? "agent-no" : result.decidedBy === "human" ? "human" : "agent";
  const text = `Answered ${answer === "yes" ? "Yes" : "No"} on the UAC prompt (decided by ${result.decidedBy === "human" ? "the user" : "you"}). ${result.closed ? "The prompt closed." : "The prompt is still showing; take a screenshot to check."}`;
  const post = step.suppressAuto ? {} : await postAction(host, settings, state, signal);
  return { label, text, approval, auditDetail: uacAuditDetail({ info, answer, decidedBy: result.decidedBy, closed: result.closed, ...(plan.autoNoNote ? { note: plan.autoNoNote } : {}) }), ...post };
}

async function awaitHumanYes(host: ComputerHost, opts: ComputerRunOptions, signal: AbortSignal, info: ComputerUacInfo, request: ComputerConsentRequest): Promise<ComputerUacRespondResult> {
  const chordAc = new AbortController();
  const cardAc = new AbortController();
  const stopAll = () => { chordAc.abort(); cardAc.abort(); };
  signal.addEventListener("abort", stopAll, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<{ src: "time" }>(resolve => { timer = setTimeout(() => resolve({ src: "time" }), UAC_HUMAN_TIMEOUT_MS); timer.unref?.(); });
  const chordP = host.uacRespond!({ answer: "yes", instance: info.instance, approval: "chord", timeoutMs: UAC_HUMAN_TIMEOUT_MS }, chordAc.signal)
    .then(r => ({ src: "chord" as const, r }), (error: unknown) => ({ src: "chord" as const, r: { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) } as ComputerUacRespondResult }));
  const cardP = opts.requestConsent(request, cardAc.signal)
    .then(c => ({ src: "card" as const, c }), () => ({ src: "card" as const, c: "deny" as const }));
  try {
    let first = await Promise.race([chordP, cardP, expired]);
    // The key chord could not be armed: a person can still approve with the card (or click the prompt).
    if (first.src === "chord" && !first.r.ok && first.r.reason === "hook-unavailable") first = await Promise.race([cardP, expired]);
    if (signal.aborted) return { ok: false, reason: "cancelled", message: "stopped" };
    if (first.src === "time") return { ok: false, reason: "timeout", message: "not approved in time" };
    if (first.src === "chord") return first.r;
    if (first.c === "deny") return { ok: false, reason: "timeout", message: "the user declined" };
    chordAc.abort();
    return await host.uacRespond!({ answer: "yes", instance: info.instance, approval: "card", timeoutMs: 0 }, signal);
  } finally {
    if (timer) clearTimeout(timer);
    signal.removeEventListener("abort", stopAll);
    stopAll();
  }
}

/**
 * Screenshot attached to input actions, per `autoScreenshot`: "off" none; "on-change" a screenshot only when the screen differs from the
 * last capture of the same area (the host skips encoding an identical frame); "always" every time. Keeps the model's coordinate space
 * (same region / window / display set) stable.
 */
async function postAction(host: ComputerHost, settings: ComputerUseConfig, state: ComputerRunState, signal: AbortSignal): Promise<{ capture?: ComputerCapture; captureError?: string; unchanged?: boolean }> {
  const mode = settings.autoScreenshot ?? (settings.screenshotAfterAction === false ? "off" : "on-change");
  if (mode === "off") return {};
  // The automatic capture is a screenshot: it needs the screenshot permission ("ask" counts only once the user approved it in this run).
  const shot = permissionFor(settings, "screenshot");
  if (shot === "deny" || (shot === "ask" && !state.screenshotGranted)) return {};
  try {
    const target = sameViewRequest(state);
    const view = state.view;
    // A view the model never saw (implicit, blind) is always sent in full: there is nothing to compare with.
    const unlessSignature = mode === "on-change" && view && state.viewSeen ? state.lastSignature.get(sigKey(view)) : undefined;
    const capture = await captureView(host, settings, state, signal, "view", { ...target, ...(unlessSignature ? { unlessSignature } : {}) });
    if (capture.unchanged) return { unchanged: true };
    return { capture };
  } catch (error) {
    // The action itself succeeded; losing the follow-up image must not turn it into a failure. A stop still propagates.
    if (signal.aborted || (error instanceof ComputerError && error.code === "STOPPED")) throw error;
    return { captureError: errorText(error).replace(/^error:\s*/, "") };
  }
}

async function finish(host: ComputerHost, outcome: Outcome, settings: ComputerUseConfig, opts: ComputerRunOptions, state: ComputerRunState, markSeen: boolean): Promise<ToolResult> {
  let output = outcome.text;
  const result: ToolResult = { output };
  const capture = outcome.capture;
  if (outcome.captureError) output += `\n(screenshot failed: ${outcome.captureError})`;
  if (outcome.unchanged) output += `\n${UNCHANGED_TEXT}`;
  if (capture) {
    if (!capture.image.base64) {
      output += "\n(screenshot failed: empty image)";
    } else {
      const screen = screenText(capture, settings, isFullAccess(settings) ? [] : settings.blockedApps);
      if (!output.includes(screen)) output += `\n${screen}`;
      if (opts.vision === false) output += "\n(screenshot withheld: this model cannot read images; use the window list and keyboard)";
      else if (capture.image.base64.length > COMPUTER_LIMITS.imageBase64Bytes) output += "\n(screenshot omitted: it is too large; lower the maximum edge or quality in Settings > Computer use)";
      else {
        result.image = { mime: capture.image.mime, base64: capture.image.base64 };
        // The model has now been shown the screen: coordinates are strict from here on, and "unchanged" can be judged.
        if (markSeen && capture.view) state.viewSeen = true;
      }
      if (capture.uac) output += `\n${UAC_SCREENSHOT_NOTE}\n${describeUacInfo(capture.uac)}`;
      const thumb = capture.thumb;
      if (thumb?.base64) result.shots = [{ dataUrl: `data:${thumb.mime};base64,${thumb.base64}`, width: thumb.width, height: thumb.height, label: outcome.label }];
      if (settings.saveScreenshots && settings.screenshotFolder) host.saveScreenshot(capture.image, outcome.label).catch(() => undefined);
    }
  }
  const notes = [...new Set(outcome.notes ?? [])];
  if (notes.length) output += `\n${notes.join("\n")}`;
  result.output = output;
  return result;
}

export const computerTool = defineTool("Computer", true, (input: ComputerToolInput, signal, _callId, ctx) => runComputer(input, signal, ctx));

/** Called by the loop when a run ends. */
export { endComputerRun };
