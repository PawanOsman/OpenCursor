/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// This file is the single resolver of the Computer tool (see PERMS.md). No I/O: the tool feeds it the user's
// settings, the windows an action would touch (reported by the host) and the per-chat consent state, and gets
// back one decision. Order of evaluation, outermost first:
//   host unavailable / elevated (unless UAC prompt handling is on) -> elevated targets of an elevated host -> FULL ACCESS (allow everything) ->
//   per-action permission "deny" -> deniedApps ->
//   launchers -> unidentified window -> blockedApps -> password field -> OpenCursor itself -> terminals ->
//   elevated target -> Alt+F4 -> allowlist / consent -> per-action permission "ask".
// "Deny wins": any deny above beats any allow or ask below it. Full access skips everything after the host checks.
// uac_respond has its own branch (agent/computer/uac.ts) before Full access: Full access neither enables nor bypasses UAC prompt handling.
import {
  COMPUTER_LIMITS, COMPUTER_OBSERVE_ACTIONS, DEFAULT_COMPUTER_USE, LAUNCHER_APPS, TERMINAL_APPS,
  type ComputerAction, type ComputerConsentRequest, type ComputerPermission, type ComputerTarget, type ComputerUseConfig,
} from "./types";
import { UNLIMITED_CEILINGS, isUnlimited } from "./limits";
import { decideUacRespond, uacConsentDetail, type UacDecision } from "./uac";
import type { ComputerUacMode, ComputerUacProbe } from "./types";

// ---------------------------------------------------------------- Full access helpers

/** Full access is active only when the mode is "full" AND the warning dialog was confirmed. */
export const isFullAccess = (s: Pick<ComputerUseConfig, "approval" | "fullAccessAcknowledged">): boolean => s.approval === "full" && s.fullAccessAcknowledged === true;

/** The permission that applies to an action right now (Full access allows everything). */
export function permissionFor(s: ComputerUseConfig, action: ComputerAction): ComputerPermission {
  if (isFullAccess(s)) return "allow";
  return s.permissions?.[action] ?? DEFAULT_COMPUTER_USE.permissions[action] ?? "allow";
}

/** App patterns whose windows are masked in screenshots, hidden from window lists and refused for window capture. */
export function protectedApps(s: ComputerUseConfig): string[] {
  if (isFullAccess(s) || !s.maskProtectedApps) return [];
  return [...s.blockedApps, ...s.deniedApps];
}

/** Per-call caps. Full access falls back to the technical ceilings of COMPUTER_LIMITS. */
export function effectiveLimits(s: ComputerUseConfig): { typeChars: number; clipboardChars: number; scrollTicks: number; waitSeconds: number; holdSeconds: number } {
  if (isFullAccess(s)) {
    return { typeChars: COMPUTER_LIMITS.typeChars, clipboardChars: COMPUTER_LIMITS.clipboardChars, scrollTicks: COMPUTER_LIMITS.scrollTicks[1], waitSeconds: COMPUTER_LIMITS.waitSeconds[1], holdSeconds: COMPUTER_LIMITS.holdSeconds[1] };
  }
  // 0 = Unlimited: replaced by an internal safety ceiling that is far above any real use (never shown as a setting).
  const cap = (value: number, ceiling: number) => isUnlimited(value) ? ceiling : value;
  return {
    typeChars: cap(s.maxTypeChars, UNLIMITED_CEILINGS.typeChars), clipboardChars: cap(s.maxClipboardChars, UNLIMITED_CEILINGS.clipboardChars),
    scrollTicks: cap(s.maxScrollTicks, UNLIMITED_CEILINGS.scrollTicks), waitSeconds: cap(s.maxWaitSeconds, UNLIMITED_CEILINGS.waitSeconds),
    holdSeconds: cap(s.maxHoldSeconds, UNLIMITED_CEILINGS.holdSeconds),
  };
}

