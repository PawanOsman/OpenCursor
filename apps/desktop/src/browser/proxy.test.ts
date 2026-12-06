/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { classifyProxyFailure, proxyProblems, toProxyConfig } from "./proxy";
import { defaultBrowserSettings } from "./settings";

const base = () => defaultBrowserSettings().proxy;

describe("toProxyConfig", () => {
  it("none, system and PAC", () => {
    expect(toProxyConfig(base())).toEqual({ mode: "direct" });
    expect(toProxyConfig({ ...base(), mode: "system" })).toEqual({ mode: "system" });
    expect(toProxyConfig({ ...base(), mode: "pac", pacUrl: "http://x/proxy.pac" })).toMatchObject({ mode: "pac_script", pacScript: "http://x/proxy.pac" });
    expect(toProxyConfig({ ...base(), mode: "pac", pacUrl: "" })).toEqual({ mode: "direct" });
  });
  it("manual rules per scheme with bypass list", () => {
    const cfg = toProxyConfig({ ...base(), mode: "manual", http: { host: "h", port: 8080 }, https: { host: "s", port: 8443 }, bypass: ["<local>", "*.corp"] });
    expect(cfg).toEqual({ mode: "fixed_servers", proxyRules: "http=h:8080;https=s:8443", proxyBypassRules: "<local>;*.corp" });
  });
  it("socks only, version 4 and ipv6", () => {
    expect(toProxyConfig({ ...base(), mode: "manual", socks: { host: "10.0.0.1", port: 1080 } }).proxyRules).toBe("socks5://10.0.0.1:1080");
    expect(toProxyConfig({ ...base(), mode: "manual", socksVersion: 4, socks: { host: "10.0.0.1", port: 1080 } }).proxyRules).toBe("socks4://10.0.0.1:1080");
    expect(toProxyConfig({ ...base(), mode: "manual", http: { host: "::1", port: 3128 } }).proxyRules).toBe("http=[::1]:3128");
    expect(toProxyConfig({ ...base(), mode: "manual", http: { host: "h", port: 1 }, socks: { host: "k", port: 2 } }).proxyRules).toBe("http=h:1;socks=socks5://k:2");
  });
  it("manual without a usable endpoint falls back to direct and reports it", () => {
    expect(toProxyConfig({ ...base(), mode: "manual" })).toEqual({ mode: "direct" });
    expect(proxyProblems({ ...base(), mode: "manual" })).toHaveLength(1);
    expect(proxyProblems({ ...base(), mode: "pac", pacUrl: "ftp://x" })).toHaveLength(1);
  });
});

describe("classifyProxyFailure", () => {
  it("maps Chromium errors", () => {
    expect(classifyProxyFailure("net::ERR_PROXY_CONNECTION_FAILED").kind).toBe("proxy-connection");
    expect(classifyProxyFailure("net::ERR_TUNNEL_CONNECTION_FAILED").kind).toBe("tunnel");
    expect(classifyProxyFailure(undefined, 407).kind).toBe("auth");
    expect(classifyProxyFailure("net::ERR_NAME_NOT_RESOLVED").kind).toBe("dns");
    expect(classifyProxyFailure("net::ERR_TIMED_OUT").kind).toBe("timeout");
    expect(classifyProxyFailure(undefined, 200).kind).toBe("none");
  });
});
