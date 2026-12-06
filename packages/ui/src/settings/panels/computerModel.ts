/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure helpers of the "Computer use" settings panel: clamping, pattern lists, the emergency
// shortcut recorder and the plain-language status summary. No React, no DOM.
import {
  COMPUTER_APPROVAL_MODES,
  COMPUTER_NUMBER_SPECS,
  COMPUTER_PERMISSION_SPECS,
  type ComputerApprovalModeSpec,
  type ComputerNumberSpec,
  type ComputerPermissionSpec,
  type ComputerSectionId,
} from "@opencursor/core/agent/computer/catalog";
import { isFullAccess } from "@opencursor/core/agent/computer/policy";
import {
  COMPUTER_LIMITS,
  DEFAULT_COMPUTER_USE,
  type ComputerApprovalMode,
  type ComputerPermission,
  type ComputerAuditEntry,
  type ComputerHostStatus,
  type ComputerUacMode,
  type ComputerUseConfig,
} from "@opencursor/core/agent/computer/types";

export type NumericKey = ComputerNumberSpec["key"];

const SPEC_BY_KEY = new Map<string, ComputerNumberSpec>(COMPUTER_NUMBER_SPECS.map((spec) => [spec.key, spec]));

export function numberSpec(key: NumericKey): ComputerNumberSpec { return SPEC_BY_KEY.get(key)!; }

export function numericRange(key: NumericKey): readonly [number, number] {
  const spec = numberSpec(key);
  return [spec.min, spec.max];
}

/** Value after the "Unlimited" switch of a limit: on = 0 (Unlimited), off = the last finite value, else the default. */
export function unlimitedChange(key: NumericKey, on: boolean, lastFinite: number): number {
  if (on) return 0;
  const spec = numberSpec(key);
  return lastFinite > 0 ? Math.min(spec.max, Math.max(spec.min, Math.round(lastFinite))) : spec.default;
}

/** Parses a typed number and clamps it into the allowed range; empty or invalid input keeps the current value. */
export function clampNumeric(key: NumericKey, text: string, current: number): number {
  const trimmed = text.trim();
  if (!trimmed) return current;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return current;
  const [min, max] = numericRange(key);
  return Math.min(max, Math.max(min, Math.round(value)));
}

export const APPROVAL_OPTIONS: readonly ComputerApprovalModeSpec[] = COMPUTER_APPROVAL_MODES;

export const PERMISSION_OPTIONS: readonly { id: ComputerPermission; label: string }[] = [
  { id: "allow", label: "Allow" },
  { id: "ask", label: "Ask" },
  { id: "deny", label: "Deny" },
];

export interface PermissionGroup { group: string; specs: ComputerPermissionSpec[] }

/** The permission specs of one section, split by their sub-heading, in catalogue order. */
export function permissionGroups(section: ComputerSectionId): PermissionGroup[] {
  const out: PermissionGroup[] = [];
  for (const spec of COMPUTER_PERMISSION_SPECS) {
    if (spec.section !== section) continue;
    let entry = out.find((item) => item.group === spec.group);
    if (!entry) out.push(entry = { group: spec.group, specs: [] });
    entry.specs.push(spec);
  }
  return out;
}

export function permissionCounts(permissions: ComputerUseConfig["permissions"]): Record<ComputerPermission, number> {
  const counts: Record<ComputerPermission, number> = { allow: 0, ask: 0, deny: 0 };
  for (const spec of COMPUTER_PERMISSION_SPECS) counts[permissions[spec.id] ?? spec.default] += 1;
  return counts;
}

/** Whether Full access is in effect for this configuration (the same test the resolver uses). */
export const fullAccessActive = (config: Pick<ComputerUseConfig, "approval" | "fullAccessAcknowledged">): boolean => isFullAccess(config);

/** True when selecting this mode must first show the confirmation dialog. */
export function needsFullAccessConfirm(config: ComputerUseConfig): boolean {
  return !config.fullAccessAcknowledged || config.reconfirmFullAccess;
}

