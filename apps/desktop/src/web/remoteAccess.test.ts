/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { checkCloudflaredPath, DEFAULT_PORT, DESKTOP_ONLY_OPS, normalizeConfig, RemoteAccess, SIGN_IN_FILE, validPort } from "./remoteAccess";

describe("remote access settings", () => {
  it("start off, on the default port, without a tunnel", () => {
    expect(normalizeConfig(undefined)).toEqual({ enabled: false, port: DEFAULT_PORT, tunnel: false });
  });

  it("keep only valid values from the saved file", () => {
    expect(normalizeConfig({ enabled: "yes", port: 80, tunnel: 1, cloudflaredPath: "  " })).toEqual({ enabled: false, port: DEFAULT_PORT, tunnel: false });
    expect(normalizeConfig({ enabled: true, port: 5000, tunnel: true, cloudflaredPath: " C:\\cf\\cloudflared.exe " })).toEqual({ enabled: true, port: 5000, tunnel: true, cloudflaredPath: "C:\\cf\\cloudflared.exe" });
  });

  it("accept unprivileged ports only", () => {
    expect(validPort(1024)).toBe(true);
    expect(validPort(65535)).toBe(true);
    expect(validPort(1023)).toBe(false);
    expect(validPort(70000)).toBe(false);
    expect(validPort(4317.5)).toBe(false);
    expect(validPort("4317")).toBe(false);
  });
});

describe("remote access from a browser", () => {
  const make = (remote: boolean) => new RemoteAccess({ storageDir: os.tmpdir(), distDir: "", secrets: { get: async () => undefined, store: async () => undefined }, router: {} as never, callerIsRemote: () => remote, log: () => undefined });

  it("refuses every op that reveals or changes what is exposed or run", async () => {
    const access = make(true);
    for (const op of DESKTOP_ONLY_OPS) await expect(access.rpc(op, { enabled: true, port: 5000, path: "C:/x/cloudflared.exe" })).rejects.toThrow(/OpenCursor Desktop window/);
    expect([...DESKTOP_ONLY_OPS].sort()).toEqual(["regenerateToken", "revealToken", "setCloudflaredPath", "setEnabled", "setPort", "setTunnel"]);
  });

  it("lets the desktop window through", async () => {
    await expect(make(false).rpc("setPort", { port: 80 })).rejects.toThrow(/1024/);
  });
});

describe("server mode sign-in links", () => {
  it("are written to a private file in the data folder, replaced on the next write and removed when there are none", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-signin-"));
    const access = new RemoteAccess({ storageDir: dir, distDir: "", secrets: { get: async () => undefined, store: async () => undefined }, router: {} as never, log: () => undefined });
    const file = await access.writeSignInLinks(["http://127.0.0.1:4317/#token=abc"]);
    expect(file).toBe(path.join(dir, SIGN_IN_FILE));
    expect(await fs.readFile(file!, "utf8")).toBe("http://127.0.0.1:4317/#token=abc\n");
    if (process.platform !== "win32") expect((await fs.stat(file!)).mode & 0o777).toBe(0o600);
    await access.writeSignInLinks(["http://127.0.0.1:4317/#token=abc", "https://calm.trycloudflare.com/#token=abc"]);
    expect((await fs.readFile(file!, "utf8")).trim().split("\n")).toHaveLength(2);
    if (process.platform !== "win32") expect((await fs.stat(file!)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(dir)).toEqual([SIGN_IN_FILE]);
    expect(await access.writeSignInLinks([])).toBeUndefined();
    expect(await fs.readdir(dir)).toEqual([]);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe("cloudflared path", () => {
  it("must be absolute, named cloudflared, and an existing file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-cfp-"));
    const good = path.join(dir, "cloudflared.exe");
    const other = path.join(dir, "evil.exe");
    await fs.writeFile(good, ""); await fs.writeFile(other, "");
    expect(await checkCloudflaredPath(good)).toBeUndefined();
    expect(await checkCloudflaredPath(other)).toMatch(/named cloudflared/);
    expect(await checkCloudflaredPath(path.join(dir, "cloudflared"))).toMatch(/no file/);
    expect(await checkCloudflaredPath("cloudflared.exe")).toMatch(/full path/);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe("start-up state", () => {
  it("starts with web access off even when it was left on, and remembers the port", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-ra-"));
    try {
      await fs.writeFile(path.join(dir, "remote-access.json"), JSON.stringify({ enabled: true, port: 5123, tunnel: false }));
      const access = new RemoteAccess({ storageDir: dir, distDir: "", secrets: { get: async () => undefined, store: async () => undefined }, router: { activeRemote: () => undefined } as never, log: () => undefined });
      await access.initialize();
      const status = await access.status();
      expect(status).toMatchObject({ enabled: false, running: false, port: 5123 });
      expect(JSON.parse(await fs.readFile(path.join(dir, "remote-access.json"), "utf8"))).toMatchObject({ enabled: false, port: 5123 });
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
