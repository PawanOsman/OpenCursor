/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Header override rule engine (pure). Used by the webRequest dispatcher in dispatchers.ts and by the settings page "tester".
import type { HeaderRule } from "./settings";

export interface RequestCtx { url: string; method: string; /** Electron resourceType (mainFrame, xhr, image...). */ resourceType: string }
/** Headers as Electron hands them over: one value per name, or an array for multi-value response headers. */
export type HeaderMap = Record<string, string | string[]>;

/** Wildcards: `*` and `**` match any run of characters (including `/`), `?` exactly one. Case-insensitive, anchored. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (const ch of glob) out += ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${out}$`, "i");
}

export interface CompiledRule { rule: HeaderRule; test(ctx: RequestCtx): boolean }
const regexCache = new Map<string, RegExp | null>();

export function compileRule(rule: HeaderRule): CompiledRule {
  const { urlPattern, matchType, methods, resourceTypes } = rule.match;
  let urlTest: (url: string) => boolean;
  if (matchType === "regex") {
    let re = regexCache.get(urlPattern);
    if (re === undefined) { try { re = new RegExp(urlPattern, "i"); } catch { re = null; } regexCache.set(urlPattern, re); if (regexCache.size > 500) regexCache.clear(); }
    urlTest = url => !!re && re.test(url);
  } else if (matchType === "host") {
    const p = urlPattern.trim().toLowerCase();
    urlTest = url => {
      let host: string;
      try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
      if (p.startsWith("*.")) { const base = p.slice(2); return host === base || host.endsWith("." + base); }
      return host === p;
    };
  } else {
    const re = urlPattern === "*" ? /.*/ : globToRegExp(urlPattern);
    urlTest = url => re.test(url);
  }
  const m = new Set(methods.map(x => x.toUpperCase()));
  const t = new Set(resourceTypes);
  return { rule, test: ctx => urlTest(ctx.url) && (!m.size || m.has(ctx.method.toUpperCase())) && (!t.size || t.has(ctx.resourceType)) };
}

export function compileRules(rules: readonly HeaderRule[], side: "request" | "response"): CompiledRule[] {
  return rules.filter(r => r.enabled && r.side === side).map(compileRule);
}

const findKey = (headers: HeaderMap, name: string) => Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());

/** Applies matching rules in list order (later rules win). Returns a new map; `changed` says whether anything differed. */
export function applyRules(headers: HeaderMap, compiled: readonly CompiledRule[], ctx: RequestCtx, side: "request" | "response"): { headers: HeaderMap; changed: boolean } {
  let out: HeaderMap | undefined;
  const write = (): HeaderMap => out ??= { ...headers };
  for (const { rule, test } of compiled) {
    if (!test(ctx)) continue;
    for (const o of rule.ops) {
      const key = findKey(out ?? headers, o.header);
      if (o.op === "remove") {
        if (key === undefined) continue;
        if (o.value) {
          // Optional value filter: remove only when the current value matches.
          const cur = (out ?? headers)[key];
          const text = Array.isArray(cur) ? cur.join(", ") : cur;
          let match = text.includes(o.value);
          try { match = new RegExp(o.value, "i").test(text); } catch { /* literal contains */ }
          if (!match) continue;
        }
        delete write()[key];
      } else if (o.op === "set") {
        const target = write();
        if (key !== undefined) delete target[key];
        target[o.header] = side === "response" ? [o.value] : o.value;
      } else {
        const target = write();
        if (key === undefined) { target[o.header] = side === "response" ? [o.value] : o.value; continue; }
        const cur = target[key];
        if (Array.isArray(cur)) target[key] = [...cur, o.value];
        else if (side === "response" && o.header.toLowerCase() === "set-cookie") target[key] = [cur, o.value];
        else target[key] = `${cur}, ${o.value}`;
      }
    }
  }
  return { headers: out ?? headers, changed: !!out };
}

/** Pretty text of a rule's matching, for the list row. */
export function describeMatch(rule: HeaderRule): string {
  const parts = [rule.match.urlPattern || "*"];
  if (rule.match.methods.length) parts.push(rule.match.methods.join("/"));
  if (rule.match.resourceTypes.length) parts.push(rule.match.resourceTypes.join("/"));
  return parts.join(" | ");
}
export function describeOps(rule: HeaderRule): string {
  return rule.ops.map(o => o.op === "remove" ? `remove ${o.header}` : `${o.op} ${o.header}: ${o.value.length > 40 ? o.value.slice(0, 40) + "…" : o.value}`).join("; ");
}

/** Import/export: the file format is `{ "rules": HeaderRule[] }` or a bare array. */
export function exportRules(rules: readonly HeaderRule[]): string { return JSON.stringify({ format: "opencursor-header-rules", version: 1, rules }, null, 2); }
