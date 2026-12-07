/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import type { RemoteAccessHost, RemoteAccessOp, RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import { copySignInLink, setRemote, signInLink, switchState } from "./remoteSwitch";

type TunnelPatch = { enabled?: boolean; state?: RemoteAccessStatus["tunnel"]["state"]; url?: string | null; error?: string };
const status = (patch: Omit<Partial<RemoteAccessStatus>, "tunnel"> & { tunnel?: TunnelPatch } = {}): RemoteAccessStatus => {
  const { tunnel: change = {}, ...rest } = patch;
  const { url, ...tunnel } = { enabled: true, state: "running" as const, url: "https://calm-river.trycloudflare.com", ...change };
  return {
    enabled: true, running: true, port: 4317, localUrl: "http://127.0.0.1:4317",
    cloudflared: {}, sessions: 0, connections: 0, inUse: { kind: "desktop" },
    ...rest, tunnel: { ...tunnel, ...(url ? { url } : {}) },
  };
};

/** A controller that applies setEnabled/setTunnel like the real one and records every call. */
function fakeHost(initial = status({ enabled: false, running: false, tunnel: { enabled: false, state: "stopped", url: null } })) {
  let current = initial;
  const calls: Array<[RemoteAccessOp, unknown]> = [];
  const host: RemoteAccessHost = {
    async rpc(op, args) {
      calls.push([op, args]);
      const flag = (args as { enabled?: boolean } | undefined)?.enabled === true;
      if (op === "setEnabled") current = { ...current, enabled: flag, running: flag };
      if (op === "setTunnel") current = { ...current, tunnel: { ...current.tunnel, enabled: flag } };
      if (op === "revealToken") return { token: "a b&c" };
      return current;
    },
  };
  return { host, calls, set: (next: RemoteAccessStatus) => { current = next; } };
}

describe("switch state", () => {
  it("reads off, starting, public, local and error from the server and tunnel", () => {
    expect(switchState(status({ enabled: false, running: false }))).toEqual({ on: false, phase: "off" });
    expect(switchState(status({ running: false }))).toEqual({ on: true, phase: "starting" });
    expect(switchState(status({ tunnel: { state: "starting", url: null } }))).toEqual({ on: true, phase: "starting" });
    expect(switchState(status())).toEqual({ on: true, phase: "public" });
    expect(switchState(status({ error: "Port 4317 is already in use. Choose another port.", running: false }))).toMatchObject({ on: true, phase: "error", error: expect.stringContaining("4317") });
  });

  it("stays usable on this computer when the tunnel fails or was turned off in Settings", () => {
    expect(switchState(status({ tunnel: { state: "error", error: "cloudflared is not installed.", url: null } }))).toEqual({ on: true, phase: "local", error: "cloudflared is not installed." });
    expect(switchState(status({ tunnel: { enabled: false, state: "stopped", url: null } }))).toEqual({ on: true, phase: "local" });
  });
});

describe("turning web access on and off together", () => {
  it("turns on the tunnel and the server, tunnel first so one start brings both up", async () => {
    const { host, calls } = fakeHost();
    const result = await setRemote(host, true);
    expect(calls.slice(0, 2)).toEqual([["setTunnel", { enabled: true }], ["setEnabled", { enabled: true }]]);
    expect(result.on).toBe(true);
  });

  it("turns off the server and the tunnel together", async () => {
    const { host, calls } = fakeHost(status());
    const result = await setRemote(host, false);
    expect(calls.slice(0, 2)).toEqual([["setEnabled", { enabled: false }], ["setTunnel", { enabled: false }]]);
    expect(result).toEqual({ on: false, phase: "off" });
  });
});

describe("copying the sign-in link", () => {
  it("uses the public address when the tunnel is up, and keeps the token in the fragment", async () => {
    const { host } = fakeHost(status());
    const write = vi.fn();
    expect(await copySignInLink(host, write)).toEqual({ kind: "public" });
    expect(write).toHaveBeenCalledWith("https://calm-river.trycloudflare.com/#token=a%20b%26c");
  });

  it("falls back to this computer's address while the tunnel is not up", async () => {
    const { host } = fakeHost(status({ tunnel: { state: "error", error: "x", url: null } }));
    const write = vi.fn();
    expect(await copySignInLink(host, write)).toEqual({ kind: "local" });
    expect(write).toHaveBeenCalledWith("http://127.0.0.1:4317/#token=a%20b%26c");
  });

  it("says so, and copies nothing, when nothing is served", async () => {
    const { host, calls } = fakeHost();
    const write = vi.fn();
    await expect(copySignInLink(host, write)).rejects.toThrow(/not running/);
    expect(write).not.toHaveBeenCalled();
    expect(calls.some(([op]) => op === "revealToken")).toBe(false);
  });

  it("joins the base and the token without doubling slashes", () => {
    expect(signInLink("https://x.example/", "t")).toBe("https://x.example/#token=t");
  });
});
