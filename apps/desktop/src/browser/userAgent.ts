/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// User-agent presets and client-hint derivation (pure).
import { cleanUserAgent } from "../browserPolicy";
import type { BrowserSettings } from "./settings";

export interface UaPreset { id: string; label: string; ua: string; mobile?: boolean }
const CHROME = "124.0.0.0";
export const UA_PRESETS: UaPreset[] = [
  { id: "chrome-win", label: "Chrome on Windows", ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36` },
  { id: "chrome-mac", label: "Chrome on macOS", ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36` },
  { id: "chrome-linux", label: "Chrome on Linux", ua: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36` },
  { id: "edge-win", label: "Edge on Windows", ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36 Edg/${CHROME}` },
  { id: "firefox-win", label: "Firefox on Windows", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0" },
  { id: "safari-mac", label: "Safari on macOS", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15" },
  { id: "iphone-safari", label: "Safari on iPhone", mobile: true, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1" },
  { id: "ipad-safari", label: "Safari on iPad", mobile: true, ua: "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1" },
  { id: "android-chrome", label: "Chrome on Android", mobile: true, ua: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Mobile Safari/537.36` },
  { id: "googlebot", label: "Googlebot", ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
];

export const isValidUserAgent = (ua: string): boolean => ua.length > 0 && ua.length <= 1000 && !/[\r\n\0]/.test(ua);

/** The UA to send for these settings; `defaultUa` is the session's own (Electron token stripped when hideElectron). */
export function effectiveUserAgent(settings: BrowserSettings["userAgent"], defaultUa: string): string {
  if (settings.mode === "preset") { const p = UA_PRESETS.find(x => x.id === settings.presetId); if (p) return p.ua; }
  if (settings.mode === "custom" && isValidUserAgent(settings.custom)) return settings.custom;
  return settings.hideElectron ? cleanUserAgent(defaultUa) : defaultUa;
}

export interface UaMetadata {
  brands: { brand: string; version: string }[]; fullVersionList: { brand: string; version: string }[];
  platform: string; platformVersion: string; architecture: string; model: string; mobile: boolean;
}
/** Client-hint metadata matching a UA string, for CDP Emulation.setUserAgentOverride. undefined for non-Chromium UAs (no hints sent). */
export function uaMetadata(ua: string): UaMetadata | undefined {
  const m = /Chrome\/(\d+)(?:\.(\d+\.\d+\.\d+))?/.exec(ua);
  if (!m || /Firefox\/|Googlebot/.test(ua)) return undefined;
  const major = m[1], full = `${major}.${m[2] ?? "0.0.0"}`;
  const edge = /Edg\/(\d+)/.exec(ua);
  const brands = [{ brand: "Not.A/Brand", version: "8" }, { brand: "Chromium", version: major }, edge ? { brand: "Microsoft Edge", version: edge[1] } : { brand: "Google Chrome", version: major }];
  const platform = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Linux|X11/.test(ua) ? "Linux" : "Unknown";
  const platformVersion = platform === "Windows" ? "10.0.0" : platform === "Android" ? (/Android (\d+)/.exec(ua)?.[1] ?? "14") + ".0.0" : platform === "macOS" ? "10.15.7" : "6.5.0";
  return {
    brands, fullVersionList: brands.map(b => ({ brand: b.brand, version: b.version === major ? full : b.version })),
    platform, platformVersion, architecture: platform === "Android" ? "" : "x86", model: platform === "Android" ? (/; ([^;)]+)\)/.exec(ua)?.[1] ?? "") : "", mobile: /Mobile/.test(ua),
  };
}

/** `Accept-Language` for the settings: explicit string, else the locale list, else undefined (use the session default). */
export function acceptLanguage(s: BrowserSettings): string | undefined {
  return s.userAgent.acceptLanguage || s.locale.languages || undefined;
}
