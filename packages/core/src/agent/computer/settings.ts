/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Validation and normalisation of FeatureConfig.computerUse. Stored values come
// from the settings UI (untrusted webview messages) and from older versions, so
// every field is coerced to a safe value instead of throwing.
import * as path from "path";
import {
  COMPUTER_ACTIONS, COMPUTER_LIMITS, COMPUTER_UAC_MODES, DEFAULT_COMPUTER_USE,
  type ComputerAction, type ComputerApprovalMode, type ComputerAutoScreenshot, type ComputerDisplayScope, type ComputerPermission, type ComputerPointerMotion, type ComputerUacMode, type ComputerUseConfig,
} from "./types";
import { clampLimit } from "./limits";

let uacProvisioned = false;
/** Set once at startup by the host from an administrator-only source (HKLM policy key). Never from the feature store. */
export function setUacProvisioned(value: boolean): void { uacProvisioned = value === true; }

const bool = (value: unknown, fallback: boolean): boolean => typeof value === "boolean" ? value : fallback;
const clamp =(value: unknown, [min, max]: readonly [number, number], fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
/** A limit that may be 0 = Unlimited. */
const limit = (value: unknown, range: readonly [number, number], fallback: number): number => clampLimit(value, range, fallback, true);

/** Display ids: short opaque OS ids, de-duplicated, at most 16. */
export function normalizeDisplayIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const id = typeof item === "number" ? String(item) : item;
    if (typeof id !== "string" || !/^[\w.:-]{1,64}$/.test(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= 16) break;
  }
  return out;
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;

/** Display scope with the migration from the legacy single `display` string. */
export function normalizeDisplayScope(v: Record<string, unknown>): { displayScope: ComputerDisplayScope; displays: string[]; display: string } {
  const legacy = typeof v.display === "string" && /^[\w.:-]{1,64}$/.test(v.display) ? v.display : "";
  const hasScope = v.displayScope === "primary" || v.displayScope === "all" || v.displayScope === "custom";
  let displays = normalizeDisplayIds(v.displays);
  let displayScope: ComputerDisplayScope = hasScope ? v.displayScope as ComputerDisplayScope : legacy ? "custom" : "primary";
  if (!hasScope && legacy && displays.length === 0) displays = [legacy];
  if (displayScope === "custom" && displays.length === 0) displayScope = "primary";
  return { displayScope, displays, display: displayScope === "custom" ? displays[0] ?? "" : "" };
}

/** Trimmed, de-duplicated (case-insensitive), bounded list of non-empty strings. */
export function normalizeAppList(value: unknown, fallback: readonly string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().slice(0, COMPUTER_LIMITS.listEntryChars);
    const key = text.toLowerCase();
    if (!text || text.includes("\0") || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= COMPUTER_LIMITS.listEntries) break;
  }
  return out;
}

const MODIFIERS = new Set(["ctrl", "control", "alt", "option", "shift", "cmdorctrl", "commandorcontrol", "super", "meta", "cmd", "command"]);
const MODIFIER_NAMES: Record<string, string> = {
  ctrl: "Ctrl", control: "Ctrl", alt: "Alt", option: "Alt", shift: "Shift", cmdorctrl: "CommandOrControl", commandorcontrol: "CommandOrControl",
  super: "Super", meta: "Meta", cmd: "Cmd", command: "Command",
};
const KEY_NAMES: Record<string, string> = {
  esc: "Escape", escape: "Escape", backspace: "Backspace", delete: "Delete", insert: "Insert", pause: "Pause", home: "Home", end: "End",
  pageup: "PageUp", pagedown: "PageDown", space: "Space", tab: "Tab", enter: "Enter", return: "Return", up: "Up", down: "Down", left: "Left", right: "Right",
};
/** Electron accelerator casing: "ctrl+alt+shift+f12" -> "Ctrl+Alt+Shift+F12". */
function canonicalShortcut(parts: string[]): string {
  const key = parts[parts.length - 1].toLowerCase();
  const modifiers = parts.slice(0, -1).map(part => MODIFIER_NAMES[part.toLowerCase()]);
  const name = KEY_NAMES[key] ?? (/^f\d+$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
  return [...modifiers, name].join("+");
}
/**
 * Electron accelerator subset: modifiers plus one key. A global shortcut swallows its keys system-wide while a run is active, so it needs
 * at least two modifiers (or one modifier and a function key) and may not be an everyday chord like Ctrl+C. Rejects shortcuts the OS reserves.
 */
export function normalizeShortcut(value: unknown, fallback = DEFAULT_COMPUTER_USE.emergencyShortcut): string {
  if (typeof value !== "string") return fallback;
  const parts = value.split("+").map(part => part.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return fallback;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  if (!modifiers.every(part => MODIFIERS.has(part.toLowerCase())) || MODIFIERS.has(key.toLowerCase())) return fallback;
  if (modifiers.length < 2 && !/^f(?:[1-9]|1\d|2[0-4])$/i.test(key)) return fallback;
  if (!/^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4])|escape|esc|backspace|delete|insert|pause|home|end|pageup|pagedown|space|tab|enter|return|up|down|left|right)$/i.test(key)) return fallback;
  const lower = parts.map(part => part.toLowerCase()).join("+");
  // Ctrl+Alt+Delete, Ctrl+Shift+Esc (Task Manager), Alt+F4, Alt+Tab, and bare-Win combinations are owned by the OS.
  if (/^(?:ctrl\+alt\+delete|ctrl\+shift\+esc(?:ape)?|alt\+f4|alt\+tab)$/.test(lower)) return fallback;
  return canonicalShortcut(parts);
}

