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
function setup(next: RemoteAccessStatus[], patch: Partial<ServerController> = {}) {
  const lines: string[] = []; const errors: string[] = [];
  let index = 0;
  const controller: ServerController = {
    serve: vi.fn(async () => next[0]), currentToken: async () => "tok en", status: async () => next[Math.min(++index, next.length - 1)], ...patch,
  };
  return { controller, lines, errors, io: { log: (m: string) => lines.push(m), error: (m: string) => errors.push(m), sleep: async () => undefined, addresses: interfaces } };
}

describe("server mode start-up", () => {
  it("starts on the configured address and prints sign-in links with the generated token", async () => {
    const { controller, lines, io } = setup([status()]);
    expect(await startServerMode(controller, config(), io)).toBe(true);
    expect(controller.serve).toHaveBeenCalledWith({ host: "0.0.0.0", port: 4317, tunnel: false });
    expect(lines.join("\n")).toContain("http://localhost:4317/#token=tok%20en");
    expect(lines.join("\n")).toContain("http://192.168.1.9:4317/#token=tok%20en");
  });

  it("does not print a token the operator chose", async () => {
    const token = "b".repeat(12);
    const { controller, lines, io } = setup([status()]);
    await startServerMode(controller, config({ token }), io);
    expect(controller.serve).toHaveBeenCalledWith(expect.objectContaining({ token }));
    expect(lines.join("\n")).not.toContain("#token");
    expect(lines.join("\n")).not.toContain(token);
  });

  it("reports the tunnel address once it is up", async () => {
    const { controller, lines, io } = setup([status({ tunnel: { enabled: true, state: "starting" } }), status({ tunnel: { enabled: true, state: "starting" } }), status({ tunnel: { enabled: true, state: "running", url: "https://calm.trycloudflare.com" } })]);
    expect(await startServerMode(controller, config({ tunnel: true }), io)).toBe(true);
    expect(lines.join("\n")).toContain("https://calm.trycloudflare.com/#token=tok%20en");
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
