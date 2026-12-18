/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import type { RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import type { ServerConfig } from "./serverConfig";
import { startServerMode, type ServerController } from "./serverMode";

type TunnelPatch = Partial<Omit<RemoteAccessStatus["tunnel"], "url">> & { url?: string };
const status = (patch: Omit<Partial<RemoteAccessStatus>, "tunnel"> & { tunnel?: TunnelPatch } = {}): RemoteAccessStatus => {
  const { tunnel = {}, ...rest } = patch;
  return { enabled: true, running: true, port: 4317, cloudflared: {}, sessions: 0, connections: 0, inUse: { kind: "desktop" }, tunnel: { enabled: false, state: "stopped", ...tunnel }, ...rest };
};
const interfaces = { eth0: [{ family: "IPv4", address: "192.168.1.9", internal: false }] } as never;
const config = (patch: Partial<ServerConfig> = {}): ServerConfig => ({ host: "0.0.0.0", port: 4317, tunnel: false, ...patch });
const LINK_FILE = "/data/server-sign-in.txt";
function setup(next: RemoteAccessStatus[], patch: Partial<ServerController> = {}) {
  const lines: string[] = []; const errors: string[] = [];
  const written: string[][] = [];
  let index = 0;
  const controller: ServerController = {
    serve: vi.fn(async () => next[0]), currentToken: async () => "tok en", status: async () => next[Math.min(++index, next.length - 1)],
    writeSignInLinks: vi.fn(async (links: readonly string[]) => { written.push([...links]); return links.length ? LINK_FILE : undefined; }), ...patch,
  };
  return { controller, lines, errors, written, io: { log: (m: string) => lines.push(m), error: (m: string) => errors.push(m), sleep: async () => undefined, addresses: interfaces } };
}

describe("server mode start-up", () => {
  const printed = (run: { lines: string[]; errors: string[] }) => [...run.lines, ...run.errors].join("\n");

  it("starts on the configured address, writes the sign-in links to a file and prints only its path", async () => {
    const run = setup([status()]);
    expect(await startServerMode(run.controller, config(), run.io)).toBe(true);
    expect(run.controller.serve).toHaveBeenCalledWith({ host: "0.0.0.0", port: 4317, tunnel: false });
    expect(run.written).toEqual([["http://localhost:4317/#token=tok%20en", "http://192.168.1.9:4317/#token=tok%20en"]]);
    expect(printed(run)).toContain("http://localhost:4317");
    expect(printed(run)).toContain("http://192.168.1.9:4317");
    expect(printed(run)).toContain(LINK_FILE);
    // The generated token is never in the output, in any spelling.
    expect(printed(run)).not.toContain("#token");
    expect(printed(run)).not.toContain("tok%20en");
    expect(printed(run)).not.toContain("tok en");
  });

  it("warns when it listens on the network over plain HTTP, and not when it is this computer only", async () => {
    const open = setup([status()]);
    await startServerMode(open.controller, config({ host: "0.0.0.0" }), open.io);
    expect(open.errors.join("\n")).toMatch(/WARNING: the server listens on 0\.0\.0\.0 over plain HTTP/);
    const lan = setup([status()]);
    await startServerMode(lan.controller, config({ host: "192.168.1.9", tunnel: false }), lan.io);
    expect(lan.errors.join("\n")).toMatch(/WARNING/);
    const local = setup([status()]);
    await startServerMode(local.controller, config({ host: "127.0.0.1" }), local.io);
    expect(local.errors).toEqual([]);
    expect(local.lines.join("\n")).toContain("  Open: http://127.0.0.1:4317");
    expect(local.written).toEqual([["http://127.0.0.1:4317/#token=tok%20en"]]);
  });

  it("does not print the token when the link file cannot be written, and says what to do", async () => {
    const failing = setup([status()], { writeSignInLinks: async () => { throw new Error("EACCES"); } });
    expect(await startServerMode(failing.controller, config({ host: "127.0.0.1" }), failing.io)).toBe(true);
    expect(failing.errors.join("\n")).toMatch(/could not be written to a file \(EACCES\)/);
    expect(printed(failing)).not.toMatch(/tok(%20| )en|#token/);
    const without = setup([status()], { writeSignInLinks: undefined });
    await startServerMode(without.controller, config({ host: "127.0.0.1" }), without.io);
    expect(without.errors.join("\n")).toMatch(/could not be written/);
    expect(printed(without)).not.toMatch(/tok(%20| )en|#token/);
  });

  it("passes the trusted proxy setting on", async () => {
    const run = setup([status()]);
    await startServerMode(run.controller, config({ host: "127.0.0.1", trustProxy: true }), run.io);
    expect(run.controller.serve).toHaveBeenCalledWith({ host: "127.0.0.1", port: 4317, tunnel: false, trustProxy: true });
  });

  it("does not print or write a token the operator chose, and removes an old link file", async () => {
    const token = "b".repeat(12);
    const run = setup([status()]);
    await startServerMode(run.controller, config({ token }), run.io);
    expect(run.controller.serve).toHaveBeenCalledWith(expect.objectContaining({ token }));
    expect(printed(run)).not.toContain("#token");
    expect(printed(run)).not.toContain(token);
    expect(run.written).toEqual([[]]);
  });

  it("reports the tunnel address once it is up and adds its link to the file", async () => {
    const run = setup([status({ tunnel: { enabled: true, state: "starting" } }), status({ tunnel: { enabled: true, state: "starting" } }), status({ tunnel: { enabled: true, state: "running", url: "https://calm.trycloudflare.com" } })]);
    expect(await startServerMode(run.controller, config({ host: "127.0.0.1", tunnel: true }), run.io)).toBe(true);
    expect(run.lines.join("\n")).toContain("Public (Cloudflare tunnel): https://calm.trycloudflare.com");
    expect(run.written[run.written.length - 1]).toEqual(["http://127.0.0.1:4317/#token=tok%20en", "https://calm.trycloudflare.com/#token=tok%20en"]);
    expect(printed(run)).not.toContain("#token");
  });

  it("keeps serving, and says why, when the tunnel cannot start", async () => {
    const { controller, errors, io } = setup([status({ tunnel: { enabled: true, state: "error", error: "cloudflared is not installed." } })]);
    expect(await startServerMode(controller, config({ tunnel: true }), io)).toBe(true);
    expect(errors.join("\n")).toContain("cloudflared is not installed.");
  });

  it("fails when the web server could not start", async () => {
    const { controller, errors, io } = setup([status({ running: false, error: "Port 4317 is already in use. Choose another port." })]);
    expect(await startServerMode(controller, config(), io)).toBe(false);
    expect(errors.join("\n")).toContain("already in use");
  });
});