/** The change that moves to a mode other than Full access. Leaving Full access drops the confirmation when it must be repeated. */
export function modeChange(config: ComputerUseConfig, mode: ComputerApprovalMode): Partial<ComputerUseConfig> {
  if (mode === "full") return { approval: "full", fullAccessAcknowledged: true };
  return config.reconfirmFullAccess ? { approval: mode, fullAccessAcknowledged: false } : { approval: mode };
}

/** Whether choosing this UAC mode must first show the confirmation dialog (turning it on, or moving to Allow). */
export function uacNeedsConfirm(config: Pick<ComputerUseConfig, "uacPrompts" | "uacAcknowledged">, next: ComputerUacMode): boolean {
  if (next === "off" || next === config.uacPrompts) return false;
  return !config.uacAcknowledged || config.uacPrompts === "off" || next === "allow";
}

/** The change for a UAC mode. The confirmation flag is written together with the mode and dropped when the mode goes back to off. */
export function uacChange(next: ComputerUacMode): Pick<ComputerUseConfig, "uacPrompts" | "uacAcknowledged"> {
  return { uacPrompts: next, uacAcknowledged: next !== "off" };
}

/** The UAC selector is usable only while OpenCursor runs as administrator (or to turn the feature off). */
export function uacSelectable(status: ComputerHostStatus | { available: false; reason: string } | undefined, current: ComputerUacMode): boolean {
  if (current !== "off") return true;
  return !!status && "platform" in status && status.platform === "win32" && status.elevated === true;
}

/** True when the UAC mode is provisioned by the deployment (unattended fleet, SPEC8b): the selector is read-only and no dialog is shown. */
export function uacManaged(config: Pick<ComputerUseConfig, "uacUnattended">): boolean {
  return config.uacUnattended === true;
}

/** Every policy back to its default. The master switch, the chosen display and the screenshot folder are kept. */
export function resetPolicies(config: ComputerUseConfig): ComputerUseConfig {
  return {
    ...DEFAULT_COMPUTER_USE,
    permissions: { ...DEFAULT_COMPUTER_USE.permissions },
    allowedApps: [...DEFAULT_COMPUTER_USE.allowedApps],
    deniedApps: [...DEFAULT_COMPUTER_USE.deniedApps],
    blockedApps: [...DEFAULT_COMPUTER_USE.blockedApps],
    enabled: config.enabled,
    display: config.display,
    displayScope: config.displayScope,
    displays: [...config.displays],
    screenshotFolder: config.screenshotFolder,
  };
}

