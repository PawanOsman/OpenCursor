/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure helpers of Settings > Browser (no React, no vscode): list editing, header rule drafts, cookie grouping, formatting.
import { FORBIDDEN_HEADERS, validateHeaderRule, type HeaderRule } from "@opencursor/core/agent/browser/settings";

export const PAGES = [
  { id: "general", label: "General" },
  { id: "useragent", label: "User agent" },
  { id: "network", label: "Network & proxy" },
  { id: "headers", label: "Headers" },
  { id: "cookies", label: "Cookies" },
  { id: "sites", label: "Site permissions" },
  { id: "privacy", label: "Privacy & security" },
  { id: "downloads", label: "Downloads" },
  { id: "agent", label: "Agent access" },
  { id: "advanced", label: "Advanced" },
] as const;
export type PageId = (typeof PAGES)[number]["id"];
export const isPageId = (v: unknown): v is PageId => PAGES.some(p => p.id === v);

/** Text area <-> list: one entry per line, blanks and duplicates dropped. */
export const parseLines = (text: string): string[] => [...new Set(text.split(/\r?\n/).map(l => l.trim()).filter(Boolean))];
export const joinLines = (list: readonly string[]): string => list.join("\n");

// ---------------------------------------------------------------- header rules

export function emptyRule(): HeaderRule {
  return {
    id: `hr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, enabled: true, name: "New rule", description: "", side: "request",
    match: { urlPattern: "*", matchType: "glob", methods: [], resourceTypes: [] }, ops: [{ op: "set", header: "", value: "" }],
  };
}

/** Moves a rule one place up (-1) or down (+1); order is the application order (later wins). */
export function moveRule<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const out = [...list];
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

/** Errors shown in the rule editor; empty = can be saved. */
export function ruleErrors(rule: HeaderRule): string[] {
  const errors = validateHeaderRule(rule);
  if (!rule.name.trim()) errors.unshift("Give the rule a name");
  return [...new Set(errors)];
}
export const isForbiddenHeader = (name: string): boolean => FORBIDDEN_HEADERS.has(name.trim().toLowerCase());

export function upsertRule(rules: readonly HeaderRule[], rule: HeaderRule): HeaderRule[] {
  return rules.some(r => r.id === rule.id) ? rules.map(r => r.id === rule.id ? rule : r) : [...rules, rule];
}

// ---------------------------------------------------------------- cookies

export interface CookieRow { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite?: string; expires: number; session: boolean }

export function cookieGroups(cookies: readonly CookieRow[]): { domain: string; cookies: CookieRow[] }[] {
  const map = new Map<string, CookieRow[]>();
  for (const c of cookies) {
    const key = c.domain.replace(/^\./, "").toLowerCase() || "(no domain)";
    (map.get(key) ?? map.set(key, []).get(key)!).push(c);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([domain, list]) => ({ domain, cookies: list.sort((a, b) => a.name.localeCompare(b.name)) }));
}
export function formatExpiry(c: Pick<CookieRow, "expires" | "session">): string {
  if (c.session || !c.expires) return "Session";
  const d = new Date(c.expires);
  return Number.isNaN(d.getTime()) ? "Session" : d.toISOString().slice(0, 16).replace("T", " ");
}
export const cookieKey = (c: Pick<CookieRow, "name" | "domain" | "path">): string => `${c.domain}|${c.path}|${c.name}`;

// ---------------------------------------------------------------- formatting

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** Number text field -> clamped integer; undefined while the text is not a number. */
export function parseIntIn(text: string, min: number, max: number): number | undefined {
  if (!/^-?\d+$/.test(text.trim())) return undefined;
  return Math.min(max, Math.max(min, Number(text.trim())));
}

export interface ProxyTestResult { ok: boolean; status?: number; ms?: number; resolved?: string; kind?: string; message: string; detail?: string }
