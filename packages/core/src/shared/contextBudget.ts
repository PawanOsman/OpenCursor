/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Token range a typed context budget must fall in. No `max` = the model's window is unknown. */
export interface CustomContextRange {
  min: number;
  max?: number;
}

/** Smallest budget that can be typed. Catches a missing unit ("32" for 32k) before it reaches the agent loop. */
export const MIN_CUSTOM_CONTEXT = 4_096;

/** Tokens in a typed size: "262144", "262,144", "256k" or "1.5m". Undefined when it is not a size. */
export function parseTypedContext(text: string): number | undefined {
  const compact = text.trim().toLowerCase();
  // Only thousands separators are dropped, so a decimal comma ("1,5m") is rejected instead of read as 15m.
  const plain = /^\d{1,3}(,\d{3})+$/.test(compact) ? compact.replace(/,/g, "") : compact;
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/.exec(plain);
  if (!match) return undefined;
  const tokens = Math.floor(Number(match[1]) * (match[2] === "m" ? 1_000_000 : match[2] === "k" ? 1_000 : 1));
  return Number.isSafeInteger(tokens) ? tokens : undefined;
}

export function contextInRange(tokens: number | undefined, range: CustomContextRange): tokens is number {
  return tokens !== undefined && tokens >= range.min && (range.max === undefined || tokens <= range.max);
}

/** Whether a select option may hold `value`: a listed value, or a custom size inside the option's range. */
export function acceptsSelectValue(option: { values?: string[]; custom?: CustomContextRange }, value: string): boolean {
  if (!option.values || option.values.includes(value)) return true;
  return !!option.custom && contextInRange(parseTypedContext(value), option.custom);
}
