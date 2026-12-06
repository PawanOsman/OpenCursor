/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Browser data model: defaults and the pure normaliser that validates whatever was read from disk or sent by the page.
// No Electron, no I/O. Secrets (proxy password) never live in this object.
import type { DomainMode, PrivateNetworkPolicy } from "./domainMatch";

export interface HeaderOp { op: "set" | "append" | "remove"; header: string; value: string }
export interface HeaderRule {
  id: string; enabled: boolean; name: string; description: string;
  side: "request" | "response";
  match: { urlPattern: string; matchType: "glob" | "regex" | "host"; methods: string[]; resourceTypes: string[] };
  ops: HeaderOp[];
}
export interface ProxyEndpoint { host: string; port: number }
export type PermissionMode = "ask" | "allow" | "block";
export const PERMISSION_NAMES = ["geolocation", "camera", "microphone", "notifications", "clipboardRead", "fullscreen", "midi", "pointerLock"] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];
export interface SiteOverrides { javascript?: boolean; images?: boolean; popups?: "block" | "userGesture" | "allow"; permissions?: Partial<Record<PermissionName, PermissionMode>> }
export interface SearchEngine { id: string; name: string; urlTemplate: string }

export interface BrowserSettings {
  version: 1;
  agent: { enabled: boolean; showWhileWorking: boolean; mode: DomainMode; allow: string[]; deny: string[]; privateNetworks: PrivateNetworkPolicy; maxActionsPerMinute: number; snapshotMaxChars: number; actionTimeoutMs: number; /** Lets the agent open tabs in the built-in persistent profile (the user's signed-in sessions). */ allowPersistentProfile: boolean };
  general: { startPage: string; newTabPage: "blank" | "startPage" | "servers"; searchEngine: SearchEngine; engines: SearchEngine[]; openLinks: "newTab" | "sameTab" };
  userAgent: { mode: "default" | "preset" | "custom"; presetId: string; custom: string; hideElectron: boolean; acceptLanguage: string };
  proxy: { mode: "none" | "system" | "manual" | "pac"; http: ProxyEndpoint; https: ProxyEndpoint; socks: ProxyEndpoint; socksVersion: 4 | 5; username: string; hasPassword: boolean; bypass: string[]; pacUrl: string };
  headers: HeaderRule[];
  cookies: { thirdParty: "allow" | "blockTracking" | "block"; clearOnExit: boolean; clearOnExitExceptions: string[]; perDomain: { pattern: string; mode: "allow" | "session" | "block" }[] };
  site: { defaults: { javascript: boolean; images: boolean; popups: "block" | "userGesture" | "allow"; permissions: Record<PermissionName, PermissionMode> }; rules: ({ pattern: string } & SiteOverrides)[] };
  certificates: { policy: "block" | "warn" | "allowLocalhost"; allowHosts: string[] };
  downloads: { mode: "block" | "ask" | "auto"; folder: string };
  locale: { timezone: string; geolocation: { lat: number; lon: number; accuracy: number } | null; languages: string; dnt: boolean; gpc: boolean };
  network: { dnsOverrides: { host: string; ip: string }[]; webrtc: "default" | "publicOnly" | "proxied" | "disabled"; cacheSizeMB: number };
  privacy: { defaultStorage: "ephemeral" | "persistent"; profiles: { name: string; agentAccess: boolean }[]; devtools: boolean };
}

export const DEFAULT_ENGINES: SearchEngine[] = [
  { id: "duckduckgo", name: "DuckDuckGo", urlTemplate: "https://duckduckgo.com/?q=%s" },
  { id: "google", name: "Google", urlTemplate: "https://www.google.com/search?q=%s" },
  { id: "bing", name: "Bing", urlTemplate: "https://www.bing.com/search?q=%s" },
  { id: "brave", name: "Brave Search", urlTemplate: "https://search.brave.com/search?q=%s" },
];

