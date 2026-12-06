/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "Unlimited" for Computer-use limits. Convention: the stored number 0 means Unlimited, for the keys in UNLIMITABLE_KEYS only.
// Pure (no Node), shared by the core resolver, the desktop host and the settings UI.

export const COMPUTER_UNLIMITED = 0;

export type ComputerLimitKey =
  | "maxActionsPerRun" | "maxActionsPerMinute" | "maxTypeChars" | "maxClipboardChars" | "maxScrollTicks"
  | "maxWaitSeconds" | "maxHoldSeconds" | "inactivityTimeoutSec" | "maxBatchActions" | "maxEdge";

export const UNLIMITABLE_KEYS: readonly ComputerLimitKey[] = [
  "maxActionsPerRun", "maxActionsPerMinute", "maxTypeChars", "maxClipboardChars", "maxScrollTicks",
  "maxWaitSeconds", "maxHoldSeconds", "inactivityTimeoutSec", "maxBatchActions", "maxEdge",
];

export const isUnlimitable = (key: string): key is ComputerLimitKey => (UNLIMITABLE_KEYS as readonly string[]).includes(key);

export const isUnlimited = (n: number | undefined): boolean => n === COMPUTER_UNLIMITED;

/** 0 -> Infinity, else n. For comparisons only; never serialise the result. */
export const limitValue = (n: number): number => n === COMPUTER_UNLIMITED ? Infinity : n;

/** Internal safety ceilings applied when a per-call limit is Unlimited. They are never shown as a setting. */
export const UNLIMITED_CEILINGS = {
  typeChars: 1_000_000,
  clipboardChars: 5_000_000,
  scrollTicks: 1000,
  waitSeconds: 3600,
  holdSeconds: 600,
  batchActions: 500,
  /** Longest a single type call may take when unlimited, ms. */
  typeMs: 10 * 60_000,
} as const;

/** Clamps `value` into `range`; 0 passes through only for unlimitable keys. Non-numbers give `fallback`. */
export function clampLimit(value: unknown, range: readonly [number, number], fallback: number, unlimitable: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  // Only an exact 0 is Unlimited: 0.4 rounds to 0 but is a mistyped small number, which clamps to the minimum.
  if (unlimitable && value === COMPUTER_UNLIMITED) return COMPUTER_UNLIMITED;
  const n = Math.round(value);
  return Math.min(range[1], Math.max(range[0], n));
}