/** Splits typed text into list entries (comma or newline separated), dropping blanks and entries already present. */
export function parsePatterns(draft: string, existing: readonly string[]): string[] {
  const seen = new Set(existing.map((value) => value.toLowerCase()));
  const out: string[] = [];
  for (const raw of draft.split(/[,\n]/)) {
    const text = raw.trim().slice(0, COMPUTER_LIMITS.listEntryChars);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/** Appends new entries, never beyond the list cap. */
export function addPatterns(list: readonly string[], draft: string): string[] {
  const room = Math.max(0, COMPUTER_LIMITS.listEntries - list.length);
  return [...list, ...parsePatterns(draft, list).slice(0, room)];
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function isDefaultBlockedList(list: readonly string[]): boolean {
  return sameList(list, DEFAULT_COMPUTER_USE.blockedApps);
}

// ---------------------------------------------------------------- shortcut recorder

const KEY_NAMES: Record<string, string> = {
  Escape: "Escape", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown", Tab: "Tab", Enter: "Enter", " ": "Space",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Pause: "Pause",
};

export interface KeyLike { key: string; code?: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

export type RecordedShortcut = { ok: true; accelerator: string } | { ok: false; hint?: string };

/**
 * Turns a keydown into an Electron accelerator ("Ctrl+Alt+Shift+Backspace"). Returns `{ok:false}` without a hint while
 * only modifiers are held. Requires Ctrl or Alt so the shortcut cannot swallow ordinary typing; the Windows/Command
 * key is not accepted. The host still validates and may fall back to the default.
 */
export function acceleratorFromKey(event: KeyLike): RecordedShortcut {
  const { key, code = "" } = event;
  if (key === "Control" || key === "Alt" || key === "Shift" || key === "Meta" || key === "AltGraph") return { ok: false };
  if (event.metaKey) return { ok: false, hint: "The Windows and Command keys cannot be used in this shortcut." };
  let name: string | undefined;
  if (/^Key[A-Z]$/.test(code)) name = code.slice(3);
  else if (/^Digit\d$/.test(code)) name = code.slice(5);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(key)) name = key;
  else if (KEY_NAMES[key]) name = KEY_NAMES[key];
  else if (/^[a-z0-9]$/i.test(key)) name = key.toUpperCase();
  if (!name) return { ok: false, hint: "That key cannot be used in the shortcut." };
  if (!event.ctrlKey && !event.altKey) return { ok: false, hint: "Hold Ctrl or Alt together with the key." };
  const parts = [event.ctrlKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "", name].filter(Boolean);
  return { ok: true, accelerator: parts.join("+") };
}

// ---------------------------------------------------------------- status

export type Tone = "ok" | "warn" | "bad" | "neutral";
export interface StatusRow { label: string; value: string; tone: Tone }

const PLATFORM_NAME: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

export function platformName(platform: string): string { return PLATFORM_NAME[platform] ?? platform; }

function permissionRow(label: string, state: ComputerHostStatus["permissions"]["screen"]): StatusRow | undefined {
  if (state === "n/a") return undefined;
  if (state === "granted") return { label, value: "Granted", tone: "ok" };
  if (state === "denied") return { label, value: "Not granted", tone: "bad" };
  return { label, value: "Unknown", tone: "warn" };
}

/** Rows of the status card. */
export function statusRows(status: ComputerHostStatus): StatusRow[] {
  const rows: StatusRow[] = [];
  rows.push({ label: "Platform", value: platformName(status.platform) + (status.sessionType ? ` (${status.sessionType})` : ""), tone: "neutral" });
  rows.push({ label: "Availability", value: status.available ? "Available" : (status.reason || "Unavailable"), tone: status.available ? "ok" : "bad" });
  rows.push({ label: "Input driver", value: `${status.driver.name}${status.driver.ready ? "" : " (not ready)"}${status.driver.detail ? ` - ${status.driver.detail}` : ""}`, tone: status.driver.ready ? "ok" : "bad" });
  rows.push({ label: "Screen capture", value: status.capture.ready ? "Ready" + (status.capture.detail ? ` - ${status.capture.detail}` : "") : (status.capture.detail || "Not ready"), tone: status.capture.ready ? "ok" : "bad" });
  const screen = permissionRow("Screen recording permission", status.permissions.screen);
  if (screen) rows.push(screen);
  const access = permissionRow("Accessibility permission", status.permissions.accessibility);
  if (access) rows.push(access);
  rows.push({ label: "Displays", value: String(status.displays), tone: status.displays > 0 ? "neutral" : "bad" });
  const uacMode = status.uac?.mode ?? "off";
  rows.push({
    label: "Privileges",
    value: !status.elevated ? "Standard user" : uacMode === "off" ? "Administrator - only non-elevated windows; turn on UAC prompts for the Windows permission prompt" : "Administrator - only normal (non-elevated) windows can be controlled",
    tone: !status.elevated ? "ok" : "warn",
  });
  if (status.uac && (status.elevated || uacMode !== "off")) {
    const helper = { idle: "helper starts when a prompt shows", starting: "helper starting", ready: "helper ready", failed: "helper failed" }[status.uac.helper];
    rows.push({ label: "UAC prompts", value: uacMode === "off" ? "Off" : `${uacMode === "ask" ? "Ask" : "Allow"} - ${helper}${status.uac.detail ? ` (${status.uac.detail})` : ""}`, tone: status.uac.helper === "failed" ? "bad" : uacMode === "off" ? "neutral" : "ok" });
  }
  rows.push({ label: "Emergency stop shortcut", value: status.shortcutRegistered ? "Registered" : "Active only while a run controls the computer", tone: status.shortcutRegistered ? "ok" : "neutral" });
  rows.push({ label: "In use now", value: status.running ? "Yes - an agent run is controlling the computer" : "No", tone: status.running ? "warn" : "neutral" });
  return rows;
}

/** Plain hints derived from the status, followed by the host's own (de-duplicated). */
export function statusHints(status: ComputerHostStatus): string[] {
  const hints: string[] = [];
  if (status.elevated && (status.uac?.mode ?? "off") === "off") hints.push("OpenCursor is running as administrator. Only non-elevated windows can be controlled; turn on UAC prompts below to also answer the Windows permission prompt.");
  if (status.platform === "darwin") {
    if (status.permissions.screen === "denied") hints.push("Allow OpenCursor in System Settings > Privacy & Security > Screen Recording, then restart it.");
    if (status.permissions.accessibility === "denied") hints.push("Allow OpenCursor in System Settings > Privacy & Security > Accessibility to let it click and type.");
  }
  if (status.platform === "linux") {
    if (status.sessionType === "wayland") hints.push("Wayland sessions are not supported. Log in with an X11 session.");
    else if (!status.driver.ready) hints.push("Computer use on Linux needs X11 and xdotool (for example: sudo apt install xdotool).");
  }
  if (status.platform === "win32" && !status.driver.ready && !status.elevated) hints.push("The input helper did not start. Check that PowerShell is available and not blocked by policy.");
  for (const hint of status.hints) if (hint && !hints.includes(hint)) hints.push(hint);
  return hints;
}

// ---------------------------------------------------------------- audit

export function formatAuditTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return now - at > 18 * 3600_000 ? `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}` : time;
}

export function auditApp(entry: ComputerAuditEntry): string {
  return entry.app ? (entry.title ? `${entry.app} - ${entry.title}` : entry.app) : "";
}

/** Entries are shown newest first and capped; the host already sorts, this only guards the contract. */
export function boundAudit(entries: unknown): ComputerAuditEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is ComputerAuditEntry => !!entry && typeof entry === "object" && typeof (entry as ComputerAuditEntry).at === "number" && typeof (entry as ComputerAuditEntry).summary === "string")
    .slice(0, COMPUTER_LIMITS.auditEntries);
}

