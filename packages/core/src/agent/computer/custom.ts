/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Per-session "Custom" Computer-use rules: the subset of ComputerUseConfig a single session may override. Everything that is
// owned by the desktop host as a whole (master switch, screenshot folder, indicator, audit log, emergency shortcut,
// inactivity timeout, capture backend, "reconfirm Full access") stays global in Settings > Computer use. Pure (no Node), so
// the webview, the sidebar provider and the tests share it.
import {
  COMPUTER_ACTIONS, COMPUTER_LIMITS, DEFAULT_COMPUTER_USE,
  type ComputerAction, type ComputerApprovalMode, type ComputerAutoScreenshot, type ComputerDisplayScope, type ComputerPermission, type ComputerPointerMotion, type ComputerUseConfig,
} from "./types";
import { clampLimit, isUnlimitable } from "./limits";

/** Approval modes a Custom rule set can be based on (Full access is its own top-level choice with its own confirmation). */
export type ComputerCustomApproval = Exclude<ComputerApprovalMode, "full">;

export const COMPUTER_CUSTOM_BOOLEANS = [
  "allowSelf", "allowTerminals", "blockPasswordFields", "blockLaunchers", "blockWinKeys", "blockDangerousChords",
  "requireKnownWindow", "closeNeedsAllowlist", "maskProtectedApps",
] as const;
export const COMPUTER_CUSTOM_NUMBERS = [
  "maxActionsPerRun", "maxActionsPerMinute", "maxTypeChars", "maxClipboardChars", "maxScrollTicks", "maxWaitSeconds", "maxHoldSeconds",
  "stepDelayMs", "maxEdge", "quality", "maxBatchActions",
] as const;
export const COMPUTER_CUSTOM_LISTS = ["allowedApps", "deniedApps", "blockedApps"] as const;

export type ComputerCustomBoolean = typeof COMPUTER_CUSTOM_BOOLEANS[number];
export type ComputerCustomNumber = typeof COMPUTER_CUSTOM_NUMBERS[number];
export type ComputerCustomList = typeof COMPUTER_CUSTOM_LISTS[number];

/** A complete set of per-session rules. Always whole: a partial set would silently inherit later changes of the global ones. */
export type ComputerCustomRules =
  {
    approval: ComputerCustomApproval; permissions: Record<ComputerAction, ComputerPermission>;
    autoScreenshot: ComputerAutoScreenshot; pointerMotion: ComputerPointerMotion; displayScope: ComputerDisplayScope; displays: string[];
  }
  & Record<ComputerCustomBoolean, boolean> & Record<ComputerCustomNumber, number> & Record<ComputerCustomList, string[]>;

/** Config keys a Custom rule set covers (the editor shows only these). */
export const COMPUTER_CUSTOM_KEYS: ReadonlySet<keyof ComputerUseConfig> = new Set<keyof ComputerUseConfig>([
  "permissions", ...COMPUTER_CUSTOM_BOOLEANS, ...COMPUTER_CUSTOM_NUMBERS, ...COMPUTER_CUSTOM_LISTS,
  "autoScreenshot", "pointerMotion", "displayScope", "displays",
]);

const NUMBER_RANGE: Record<ComputerCustomNumber, readonly [number, number]> = {
  maxActionsPerRun: COMPUTER_LIMITS.maxActionsPerRun,
  maxActionsPerMinute: COMPUTER_LIMITS.maxActionsPerMinute,
  maxTypeChars: [1, COMPUTER_LIMITS.typeChars],
  maxClipboardChars: [100, COMPUTER_LIMITS.clipboardChars],
  maxScrollTicks: COMPUTER_LIMITS.scrollTicks,
  maxWaitSeconds: [1, COMPUTER_LIMITS.waitSeconds[1]],
  maxHoldSeconds: [1, COMPUTER_LIMITS.holdSeconds[1]],
  stepDelayMs: COMPUTER_LIMITS.stepDelayMs,
  maxEdge: COMPUTER_LIMITS.maxEdge,
  quality: COMPUTER_LIMITS.quality,
  maxBatchActions: COMPUTER_LIMITS.maxBatchActions,
};

const PERMISSIONS: readonly string[] = ["allow", "ask", "deny"];

function list(value: unknown, fallback: readonly string[]): string[] {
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

function idList(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !/^[\w.:-]{1,64}$/.test(item) || out.includes(item)) continue;
    out.push(item);
    if (out.length >= 16) break;
  }
  return out;
}

/** Runs on rules stored before display scope / auto-screenshot existed: a stored boolean screenshotAfterAction maps onto autoScreenshot. */
function legacyAutoScreenshot(v: Record<string, unknown>): ComputerAutoScreenshot | undefined {
  if (v.autoScreenshot === "off" || v.autoScreenshot === "on-change" || v.autoScreenshot === "always") return v.autoScreenshot;
  if (v.screenshotAfterAction === false) return "off";
  return undefined;
}

