/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure allow/deny matching for the agent browser (Settings > Browser > Agent access). No Electron, no I/O.

export type DomainMode = "allowAllExceptDenied" | "allowedOnly" | "askUnlisted";
export type PrivateNetworkPolicy = "allow" | "ask" | "deny";
export interface DomainPolicy { mode: DomainMode; allow: readonly string[]; deny: readonly string[]; privateNetworks: PrivateNetworkPolicy }
export interface DomainVerdict { allowed: boolean; /** The user should be asked (unlisted host / private network). */ ask?: boolean; reason?: string }

export const DEFAULT_DOMAIN_POLICY: DomainPolicy = { mode: "allowAllExceptDenied", allow: [], deny: [], privateNetworks: "ask" };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function ipv4ToInt(host: string): number | undefined {
  const m = IPV4.exec(host);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  if (parts.some(p => p > 255)) return undefined;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** `10.0.0.0/8` style range test; false when either side is not an IPv4 literal. */
export function inCidr(host: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.split("/");
  const ip = ipv4ToInt(host), net = ipv4ToInt(base ?? "");
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (ip === undefined || net === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((net & mask) >>> 0);
}

/** Strips brackets and decodes IPv4-mapped IPv6 literals (`::ffff:a9fe:a9fe`, `::ffff:1.2.3.4`) to dotted IPv4. */
export function normaliseHostLiteral(host: string): string {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  const dotted = /^(?:0{0,4}:){2,5}ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (dotted) return dotted[1];
  const hex = /^(?:0{0,4}:){2,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hex) { const x = parseInt(hex[1], 16), y = parseInt(hex[2], 16); return `${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`; }
  return h;
}

export function isLoopbackHost(host: string): boolean {
  const h = normaliseHostLiteral(host);
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "::" || inCidr(h, "127.0.0.0/8") || h === "0.0.0.0";
}
export function isPrivateNetworkHost(host: string): boolean {
  const h = normaliseHostLiteral(host);
  if (isLoopbackHost(h)) return false;
  return ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"].some(c => inCidr(h, c)) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h) || h.endsWith(".local") || h.endsWith(".internal");
}

/** Does `pattern` (`example.com`, `*.example.com`, `http://localhost:*`, `10.0.0.0/8`) cover `url`? */
export function matchesPattern(pattern: string, url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (p.includes("/") && !p.includes("://") && ipv4ToInt(p.split("/")[0]) !== undefined) return inCidr(host, p);
  let scheme: string | undefined, rest = p;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/.exec(p);
  if (schemeMatch) { scheme = schemeMatch[1]; rest = schemeMatch[2]; }
  rest = rest.replace(/\/.*$/, "");
  if (scheme && parsed.protocol !== `${scheme}:`) return false;
  let hostPat = rest, portPat: string | undefined;
  const portMatch = /^(.*):(\*|\d{1,5})$/.exec(rest);
  if (portMatch && !rest.startsWith("[")) { hostPat = portMatch[1]; portPat = portMatch[2]; }
  if (portPat && portPat !== "*") {
    const actual = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (actual !== portPat) return false;
  }
  if (hostPat === "*") return true;
  if (hostPat.startsWith("*.")) { const base = hostPat.slice(2); return host === base || host.endsWith("." + base); }
  return host === hostPat.replace(/^\[|\]$/g, "");
}

export function matchesAnyPattern(patterns: readonly string[], url: string): string | undefined {
  return patterns.find(p => matchesPattern(p, url));
}

/** Verdict for navigating the agent browser to `url`. Non-http(s) addresses are always refused. */
export function checkDomain(url: string, policy: DomainPolicy = DEFAULT_DOMAIN_POLICY): DomainVerdict {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { allowed: false, reason: `not a valid absolute URL: ${url.slice(0, 200)}` }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { allowed: false, reason: `only http and https addresses can be opened (got ${parsed.protocol})` };
  const denied = matchesAnyPattern(policy.deny, url);
  if (denied) return { allowed: false, reason: `blocked by your Browser settings: ${denied}` };
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowedBy = matchesAnyPattern(policy.allow, url);
  if (isPrivateNetworkHost(host) && !allowedBy) {
    if (policy.privateNetworks === "deny") return { allowed: false, reason: "blocked by your Browser settings: private network addresses are not allowed" };
    if (policy.privateNetworks === "ask") return { allowed: true, ask: true, reason: "private network address" };
  }
  if (policy.mode === "allowedOnly" && !allowedBy && !isLoopbackHost(host)) return { allowed: false, reason: "blocked by your Browser settings: only listed domains are allowed (Agent access > Allowed domains)" };
  if (policy.mode === "askUnlisted" && !allowedBy && !isLoopbackHost(host)) return { allowed: true, ask: true, reason: "domain is not in the allowed list" };
  return { allowed: true };
}