export function safePreview(url: unknown): string | undefined {
  return typeof url === "string" && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(url) && url.length < 8_000_000 ? url : undefined;
}

export function resolvedConfig(raw: Partial<ComputerUseConfig> | undefined): ComputerUseConfig {
  return { ...DEFAULT_COMPUTER_USE, ...(raw ?? {}), permissions: { ...DEFAULT_COMPUTER_USE.permissions, ...(raw?.permissions ?? {}) } };
}

/** Which audit rows to show: everything, only the ones that did not go through (denied, failed, stopped), or only the ones that did. */
export type AuditFilter = "all" | "problems" | "ok";

export function auditCounts(entries: readonly ComputerAuditEntry[]): { ok: number; problems: number } {
  let ok = 0;
  for (const entry of entries) if (entry.result === "ok") ok++;
  return { ok, problems: entries.length - ok };
}

/** Rows matching the result filter and every word of the search text (action, app, window, result and detail; case ignored). */
export function filterAudit(entries: readonly ComputerAuditEntry[], filter: AuditFilter, query: string): ComputerAuditEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (filter === "ok" && entry.result !== "ok") return false;
    if (filter === "problems" && entry.result === "ok") return false;
    if (!words.length) return true;
    const text = [entry.summary, entry.action, auditApp(entry), entry.result, entry.detail ?? ""].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