/** The rules a session starts from when the user opens Custom: the current global configuration (Full access reads as "ask"). */
export function customFromGlobal(global: ComputerUseConfig): ComputerCustomRules {
  return normalizeComputerCustom(global, DEFAULT_COMPUTER_USE);
}

/**
 * Coerces untrusted input (a webview message, stored data) into a complete rule set. Anything missing or invalid falls back to
 * `fallback`; numbers are clamped into their allowed range (0 = Unlimited where allowed); lists are trimmed, de-duplicated and bounded.
 */
export function normalizeComputerCustom(raw: unknown, fallback: ComputerUseConfig | ComputerCustomRules = DEFAULT_COMPUTER_USE): ComputerCustomRules {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const base = fallback as ComputerCustomRules & ComputerUseConfig;
  const stored = v.permissions && typeof v.permissions === "object" && !Array.isArray(v.permissions) ? v.permissions as Record<string, unknown> : {};
  const permissions = {} as Record<ComputerAction, ComputerPermission>;
  for (const action of COMPUTER_ACTIONS) {
    const value = stored[action];
    permissions[action] = typeof value === "string" && PERMISSIONS.includes(value) ? value as ComputerPermission : base.permissions?.[action] ?? DEFAULT_COMPUTER_USE.permissions[action];
  }
  const out = {
    approval: v.approval === "ask" || v.approval === "new-apps" || v.approval === "auto" ? v.approval
      : base.approval === "ask" || base.approval === "new-apps" || base.approval === "auto" ? base.approval : "ask",
    permissions,
  } as ComputerCustomRules;
  for (const key of COMPUTER_CUSTOM_BOOLEANS) out[key] = typeof v[key] === "boolean" ? v[key] as boolean : typeof base[key] === "boolean" ? base[key] : DEFAULT_COMPUTER_USE[key];
  for (const key of COMPUTER_CUSTOM_NUMBERS) {
    const value = typeof v[key] === "number" && Number.isFinite(v[key]) ? v[key] as number : typeof base[key] === "number" ? base[key] : DEFAULT_COMPUTER_USE[key];
    out[key] = clampLimit(value, NUMBER_RANGE[key], DEFAULT_COMPUTER_USE[key], isUnlimitable(key));
  }
  // Pre-v2 rule sets (no autoScreenshot yet) carry the old default pause of 400 ms, which was never a choice: it becomes the new default, like the global settings.
  if (v.autoScreenshot === undefined && v.stepDelayMs === 400) out.stepDelayMs = DEFAULT_COMPUTER_USE.stepDelayMs;
  for (const key of COMPUTER_CUSTOM_LISTS) out[key] = list(v[key], Array.isArray(v[key]) ? [] : base[key] ?? DEFAULT_COMPUTER_USE[key]);
  out.autoScreenshot = legacyAutoScreenshot(v) ?? (base.autoScreenshot === "off" || base.autoScreenshot === "on-change" || base.autoScreenshot === "always" ? base.autoScreenshot : DEFAULT_COMPUTER_USE.autoScreenshot);
  out.pointerMotion = v.pointerMotion === "instant" || v.pointerMotion === "smooth" ? v.pointerMotion : base.pointerMotion === "smooth" ? "smooth" : DEFAULT_COMPUTER_USE.pointerMotion;
  const storedScope = v.displayScope === "primary" || v.displayScope === "all" || v.displayScope === "custom" ? v.displayScope : undefined;
  const baseScope = base.displayScope === "primary" || base.displayScope === "all" || base.displayScope === "custom" ? base.displayScope : DEFAULT_COMPUTER_USE.displayScope;
  out.displayScope = storedScope ?? baseScope;
  out.displays = idList(v.displays, storedScope ? [] : base.displays ?? []);
  if (out.displayScope === "custom" && out.displays.length === 0) out.displayScope = "primary";
  return out;
}

/** The rules laid over the global configuration. Full access is never reachable through Custom rules. */
export function applyComputerCustom(global: ComputerUseConfig, custom: ComputerCustomRules): ComputerUseConfig {
  const rules = normalizeComputerCustom(custom, global);
  const permissions = rules.permissions;
  return {
    ...global,
    ...rules,
    approval: rules.approval,
    fullAccessAcknowledged: false,
    permissions,
    // Legacy mirrors derived from the new keys, so older readers of the merged settings keep working.
    display: rules.displayScope === "custom" ? rules.displays[0] ?? "" : "",
    screenshotAfterAction: rules.autoScreenshot !== "off",
    clipboardAccess: permissions.read_clipboard !== "deny" || permissions.write_clipboard !== "deny",
    allowLaunch: permissions.focus_window !== "deny" || permissions.open_application !== "deny",
  };
}

export function sameComputerCustom(a: ComputerCustomRules, b: ComputerCustomRules): boolean {
  return JSON.stringify(normalizeComputerCustom(a)) === JSON.stringify(normalizeComputerCustom(b));
}