export const LIMITS = { rules: 200, headerValue: 8192, patterns: 200, patternChars: 300, cookieRules: 200, dns: 100, profiles: 12 } as const;

export function defaultBrowserSettings(): BrowserSettings {
  const perms = Object.fromEntries(PERMISSION_NAMES.map(n => [n, "block"])) as Record<PermissionName, PermissionMode>;
  return {
    version: 1,
    agent: { enabled: true, showWhileWorking: true, mode: "allowAllExceptDenied", allow: [], deny: [], privateNetworks: "ask", maxActionsPerMinute: 0, snapshotMaxChars: 30_000, actionTimeoutMs: 5000, allowPersistentProfile: false },
    general: { startPage: "", newTabPage: "blank", searchEngine: DEFAULT_ENGINES[0], engines: [], openLinks: "newTab" },
    userAgent: { mode: "default", presetId: "chrome-win", custom: "", hideElectron: true, acceptLanguage: "" },
    proxy: { mode: "none", http: { host: "", port: 0 }, https: { host: "", port: 0 }, socks: { host: "", port: 0 }, socksVersion: 5, username: "", hasPassword: false, bypass: ["<local>"], pacUrl: "" },
    headers: [],
    cookies: { thirdParty: "allow", clearOnExit: false, clearOnExitExceptions: [], perDomain: [] },
    site: { defaults: { javascript: true, images: true, popups: "userGesture", permissions: perms }, rules: [] },
    certificates: { policy: "allowLocalhost", allowHosts: [] },
    downloads: { mode: "block", folder: "" },
    locale: { timezone: "", geolocation: null, languages: "", dnt: false, gpc: false },
    network: { dnsOverrides: [], webrtc: "default", cacheSizeMB: 0 },
    privacy: { defaultStorage: "ephemeral", profiles: [], devtools: true },
  };
}

// ---------------------------------------------------------------- normalisation helpers

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number, fallback = ""): string => typeof v === "string" ? v.slice(0, max) : fallback;
const bool = (v: unknown, fallback: boolean): boolean => typeof v === "boolean" ? v : fallback;
const int = (v: unknown, min: number, max: number, fallback: number): number => typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
const oneOf = <T extends string | number>(v: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(v as T) ? v as T : fallback;
const list = (v: unknown, max: number = LIMITS.patterns, len: number = LIMITS.patternChars): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map(x => x.trim().slice(0, len)).filter(Boolean))].slice(0, max) : [];

/** Headers Chromium owns: overriding them breaks requests or is silently ignored. */
export const FORBIDDEN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive", "proxy-authorization", "proxy-connection", "expect"]);
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,200}$/;
export const RESOURCE_TYPES = ["mainFrame", "subFrame", "stylesheet", "script", "image", "font", "object", "xhr", "ping", "cspReport", "media", "webSocket", "other"] as const;
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export function normalizeHeaderRule(raw: unknown, index = 0): HeaderRule | undefined {
  if (!isObj(raw)) return undefined;
  const m = isObj(raw.match) ? raw.match : {};
  const ops: HeaderOp[] = [];
  for (const o of Array.isArray(raw.ops) ? raw.ops.slice(0, 20) : []) {
    if (!isObj(o)) continue;
    const header = str(o.header, 200).trim();
    const op = oneOf(o.op, ["set", "append", "remove"] as const, "set");
    if (!HEADER_NAME.test(header) || FORBIDDEN_HEADERS.has(header.toLowerCase())) continue;
    ops.push({ op, header, value: str(o.value, LIMITS.headerValue) });
  }
  if (!ops.length) return undefined;
  const methods = list(m.methods, 10, 10).map(x => x.toUpperCase()).filter(x => (HTTP_METHODS as readonly string[]).includes(x));
  const resourceTypes = list(m.resourceTypes, 20, 20).filter(x => (RESOURCE_TYPES as readonly string[]).includes(x));
  return {
    id: str(raw.id, 40) || `hr_${index}_${Math.random().toString(36).slice(2, 8)}`,
    enabled: bool(raw.enabled, true), name: str(raw.name, 120) || "Header rule", description: str(raw.description, 400),
    side: oneOf(raw.side, ["request", "response"] as const, "request"),
    match: { urlPattern: str(m.urlPattern, 500) || "*", matchType: oneOf(m.matchType, ["glob", "regex", "host"] as const, "glob"), methods, resourceTypes },
    ops,
  };
}

