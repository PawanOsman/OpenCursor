/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Which certificate errors Settings > Browser > Certificates lets through (pure). Decided per request from the live settings, so a changed
// policy applies at once (Chromium would keep a verdict made inside a certificate verify procedure for the rest of the run).
import { isLoopbackHost } from "@opencursor/core/agent/browser/domainMatch";
import type { BrowserSettings } from "./settings";

/** `hostOrUrl` may be a bare host or an https URL. */
export function hostOfCertificateError(hostOrUrl: string): string {
  let host = hostOrUrl;
  try { if (/^[a-z][a-z0-9+.-]*:/i.test(hostOrUrl)) host = new URL(hostOrUrl).hostname; } catch { /* keep the raw value */ }
  return host.replace(/^\[|\]$/g, "").toLowerCase();
}

export function certificateAllowed(cfg: BrowserSettings["certificates"], tempAllowedHosts: ReadonlySet<string>, hostOrUrl: string): boolean {
  const host = hostOfCertificateError(hostOrUrl);
  if (!host) return false;
  if (tempAllowedHosts.has(host)) return true;
  if (cfg.allowHosts.some(p => { const pattern = p.trim().toLowerCase(); return pattern === host || (pattern.startsWith("*.") && host.endsWith(pattern.slice(1))); })) return true;
  return cfg.policy === "allowLocalhost" && isLoopbackHost(host);
}
