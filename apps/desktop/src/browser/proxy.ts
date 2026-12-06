/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings -> Electron ProxyConfig (pure). Applied only to the browser partitions, never to the default session.
import type { BrowserSettings } from "./settings";

export interface ElectronProxyConfig { mode: "direct" | "system" | "fixed_servers" | "pac_script"; proxyRules?: string; proxyBypassRules?: string; pacScript?: string }

const hostPort = ({ host, port }: { host: string; port: number }) => host.includes(":") && !host.startsWith("[") ? `[${host}]:${port}` : `${host}:${port}`;
const usable = (e: { host: string; port: number }) => !!e.host.trim() && e.port > 0 && e.port <= 65535;

export function toProxyConfig(settings: BrowserSettings["proxy"]): ElectronProxyConfig {
  const bypass = settings.bypass.join(";");
  switch (settings.mode) {
    case "none": return { mode: "direct" };
    case "system": return { mode: "system" };
    case "pac": return settings.pacUrl ? { mode: "pac_script", pacScript: settings.pacUrl, ...(bypass ? { proxyBypassRules: bypass } : {}) } : { mode: "direct" };
    case "manual": {
      const rules: string[] = [];
      if (usable(settings.http)) rules.push(`http=${hostPort(settings.http)}`);
      if (usable(settings.https)) rules.push(`https=${hostPort(settings.https)}`);
      if (usable(settings.socks)) {
        const scheme = settings.socksVersion === 4 ? "socks4" : "socks5";
        if (!rules.length) rules.push(`${scheme}://${hostPort(settings.socks)}`);
        else rules.push(`socks=${scheme}://${hostPort(settings.socks)}`);
      }
      if (!rules.length) return { mode: "direct" };
      return { mode: "fixed_servers", proxyRules: rules.join(";"), ...(bypass ? { proxyBypassRules: bypass } : {}) };
    }
  }
}

/** Why a manual/PAC configuration cannot be used, for the page (empty = fine). */
export function proxyProblems(settings: BrowserSettings["proxy"]): string[] {
  const out: string[] = [];
  if (settings.mode === "manual" && ![settings.http, settings.https, settings.socks].some(usable)) out.push("Enter at least one proxy host and port.");
  if (settings.mode === "pac") {
    try { const u = new URL(settings.pacUrl); if (!/^(https?|file):$/.test(u.protocol)) out.push("The PAC URL must be http, https or file."); } catch { out.push("Enter a valid PAC URL."); }
  }
  return out;
}

export type ProxyFailureKind = "proxy-connection" | "tunnel" | "auth" | "dns" | "timeout" | "certificate" | "other" | "none";
/** Classifies a Chromium net error text (or HTTP status) from a proxy test into something readable. */
export function classifyProxyFailure(error: string | undefined, status?: number): { kind: ProxyFailureKind; message: string } {
  if (status === 407) return { kind: "auth", message: "The proxy requires authentication (HTTP 407). Check the username and password." };
  if (!error) return status && status >= 400 ? { kind: "other", message: `The server answered HTTP ${status}.` } : { kind: "none", message: "ok" };
  const e = error.toUpperCase();
  if (e.includes("PROXY_CONNECTION_FAILED")) return { kind: "proxy-connection", message: "Could not connect to the proxy server. Check the host, port and that it is running." };
  if (e.includes("TUNNEL_CONNECTION_FAILED")) return { kind: "tunnel", message: "The proxy refused to open a tunnel (CONNECT). It may block this destination or need authentication." };
  if (e.includes("PROXY_AUTH") || e.includes("407")) return { kind: "auth", message: "The proxy requires authentication. Check the username and password." };
  if (e.includes("NAME_NOT_RESOLVED") || e.includes("DNS")) return { kind: "dns", message: "The name could not be resolved (DNS)." };
  if (e.includes("TIMED_OUT") || e.includes("TIMEOUT") || e.includes("ABORT")) return { kind: "timeout", message: "The request timed out." };
  if (e.includes("CERT")) return { kind: "certificate", message: "The certificate was rejected (the proxy may intercept TLS)." };
  return { kind: "other", message: error.slice(0, 200) };
}