/** Steps one batch call may contain (Unlimited -> the internal sanity ceiling; Full access ignores the setting up to that ceiling). */
export function effectiveBatchLimit(s: ComputerUseConfig): number {
  return isFullAccess(s) || isUnlimited(s.maxBatchActions) ? UNLIMITED_CEILINGS.batchActions : s.maxBatchActions;
}

/** Which key guards apply to chords. The emergency-stop chord is refused regardless. */
export function chordPolicy(s: ComputerUseConfig): { allowMeta: boolean; allowDangerous: boolean } {
  const full = isFullAccess(s);
  return { allowMeta: full || !s.blockWinKeys, allowDangerous: full || !s.blockDangerousChords };
}

/** Message for an action whose permission is "deny". */
export function permissionDeniedReason(action: ComputerAction, where = "Settings > Computer use"): string {
  switch (action) {
    case "read_clipboard": case "write_clipboard": return `clipboard access is turned off in ${where}`;
    case "focus_window": case "open_application": return `opening and focusing apps/windows is turned off in ${where}`;
    default: return `the "${action}" action is turned off in ${where}`;
  }
}

// ---------------------------------------------------------------- action kinds

export type ComputerActionKind = "observe" | "pointer" | "keyboard" | "launch" | "clipboard" | "uac";

export function actionKind(action: ComputerAction): ComputerActionKind {
  switch (action) {
    case "mouse_move": case "left_click": case "right_click": case "middle_click": case "double_click": case "triple_click":
    case "left_mouse_down": case "left_mouse_up": case "left_click_drag": case "scroll": return "pointer";
    case "type": case "key": case "hold_key": return "keyboard";
    case "focus_window": case "open_application": return "launch";
    case "read_clipboard": case "write_clipboard": return "clipboard";
    case "uac_respond": return "uac";
    default: return "observe";
  }
}

export const isObserveAction = (action: ComputerAction): boolean => (COMPUTER_OBSERVE_ACTIONS as readonly string[]).includes(action);

// ---------------------------------------------------------------- app matching

const stripExe = (value: string) => value.replace(/\.exe$/i, "");

function glob(pattern: string, value: string): boolean {
  if (!pattern.includes("*")) return pattern === value;
  const source = pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*");
  try { return new RegExp(`^${source}$`, "i").test(value); } catch { return false; }
}

/**
 * Case-insensitive match of one list entry against a window.
 *   "notepad", "notepad.exe"   process name ("notepad" matches "notepad.exe"); "*" wildcards allowed
 *   "title:*Invoice*"          glob over the window title
 */
export function matchApp(pattern: string, target: { app: string; title?: string }): boolean {
  const raw = pattern.trim().toLowerCase();
  if (!raw) return false;
  if (raw.startsWith("title:")) {
    const needle = raw.slice(6).trim();
    return !!needle && glob(needle, (target.title ?? "").toLowerCase());
  }
  return glob(stripExe(raw), stripExe((target.app ?? "").toLowerCase()));
}

export function matchesAny(list: readonly string[], target: { app: string; title?: string }): boolean {
  return list.some(pattern => matchApp(pattern, target));
}

/**
 * Separators unified to backslashes, empty and "." segments dropped, ".." resolved (never above a drive root). Written out here rather than
 * taken from node:path because this module is also bundled into the settings webview, which has no node modules.
 */
