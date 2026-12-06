/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BrowserSettingsStore, readStartupSwitches } from "./settingsStore";

let dir = "";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-bset-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const codec = { available: () => true, encrypt: (t: string) => Buffer.from("enc:" + t), decrypt: (d: Buffer) => d.toString().slice(4) };

describe("BrowserSettingsStore", () => {
  it("persists settings and restores them after a restart", () => {
    const a = new BrowserSettingsStore(dir);
    a.update({ agent: { mode: "allowedOnly", allow: ["x.com"] }, downloads: { mode: "auto" } });
    a.flush();
    const b = new BrowserSettingsStore(dir);
    expect(b.get().agent).toMatchObject({ mode: "allowedOnly", allow: ["x.com"] });
    expect(b.get().downloads.mode).toBe("auto");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).version).toBe(1);
  });
  it("keeps the proxy password out of settings.json and encrypted on disk", () => {
    const store = new BrowserSettingsStore(dir, codec);
    store.update({ proxy: { mode: "manual", username: "u" } }, { proxyPassword: "hunter2" });
    store.flush();
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("hunter2");
    expect(fs.readFileSync(path.join(dir, "secrets.bin"), "utf8")).not.toBe("hunter2");
    const again = new BrowserSettingsStore(dir, codec);
    expect(again.getProxyPassword()).toBe("hunter2");
    expect(again.get().proxy.hasPassword).toBe(true);
    again.update({}, { proxyPassword: "" });
    expect(again.get().proxy.hasPassword).toBe(false);
    expect(fs.existsSync(path.join(dir, "secrets.bin"))).toBe(false);
  });
  it("holds the password in memory only without a secret codec", () => {
    const store = new BrowserSettingsStore(dir);
    store.update({}, { proxyPassword: "pw" });
    expect(store.getProxyPassword()).toBe("pw");
    expect(store.secretsPersistent()).toBe(false);
    expect(fs.existsSync(path.join(dir, "secrets.bin"))).toBe(false);
  });
  it("falls back to memory when encryption fails or is unavailable, and reports it", () => {
    const failing = { available: () => true, encrypt: () => { throw new Error("keychain locked"); }, decrypt: () => "" };
    const a = new BrowserSettingsStore(dir, codec);
    a.update({}, { proxyPassword: "old" });
    expect(fs.existsSync(path.join(dir, "secrets.bin"))).toBe(true);
    const b = new BrowserSettingsStore(dir, failing);
    b.update({}, { proxyPassword: "new" });
    expect(b.getProxyPassword()).toBe("new");
    expect(b.secretsPersistent()).toBe(false);
    expect(fs.existsSync(path.join(dir, "secrets.bin"))).toBe(false);
    const unavailable = new BrowserSettingsStore(dir, { ...codec, available: () => false });
    unavailable.update({}, { proxyPassword: "x" });
    expect(unavailable.secretsPersistent()).toBe(false);
    expect(unavailable.getProxyPassword()).toBe("x");
  });
  it("notifies listeners and mirrors startup switches", () => {
    const store = new BrowserSettingsStore(dir);
    const seen: string[] = [];
    store.onChange((n, p) => seen.push(`${p.downloads.mode}->${n.downloads.mode}`));
    store.update({ downloads: { mode: "ask" }, network: { dnsOverrides: [{ host: "a.test", ip: "1.2.3.4" }], cacheSizeMB: 10 } });
    store.flush();
    expect(seen).toEqual(["block->ask"]);
    expect(readStartupSwitches(dir)).toMatchObject({ hostResolverRules: "MAP a.test 1.2.3.4", diskCacheSizeBytes: 10 * 1024 * 1024 });
  });
  it("survives a corrupt file", () => {
    fs.writeFileSync(path.join(dir, "settings.json"), "{not json");
    expect(new BrowserSettingsStore(dir).get().version).toBe(1);
    expect(readStartupSwitches(path.join(dir, "missing"))).toBeUndefined();
  });
});