/** Validation errors for a rule the page is about to save (the normaliser silently drops, the UI wants reasons). */
export function validateHeaderRule(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return ["rule must be an object"];
  const m = isObj(raw.match) ? raw.match : {};
  if (!str(m.urlPattern, 500).trim()) errors.push("URL pattern is required");
  if (m.matchType === "regex") { try { new RegExp(str(m.urlPattern, 500)); } catch { errors.push("URL pattern is not a valid regular expression"); } }
  const ops = Array.isArray(raw.ops) ? raw.ops : [];
  if (!ops.length) errors.push("add at least one header action");
  for (const o of ops) {
    if (!isObj(o)) continue;
    const h = str(o.header, 200).trim();
    if (!HEADER_NAME.test(h)) errors.push(`"${h}" is not a valid header name`);
    else if (FORBIDDEN_HEADERS.has(h.toLowerCase())) errors.push(`${h} is managed by the browser and cannot be changed`);
    if (typeof o.value === "string" && o.value.length > LIMITS.headerValue) errors.push(`value of ${h} is longer than ${LIMITS.headerValue} characters`);
  }
  return errors;
}

const normEndpoint = (v: unknown): ProxyEndpoint => isObj(v) ? { host: str(v.host, 253).trim(), port: int(v.port, 0, 65535, 0) } : { host: "", port: 0 };
const normEngine = (v: unknown): SearchEngine | undefined => {
  if (!isObj(v)) return undefined;
  const urlTemplate = str(v.urlTemplate, 500);
  if (!/^https?:\/\//i.test(urlTemplate) || !urlTemplate.includes("%s")) return undefined;
  return { id: str(v.id, 40) || "custom", name: str(v.name, 60) || "Custom", urlTemplate };
};
const normOverrides = (v: Record<string, unknown>): SiteOverrides => {
  const out: SiteOverrides = {};
  if (typeof v.javascript === "boolean") out.javascript = v.javascript;
  if (typeof v.images === "boolean") out.images = v.images;
  if (v.popups === "block" || v.popups === "userGesture" || v.popups === "allow") out.popups = v.popups;
  if (isObj(v.permissions)) {
    const p: Partial<Record<PermissionName, PermissionMode>> = {};
    for (const n of PERMISSION_NAMES) { const x = v.permissions[n]; if (x === "ask" || x === "allow" || x === "block") p[n] = x; }
    if (Object.keys(p).length) out.permissions = p;
  }
  return out;
};

/** Validates arbitrary input into a complete settings object: unknown keys dropped, bad values replaced by defaults, ranges clamped. */
export function normalizeBrowserSettings(raw: unknown): BrowserSettings {
  const d = defaultBrowserSettings();
  if (!isObj(raw)) return d;
  const a = isObj(raw.agent) ? raw.agent : {};
  const g = isObj(raw.general) ? raw.general : {};
  const u = isObj(raw.userAgent) ? raw.userAgent : {};
  const p = isObj(raw.proxy) ? raw.proxy : {};
  const c = isObj(raw.cookies) ? raw.cookies : {};
  const s = isObj(raw.site) ? raw.site : {};
  const sd = isObj(s.defaults) ? s.defaults : {};
  const ce = isObj(raw.certificates) ? raw.certificates : {};
  const dl = isObj(raw.downloads) ? raw.downloads : {};
  const lo = isObj(raw.locale) ? raw.locale : {};
  const ne = isObj(raw.network) ? raw.network : {};
  const pr = isObj(raw.privacy) ? raw.privacy : {};

  const perms = { ...d.site.defaults.permissions };
  const dp = isObj(sd.permissions) ? sd.permissions : {};
  for (const n of PERMISSION_NAMES) perms[n] = oneOf(dp[n], ["ask", "allow", "block"] as const, perms[n]);

  const geo = isObj(lo.geolocation) && typeof lo.geolocation.lat === "number" && typeof lo.geolocation.lon === "number"
    ? { lat: Math.min(90, Math.max(-90, lo.geolocation.lat)), lon: Math.min(180, Math.max(-180, lo.geolocation.lon)), accuracy: int(lo.geolocation.accuracy, 1, 100000, 100) } : null;

  const engine = normEngine(g.searchEngine) ?? d.general.searchEngine;
  const engines = (Array.isArray(g.engines) ? g.engines.slice(0, 20) : []).map(normEngine).filter((x): x is SearchEngine => !!x);
  const dns = (Array.isArray(ne.dnsOverrides) ? ne.dnsOverrides.slice(0, LIMITS.dns) : []).flatMap(x => {
    if (!isObj(x)) return [];
    const host = str(x.host, 253).trim().toLowerCase(), ip = str(x.ip, 64).trim();
    return /^[a-z0-9*.-]+$/.test(host) && /[a-z0-9]/.test(host) && (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || /^[0-9a-f:]+$/i.test(ip) && ip.includes(":")) ? [{ host, ip }] : [];
  });
  const profiles = (Array.isArray(pr.profiles) ? pr.profiles.slice(0, LIMITS.profiles) : []).flatMap(x =>
    isObj(x) && /^[a-z0-9-]{1,24}$/.test(str(x.name, 24)) ? [{ name: str(x.name, 24), agentAccess: bool(x.agentAccess, false) }] : []);
  const rules = (Array.isArray(s.rules) ? s.rules.slice(0, LIMITS.rules) : []).flatMap(x => isObj(x) && str(x.pattern, LIMITS.patternChars).trim() ? [{ pattern: str(x.pattern, LIMITS.patternChars).trim(), ...normOverrides(x) }] : []);
  const perDomain = (Array.isArray(c.perDomain) ? c.perDomain.slice(0, LIMITS.cookieRules) : []).flatMap(x =>
    isObj(x) && str(x.pattern, LIMITS.patternChars).trim() ? [{ pattern: str(x.pattern, LIMITS.patternChars).trim(), mode: oneOf(x.mode, ["allow", "session", "block"] as const, "allow") }] : []);

  return {
    version: 1,
    agent: {
      enabled: bool(a.enabled, d.agent.enabled), showWhileWorking: bool(a.showWhileWorking, d.agent.showWhileWorking),
      mode: oneOf(a.mode, ["allowAllExceptDenied", "allowedOnly", "askUnlisted"] as const, d.agent.mode),
      allow: list(a.allow), deny: list(a.deny),
      privateNetworks: oneOf(a.privateNetworks, ["allow", "ask", "deny"] as const, d.agent.privateNetworks),
      maxActionsPerMinute: int(a.maxActionsPerMinute, 0, 10_000, 0), snapshotMaxChars: int(a.snapshotMaxChars, 2000, 200_000, d.agent.snapshotMaxChars), actionTimeoutMs: int(a.actionTimeoutMs, 500, 120_000, d.agent.actionTimeoutMs),
      allowPersistentProfile: bool(a.allowPersistentProfile, false),
    },
    general: {
      startPage: str(g.startPage, 2048).trim(), newTabPage: oneOf(g.newTabPage, ["blank", "startPage", "servers"] as const, d.general.newTabPage),
      searchEngine: engine, engines, openLinks: oneOf(g.openLinks, ["newTab", "sameTab"] as const, d.general.openLinks),
    },
    userAgent: { mode: oneOf(u.mode, ["default", "preset", "custom"] as const, "default"), presetId: str(u.presetId, 40) || d.userAgent.presetId, custom: str(u.custom, 1000).replace(/[\r\n]/g, ""), hideElectron: bool(u.hideElectron, true), acceptLanguage: str(u.acceptLanguage, 200).replace(/[\r\n]/g, "") },
    proxy: {
      mode: oneOf(p.mode, ["none", "system", "manual", "pac"] as const, "none"), http: normEndpoint(p.http), https: normEndpoint(p.https), socks: normEndpoint(p.socks),
      socksVersion: oneOf(p.socksVersion, [4, 5] as const, 5), username: str(p.username, 200), hasPassword: bool(p.hasPassword, false),
      bypass: Array.isArray(p.bypass) ? list(p.bypass) : d.proxy.bypass, pacUrl: str(p.pacUrl, 2048).trim(),
    },
    headers: (Array.isArray(raw.headers) ? raw.headers.slice(0, LIMITS.rules) : []).map(normalizeHeaderRule).filter((x): x is HeaderRule => !!x),
    cookies: { thirdParty: oneOf(c.thirdParty, ["allow", "blockTracking", "block"] as const, "allow"), clearOnExit: bool(c.clearOnExit, false), clearOnExitExceptions: list(c.clearOnExitExceptions), perDomain },
    site: {
      defaults: { javascript: bool(sd.javascript, true), images: bool(sd.images, true), popups: oneOf(sd.popups, ["block", "userGesture", "allow"] as const, "userGesture"), permissions: perms },
      rules,
    },
    certificates: { policy: oneOf(ce.policy, ["block", "warn", "allowLocalhost"] as const, "allowLocalhost"), allowHosts: list(ce.allowHosts) },
    downloads: { mode: oneOf(dl.mode, ["block", "ask", "auto"] as const, "block"), folder: str(dl.folder, 1024) },
    locale: { timezone: str(lo.timezone, 64).trim(), geolocation: geo, languages: str(lo.languages, 200).replace(/[\r\n]/g, ""), dnt: bool(lo.dnt, false), gpc: bool(lo.gpc, false) },
    network: { dnsOverrides: dns, webrtc: oneOf(ne.webrtc, ["default", "publicOnly", "proxied", "disabled"] as const, "default"), cacheSizeMB: int(ne.cacheSizeMB, 0, 20_000, 0) },
    privacy: { defaultStorage: oneOf(pr.defaultStorage, ["ephemeral", "persistent"] as const, "ephemeral"), profiles, devtools: bool(pr.devtools, true) },
  };
}

/** Shallow section merge used by the settings page RPC: `patch` replaces whole top-level sections it names. */
export function applyPatch(current: BrowserSettings, patch: unknown): BrowserSettings {
  if (!isObj(patch)) return current;
  const next: Record<string, unknown> = { ...current };
  for (const key of Object.keys(current)) {
    if (key === "version" || !(key in patch)) continue;
    const incoming = patch[key];
    next[key] = isObj(incoming) && isObj((current as unknown as Record<string, unknown>)[key]) ? { ...(current as unknown as Record<string, unknown>)[key] as object, ...incoming } : incoming;
  }
  return normalizeBrowserSettings(next);
}

/** The subset mirrored to startup.json so main.ts can set Chromium switches before app.whenReady(). */
export function startupSwitches(s: BrowserSettings): { hostResolverRules: string; diskCacheSizeBytes: number; webrtcPolicy: string } {
  return {
    hostResolverRules: s.network.dnsOverrides.map(o => `MAP ${o.host} ${o.ip.includes(":") ? `[${o.ip}]` : o.ip}`).join(", "),
    diskCacheSizeBytes: s.network.cacheSizeMB * 1024 * 1024,
    webrtcPolicy: s.network.webrtc,
  };
}

/** Compose the address-bar search URL for a query. */
export function searchUrl(engine: SearchEngine, query: string): string { return engine.urlTemplate.replace("%s", encodeURIComponent(query)); }
