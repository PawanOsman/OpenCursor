/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyPatch, defaultBrowserSettings, normalizeBrowserSettings, searchUrl, startupSwitches, DEFAULT_ENGINES } from "./settings";
import { effectiveUserAgent, isValidUserAgent, UA_PRESETS, uaMetadata } from "./userAgent";

describe("normalizeBrowserSettings", () => {
  it("returns defaults for garbage and drops unknown keys", () => {
    expect(normalizeBrowserSettings(null)).toEqual(defaultBrowserSettings());
    expect(normalizeBrowserSettings("x")).toEqual(defaultBrowserSettings());
    const out = normalizeBrowserSettings({ bogus: 1, agent: { enabled: false, nope: 2 } }) as unknown as Record<string, unknown>;
    expect(out.bogus).toBeUndefined();
    expect((out.agent as { enabled: boolean }).enabled).toBe(false);
  });
  it("clamps ranges and rejects bad enums", () => {
    const s = normalizeBrowserSettings({
      agent: { actionTimeoutMs: 999_999, snapshotMaxChars: 1, mode: "weird", maxActionsPerMinute: -4 },
      proxy: { mode: "manual", http: { host: "h", port: 99999 } },
      network: { cacheSizeMB: -1, webrtc: "nope" },
    });
    expect(s.agent.actionTimeoutMs).toBe(120_000);
    expect(s.agent.snapshotMaxChars).toBe(2000);
    expect(s.agent.mode).toBe("allowAllExceptDenied");
    expect(s.agent.maxActionsPerMinute).toBe(0);
    expect(s.proxy.http.port).toBe(65535);
    expect(s.network.cacheSizeMB).toBe(0);
    expect(s.network.webrtc).toBe("default");
  });
  it("0 means unlimited for actions per minute", () => {
    expect(normalizeBrowserSettings({ agent: { maxActionsPerMinute: 0 } }).agent.maxActionsPerMinute).toBe(0);
  });
  it("keeps the agent off the persistent profile unless the user turns it on", () => {
    expect(defaultBrowserSettings().agent.allowPersistentProfile).toBe(false);
    expect(normalizeBrowserSettings({}).agent.allowPersistentProfile).toBe(false);
    expect(normalizeBrowserSettings({ agent: { allowPersistentProfile: "yes" } }).agent.allowPersistentProfile).toBe(false);
    expect(normalizeBrowserSettings({ agent: { allowPersistentProfile: true } }).agent.allowPersistentProfile).toBe(true);
    expect(applyPatch(defaultBrowserSettings(), { agent: { allowPersistentProfile: true } }).agent.allowPersistentProfile).toBe(true);
  });
  it("validates profiles, dns overrides, engines and geolocation", () => {
    const s = normalizeBrowserSettings({
      privacy: { profiles: [{ name: "Work Profile!" }, { name: "work", agentAccess: true }] },
      network: { dnsOverrides: [{ host: "a.test", ip: "10.0.0.5" }, { host: "bad host", ip: "1.1.1.1" }, { host: "x.test", ip: "nope" }] },
      general: { searchEngine: { id: "x", name: "X", urlTemplate: "javascript:%s" } },
      locale: { geolocation: { lat: 200, lon: -400 } },
    });
    expect(s.privacy.profiles).toEqual([{ name: "work", agentAccess: true }]);
    expect(s.network.dnsOverrides).toEqual([{ host: "a.test", ip: "10.0.0.5" }]);
    expect(s.general.searchEngine).toEqual(DEFAULT_ENGINES[0]);
    expect(s.locale.geolocation).toMatchObject({ lat: 90, lon: -180 });
  });
  it("never stores a password field", () => {
    const s = normalizeBrowserSettings({ proxy: { mode: "manual", password: "secret", username: "u", hasPassword: true } });
    expect(JSON.stringify(s)).not.toContain("secret");
    expect(s.proxy).toMatchObject({ username: "u", hasPassword: true });
  });
  it("is idempotent", () => {
    const once = normalizeBrowserSettings({ agent: { allow: ["a.com", "a.com", " b.com "] }, headers: [{ ops: [{ op: "set", header: "X-A", value: "1" }] }] });
    expect(normalizeBrowserSettings(once)).toEqual(once);
    expect(once.agent.allow).toEqual(["a.com", "b.com"]);
  });
});

describe("applyPatch", () => {
  it("merges named sections and re-validates", () => {
    const next = applyPatch(defaultBrowserSettings(), { agent: { enabled: false }, downloads: { mode: "auto" } });
    expect(next.agent.enabled).toBe(false);
    expect(next.agent.snapshotMaxChars).toBe(30_000);
    expect(next.downloads.mode).toBe("auto");
    expect(applyPatch(next, { version: 9, agent: { mode: "bad" } }).agent.mode).toBe("allowAllExceptDenied");
  });
});

describe("startup mirror, search, user agent", () => {
  it("builds chromium switches", () => {
    const s = normalizeBrowserSettings({ network: { dnsOverrides: [{ host: "a.test", ip: "1.2.3.4" }, { host: "b.test", ip: "5.6.7.8" }], cacheSizeMB: 64 } });
    expect(startupSwitches(s)).toMatchObject({ hostResolverRules: "MAP a.test 1.2.3.4, MAP b.test 5.6.7.8", diskCacheSizeBytes: 64 * 1024 * 1024 });
  });
  it("brackets IPv6 addresses in resolver rules and refuses a wildcard-only host", () => {
    const s = normalizeBrowserSettings({ network: { dnsOverrides: [{ host: "v6.test", ip: "::1" }, { host: "*", ip: "1.2.3.4" }, { host: "*.", ip: "1.2.3.4" }, { host: "*.lab.test", ip: "1.2.3.4" }] } });
    expect(s.network.dnsOverrides.map(o => o.host)).toEqual(["v6.test", "*.lab.test"]);
    expect(startupSwitches(s).hostResolverRules).toBe("MAP v6.test [::1], MAP *.lab.test 1.2.3.4");
  });
  it("search url encodes the query", () => { expect(searchUrl(DEFAULT_ENGINES[0], "a b&c")).toBe("https://duckduckgo.com/?q=a%20b%26c"); });
  it("effective UA and client hints", () => {
    const electron = "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0.0 Electron/45.0.0 Safari/537.36";
    const base = defaultBrowserSettings().userAgent;
    expect(effectiveUserAgent(base, electron)).not.toContain("Electron");
    expect(effectiveUserAgent({ ...base, hideElectron: false }, electron)).toContain("Electron");
    expect(effectiveUserAgent({ ...base, mode: "preset", presetId: "googlebot" }, electron)).toContain("Googlebot");
    expect(effectiveUserAgent({ ...base, mode: "custom", custom: "MyBot/1" }, electron)).toBe("MyBot/1");
    expect(effectiveUserAgent({ ...base, mode: "custom", custom: "bad\nua" }, electron)).not.toContain("bad");
    expect(isValidUserAgent("a\r\nb")).toBe(false);
    const meta = uaMetadata(UA_PRESETS.find(p => p.id === "android-chrome")!.ua)!;
    expect(meta).toMatchObject({ platform: "Android", mobile: true, model: "Pixel 8" });
    expect(uaMetadata(UA_PRESETS.find(p => p.id === "firefox-win")!.ua)).toBeUndefined();
    expect(uaMetadata(UA_PRESETS.find(p => p.id === "edge-win")!.ua)!.brands.map(b => b.brand)).toContain("Microsoft Edge");
  });
});
