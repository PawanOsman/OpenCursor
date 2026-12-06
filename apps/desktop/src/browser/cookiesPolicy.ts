/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Third-party / per-domain cookie policy (pure). The webRequest dispatcher strips Cookie / Set-Cookie when this says so.
import { matchesPattern } from "@opencursor/core/agent/browser/domainMatch";
import type { BrowserSettings } from "./settings";

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "or", "ne", "go"]);
const IP = /^(\d{1,3}\.){3}\d{1,3}$|:/;

/** Registrable-domain approximation (no public suffix list): `a.b.example.co.uk` -> `example.co.uk`. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h || IP.test(h) || !h.includes(".")) return h;
  const parts = h.split(".");
  const take = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-take).join(".");
}

export function isThirdParty(requestUrl: string, firstPartyUrl: string | undefined): boolean {
  if (!firstPartyUrl) return false;
  try {
    const a = new URL(requestUrl), b = new URL(firstPartyUrl);
    if (a.protocol !== "http:" && a.protocol !== "https:") return false;
    return siteOf(a.hostname) !== siteOf(b.hostname);
  } catch { return false; }
}

const TRACKERS = ["doubleclick.net", "google-analytics.com", "googletagmanager.com", "googlesyndication.com", "facebook.net", "facebook.com/tr", "connect.facebook.net", "scorecardresearch.com", "hotjar.com", "mixpanel.com", "segment.io", "segment.com", "adnxs.com", "criteo.com", "taboola.com", "outbrain.com", "amazon-adsystem.com", "quantserve.com", "bing.com/bat"];
export const isTrackerUrl = (url: string): boolean => { try { const u = new URL(url); const full = u.hostname + u.pathname; return TRACKERS.some(t => full === t || full.includes(t) || u.hostname === t || u.hostname.endsWith("." + t)); } catch { return false; } };

export type CookieDecision = "allow" | "block";
/** Should Cookie / Set-Cookie be removed for this request? */
export function cookieDecision(policy: BrowserSettings["cookies"], requestUrl: string, firstPartyUrl: string | undefined): CookieDecision {
  for (const rule of policy.perDomain) {
    if (matchesPattern(rule.pattern, requestUrl) || (firstPartyUrl && matchesPattern(rule.pattern, firstPartyUrl) && !isThirdParty(requestUrl, firstPartyUrl))) {
      if (rule.mode === "block") return "block";
      if (rule.mode === "allow") return "allow";
    }
  }
  if (policy.thirdParty === "allow" || !isThirdParty(requestUrl, firstPartyUrl)) return "allow";
  if (policy.thirdParty === "block") return "block";
  return isTrackerUrl(requestUrl) ? "block" : "allow";
}

/** Removes the named header (any casing) from an Electron header map. */
export function stripHeader<T extends Record<string, unknown>>(headers: T, name: string): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== name.toLowerCase()) out[k] = v;
  return out as T;
}
/** Cookies to delete when the browser quits (clearOnExit) are those whose domain is not in the exceptions. */
export function clearOnExitTargets(domains: readonly string[], exceptions: readonly string[]): string[] {
  return domains.filter(d => !exceptions.some(e => matchesPattern(e, `https://${d.replace(/^\./, "")}/`)));
}