function normalizeWindowsPath(p: string): string {
  const unc = /^[\\/]{2}/.test(p);
  const parts: string[] = [];
  for (const segment of p.replace(/\//g, "\\").split("\\")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length > 1 || (parts.length === 1 && !/^[A-Za-z]:$/.test(parts[0]))) parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return (unc ? "\\\\" : "") + parts.join("\\");
}

/** Windows folders whose programs an allowedApps entry may stand for: %ProgramFiles%, %ProgramFiles(x86)%, %SystemRoot% and %LOCALAPPDATA%\Programs. */
export function trustedImageRoots(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const roots = [env.ProgramFiles || "C:\\Program Files", env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", env.SystemRoot || "C:\\Windows"];
  if (env.LOCALAPPDATA) roots.push(`${env.LOCALAPPDATA.replace(/[\\/]+$/, "")}\\Programs`);
  return roots;
}

/** True when the process image path lies under a trusted install folder (case-insensitive, `..` resolved). */
export function isTrustedImagePath(imagePath: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (!imagePath) return false;
  const full = normalizeWindowsPath(imagePath).toLowerCase();
  return trustedImageRoots(env).some(root => full.startsWith(`${normalizeWindowsPath(root).toLowerCase()}\\`));
}

/**
 * How a window relates to the allowed apps list. A process name is chosen by whoever built the program, so on Windows (where the host reports
 * the image path) an entry stands for the program only when it runs from a trusted install folder; a name match from anywhere else is
 * "untrusted" and the caller asks instead of allowing. Without a reported path (macOS, Linux) the name alone decides, as before.
 * Denied and blocked entries are never affected: they keep matching by name.
 */
export type AllowedMatch = "trusted" | "untrusted" | "none";
export function allowedMatch(list: readonly string[], target: { app: string; title?: string; path?: string }): AllowedMatch {
  if (!matchesAny(list, target)) return "none";
  return target.path === undefined || isTrustedImagePath(target.path) ? "trusted" : "untrusted";
}

export const isTerminalTarget = (target: { app: string; title?: string }): boolean => matchesAny(TERMINAL_APPS, { app: target.app });

/** Stable per-chat key of an app for remembered consent. */
export const appKey = (target: { app: string }): string => stripExe((target.app ?? "").toLowerCase()) || "unknown";

// ---------------------------------------------------------------- decision

export interface ComputerPolicyState {
  /** The chat already allowed screen access. */
  sessionConsent: boolean;
  /** appKey()s the user allowed for this chat. */
  consentedApps: ReadonlySet<string>;
}

export interface ComputerPolicyInput {
  settings: ComputerUseConfig;
  action: ComputerAction;
  /** Windows the action touches: pointer = the window under each point; keyboard = foreground; launch = the app. `undefined` = unknown. */
  targets: ReadonlyArray<ComputerTarget | undefined>;
  hostAvailable: boolean;
  hostElevated: boolean;
  state: ComputerPolicyState;
  /** Alt+F4: closes the foreground window, only allowed on allowlisted apps (when closeNeedsAllowlist). */
  closesWindow?: boolean;
  /** The user already allowed this one call at its "ask" permission card. */
  askGranted?: boolean;
  /** Judge only the app/window rules; the action's own permission was already decided (used for the window open_application produced). */
  ignorePermission?: boolean;
  /** Where the rules come from, for denial messages (default: Settings > Computer use). */
  rulesFrom?: string;
  /** UAC prompt handling mode (default "off": an elevated host is refused entirely, like before). */
  uacPrompts?: ComputerUacMode;
  /** uac_respond only: what the host saw and what this run did (see decideUacRespond). */
  uac?: { answer?: "yes" | "no"; probe?: ComputerUacProbe; lastInputAt?: number; autoYes?: number; answered?: ReadonlySet<string>; now?: number };
}

export type ComputerDecision =
  | { kind: "allow"; approval: "none" | "policy" | "consent" | "full" | "agent" | "agent-no" }
  | { kind: "deny"; reason: string; rule: "unavailable" | "permission" | "denied" | "blocked" | "password" | "self" | "terminal" | "elevated" | "allowlist" | "close" | "unknown" | "uac"; code?: Extract<UacDecision, { kind: "deny" }>["code"] }
  | { kind: "consent"; request: ComputerConsentRequest };

const label = (t: ComputerTarget) => t.title ? `${t.app} - ${t.title.slice(0, 60)}` : t.app || "unknown window";
const untrustedDetail = (t: ComputerTarget) => `Allow control of ${label(t)}? It has the name of an allowed app but does not run from a standard program folder${t.path ? ` (${t.path.slice(0, 120)})` : ""}.`;

export function decideComputerAction(input: ComputerPolicyInput): ComputerDecision {
  const { settings: s, action, hostAvailable, hostElevated, state } = input;
  const kind = actionKind(action);
  if (!hostAvailable) return { kind: "deny", rule: "unavailable", reason: "computer use is not available on this machine (see Settings > Computer use)" };
  const uacMode: ComputerUacMode = input.uacPrompts ?? "off";
  // SPEC8b §4: being elevated no longer refuses computer use. Driving other elevated windows is still blocked per-target below
  // (rule "elevated"), and answering a UAC prompt follows the uac_respond rules (which deny while uacMode is "off").

  // UAC prompt answers: their own rules, evaluated before Full access, which neither enables nor bypasses them.
  if (action === "uac_respond") {
    const u = input.uac ?? {};
    // Full access does not widen the permission here (UAC answers ignore it).
    const protectedList = [...s.blockedApps, ...s.deniedApps];
    const decision = decideUacRespond({
      mode: uacMode, permission: s.permissions?.[action] ?? DEFAULT_COMPUTER_USE.permissions[action] ?? "allow", hostElevated, answer: u.answer, probe: u.probe, lastInputAt: u.lastInputAt,
      autoYes: u.autoYes ?? 0, answered: u.answered ?? new Set(), now: u.now ?? Date.now(), rulesFrom: input.rulesFrom, unattended: s.uacUnattended === true,
      programProtected: program => matchesAny(protectedList, { app: program, title: program }),
    });
    // The code travels with the deny so the tool can turn an unattended protected / no-causality refusal into an audited auto-No (SPEC8b §5.2).
    if (decision.kind === "deny") return { kind: "deny", rule: "uac", reason: decision.reason, code: decision.code };
    if (decision.kind === "allow") return { kind: "allow", approval: decision.approval };
    const info = u.probe?.kind === "consent" ? u.probe.info : undefined;
    return { kind: "consent", request: { kind: "action", app: info?.program ?? "", title: "UAC prompt", detail: uacConsentDetail(info) } };
  }

  const known0 = input.targets.filter((t): t is ComputerTarget => !!t);
  // An elevated OpenCursor must not drive other elevated windows: that would make the agent an administrator-level operator. Holds under Full access too.
  if (hostElevated && (kind === "pointer" || kind === "keyboard" || kind === "launch")) {
    const t = known0.find(x => x.elevated);
    if (t) return { kind: "deny", rule: "elevated", reason: `${label(t)} runs with administrator rights; while OpenCursor itself is elevated only normal windows can be controlled` };
  }
  // Full access: nothing below applies. (The master switch, container mode and the emergency stop are enforced outside the resolver.)
  if (isFullAccess(s)) return { kind: "allow", approval: "full" };

  const permission = input.ignorePermission ? "allow" : permissionFor(s, action);
  if (permission === "deny") return { kind: "deny", rule: "permission", reason: permissionDeniedReason(action, input.rulesFrom) };

  const known = input.targets.filter((t): t is ComputerTarget => !!t);
  const touchesApps = kind === "pointer" || kind === "keyboard" || kind === "launch";
  if (touchesApps) {
    for (const t of known) {
      if (matchesAny(s.deniedApps, t)) return { kind: "deny", rule: "denied", reason: `${label(t)} is in the denied apps list` };
    }
    if (s.blockLaunchers) {
      for (const t of known) {
        if (matchesAny(LAUNCHER_APPS, { app: t.app })) return { kind: "deny", rule: "blocked", reason: `${label(t)} is a system launcher; use open_application instead` };
      }
    }
    // Unknown window = unknown risk: keyboard and pointer input needs a window the host could identify.
    if (s.requireKnownWindow && (kind === "keyboard" || kind === "pointer") && (known.length === 0 || known.length < input.targets.length)) {
      return { kind: "deny", rule: "unknown", reason: "could not identify the window that would receive the input; use focus_window or take a new screenshot and try again" };
    }
    for (const t of known) {
      if (matchesAny(s.blockedApps, t)) return { kind: "deny", rule: "blocked", reason: `${label(t)} is a protected sensitive app and cannot be controlled` };
    }
    if (action === "type" && s.blockPasswordFields) {
      const pw = known.find(t => t.passwordField);
      if (pw) return { kind: "deny", rule: "password", reason: `the focused field in ${label(pw)} looks like a password field; type it yourself` };
    }
    for (const t of known) {
      if (t.isSelf && !s.allowSelf) return { kind: "deny", rule: "self", reason: "OpenCursor's own window cannot be controlled (enable it in Settings > Computer use)" };
    }
    for (const t of known) {
      if (!s.allowTerminals && isTerminalTarget(t)) return { kind: "deny", rule: "terminal", reason: `${label(t)} is a terminal; use the Shell tool instead (or allow terminals in Settings > Computer use)` };
    }
    for (const t of known) {
      if (t.elevated) return { kind: "deny", rule: "elevated", reason: `${label(t)} runs with administrator rights and would silently ignore input` };
    }
  }

  if (input.closesWindow && s.closeNeedsAllowlist && !(known.length > 0 && known.every(t => allowedMatch(s.allowedApps, t) === "trusted"))) {
    return { kind: "deny", rule: "close", reason: "Alt+F4 is only allowed on apps in the allowed apps list" };
  }

  // The chat card of mode "ask" (raised by the loop before the tool runs) already answers a per-action "ask" for input actions.
  const needsActionCard = permission === "ask" && !input.askGranted && !(s.approval === "ask" && !isObserveAction(action));
  const actionCard = (): ComputerDecision => ({
    kind: "consent",
    request: { kind: "action", app: known[0]?.app ?? "", title: known[0]?.title ?? "", detail: `The "${action}" action is set to ask first in Settings > Computer use.` },
  });

  // Allowlist / consent.
  if (s.approval === "auto") {
    if (touchesApps && s.allowedApps.length > 0) {
      const matches = known.map(t => allowedMatch(s.allowedApps, t));
      const outside = known.find((_, i) => matches[i] === "none");
      if (outside) return { kind: "deny", rule: "allowlist", reason: `${label(outside)} is not in the allowed apps list (Settings > Computer use)` };
      if (known.length === 0 && kind !== "launch") return { kind: "deny", rule: "allowlist", reason: "could not identify the window; the allowed apps list is active" };
      // Listed by name, but not running from a trusted install folder: the name is not an identity, so fall back to asking (once per chat).
      const untrusted = known.find((t, i) => matches[i] === "untrusted" && !state.consentedApps.has(appKey(t)));
      if (untrusted) return { kind: "consent", request: { kind: "app", app: untrusted.app, title: untrusted.title, detail: untrustedDetail(untrusted) } };
    }
    return needsActionCard ? actionCard() : { kind: "allow", approval: "policy" };
  }

  if (action !== "wait" && !state.sessionConsent) {
    return { kind: "consent", request: { kind: "session", app: "", title: "", detail: "The assistant wants to see your screen and operate this computer for this chat." } };
  }
  if (s.approval === "new-apps" && touchesApps) {
    for (const t of known) {
      const listed = allowedMatch(s.allowedApps, t);
      if (listed === "trusted" || state.consentedApps.has(appKey(t))) continue;
      return { kind: "consent", request: { kind: "app", app: t.app, title: t.title, detail: listed === "untrusted" ? untrustedDetail(t) : `Allow control of ${label(t)}?` } };
    }
  }
  if (needsActionCard) return actionCard();
  return { kind: "allow", approval: state.sessionConsent ? "none" : "consent" };
}