const PERMISSIONS: readonly string[] = ["allow", "ask", "deny"];

/**
 * Complete Allow / Ask / Deny map. A stored value wins; a missing or invalid one falls back to the pre-permissions
 * switches (clipboardAccess, allowLaunch) when the stored settings still carry them, else to the default.
 */
export function normalizePermissions(value: unknown, legacy: { clipboardAccess?: unknown; allowLaunch?: unknown } = {}): Record<ComputerAction, ComputerPermission> {
  const stored = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const legacyFor = (action: ComputerAction): ComputerPermission | undefined => {
    const flag = action === "read_clipboard" || action === "write_clipboard" ? legacy.clipboardAccess
      : action === "focus_window" || action === "open_application" ? legacy.allowLaunch : undefined;
    return typeof flag === "boolean" ? (flag ? "allow" : "deny") : undefined;
  };
  const out = {} as Record<ComputerAction, ComputerPermission>;
  for (const action of COMPUTER_ACTIONS) {
    const raw = stored[action];
    out[action] = typeof raw === "string" && PERMISSIONS.includes(raw) ? raw as ComputerPermission : legacyFor(action) ?? DEFAULT_COMPUTER_USE.permissions[action];
  }
  return out;
}

export function normalizeComputerUse(raw: unknown): ComputerUseConfig {
  const d = DEFAULT_COMPUTER_USE;
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const requested: ComputerApprovalMode = v.approval === "new-apps" || v.approval === "auto" || v.approval === "ask" || v.approval === "full" ? v.approval : d.approval;
  const reconfirm = bool(v.reconfirmFullAccess, d.reconfirmFullAccess);
  // Full access exists only after the warning dialog was confirmed (the UI writes both keys together). Stored "full" without it falls back to "ask".
  const acknowledgedIn = bool(v.fullAccessAcknowledged, d.fullAccessAcknowledged);
  const approval: ComputerApprovalMode = requested === "full" && !acknowledgedIn ? "ask" : requested;
  const fullAccessAcknowledged = approval === "full" ? true : reconfirm ? false : acknowledgedIn;
  const permissions = normalizePermissions(v.permissions, v);
  // Only an absolute folder is kept: a relative one would resolve against the app's working directory.
  const typed = typeof v.screenshotFolder === "string" && !v.screenshotFolder.includes("\0") ? v.screenshotFolder.trim().slice(0, COMPUTER_LIMITS.folderChars) : d.screenshotFolder;
  const folder = typed && !path.isAbsolute(typed) && !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(typed) ? d.screenshotFolder : typed;
  // UAC prompt handling exists only after its dialog was confirmed; an unknown value or a missing confirmation means "off", and "off" drops the confirmation.
  // SPEC8b: a fleet machine has no one to click the dialog, so operator provisioning satisfies the acknowledgement and keeps the machine
  // plug-and-play. The value comes only from setUacProvisioned (set by the host from an administrator-only policy key); a stored
  // uacUnattended in the feature store is ignored. Interactive toggling still needs the dialog + checkbox.
  const uacRequested = oneOf<ComputerUacMode>(v.uacPrompts, COMPUTER_UAC_MODES, d.uacPrompts);
  const provisioned = uacProvisioned;
  const uacPrompts: ComputerUacMode = uacRequested !== "off" && (v.uacAcknowledged === true || provisioned) ? uacRequested : "off";
  const uacAcknowledged = uacPrompts !== "off";
  // Unattended is only meaningful with "allow" (the no-human-anywhere profile); it never promotes "ask" or "off".
  const uacUnattended = provisioned && uacPrompts === "allow";
  const scope = normalizeDisplayScope(v);
  // Pre-v2 settings: the old default pause (400 ms) was never a choice, so it becomes the new default (0). Any other stored value is kept.
  const stepDelayMs = clamp(v.stepDelayMs, COMPUTER_LIMITS.stepDelayMs, d.stepDelayMs);
  const migratedStepDelay = v.settingsVersion === undefined && v.stepDelayMs === 400 ? 0 : stepDelayMs;
  // screenshotAfterAction (boolean) became autoScreenshot: stored false -> off; true/absent -> on-change.
  const autoScreenshot: ComputerAutoScreenshot = oneOf(v.autoScreenshot, ["off", "on-change", "always"] as const, v.screenshotAfterAction === false ? "off" : d.autoScreenshot);
  return {
    enabled: bool(v.enabled, d.enabled),
    approval,
    allowedApps: normalizeAppList(v.allowedApps, d.allowedApps),
    deniedApps: normalizeAppList(v.deniedApps, d.deniedApps),
    blockedApps: normalizeAppList(v.blockedApps, d.blockedApps),
    allowSelf: bool(v.allowSelf, d.allowSelf),
    allowTerminals: bool(v.allowTerminals, d.allowTerminals),
    display: scope.display,
    displayScope: scope.displayScope,
    displays: scope.displays,
    uacPrompts,
    uacAcknowledged,
    uacUnattended,
    maxEdge: limit(v.maxEdge, COMPUTER_LIMITS.maxEdge, d.maxEdge),
    quality: clamp(v.quality, COMPUTER_LIMITS.quality, d.quality),
    screenshotAfterAction: autoScreenshot !== "off",
    autoScreenshot,
    pointerMotion: oneOf<ComputerPointerMotion>(v.pointerMotion, ["instant", "smooth"], d.pointerMotion),
    stepDelayMs: migratedStepDelay,
    maxActionsPerRun: limit(v.maxActionsPerRun, COMPUTER_LIMITS.maxActionsPerRun, d.maxActionsPerRun),
    maxActionsPerMinute: limit(v.maxActionsPerMinute, COMPUTER_LIMITS.maxActionsPerMinute, d.maxActionsPerMinute),
    maxBatchActions: limit(v.maxBatchActions, COMPUTER_LIMITS.maxBatchActions, d.maxBatchActions),
    settingsVersion: d.settingsVersion,
    showIndicator: bool(v.showIndicator, d.showIndicator),
    emergencyShortcut: normalizeShortcut(v.emergencyShortcut, d.emergencyShortcut),
    clipboardAccess: permissions.read_clipboard !== "deny" || permissions.write_clipboard !== "deny",
    allowLaunch: permissions.focus_window !== "deny" || permissions.open_application !== "deny",
    saveScreenshots: bool(v.saveScreenshots, d.saveScreenshots) && folder.length > 0,
    screenshotFolder: folder,
    logTypedText: bool(v.logTypedText, d.logTypedText),
    permissions,
    fullAccessAcknowledged,
    reconfirmFullAccess: reconfirm,
    blockPasswordFields: bool(v.blockPasswordFields, d.blockPasswordFields),
    blockLaunchers: bool(v.blockLaunchers, d.blockLaunchers),
    blockWinKeys: bool(v.blockWinKeys, d.blockWinKeys),
    blockDangerousChords: bool(v.blockDangerousChords, d.blockDangerousChords),
    requireKnownWindow: bool(v.requireKnownWindow, d.requireKnownWindow),
    closeNeedsAllowlist: bool(v.closeNeedsAllowlist, d.closeNeedsAllowlist),
    maskProtectedApps: bool(v.maskProtectedApps, d.maskProtectedApps),
    auditLog: bool(v.auditLog, d.auditLog),
    maxTypeChars: limit(v.maxTypeChars, [1, COMPUTER_LIMITS.typeChars], d.maxTypeChars),
    maxClipboardChars: limit(v.maxClipboardChars, [100, COMPUTER_LIMITS.clipboardChars], d.maxClipboardChars),
    maxScrollTicks: limit(v.maxScrollTicks, COMPUTER_LIMITS.scrollTicks, d.maxScrollTicks),
    maxWaitSeconds: limit(v.maxWaitSeconds, [1, COMPUTER_LIMITS.waitSeconds[1]], d.maxWaitSeconds),
    maxHoldSeconds: limit(v.maxHoldSeconds, [1, COMPUTER_LIMITS.holdSeconds[1]], d.maxHoldSeconds),
    inactivityTimeoutSec: limit(v.inactivityTimeoutSec, COMPUTER_LIMITS.inactivityTimeoutSec, d.inactivityTimeoutSec),
  };
}
