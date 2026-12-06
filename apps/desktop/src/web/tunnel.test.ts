/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { findQuickTunnelUrl, lastError, locateCloudflared, QuickTunnel, type TunnelStatus } from "./tunnel";

describe("findQuickTunnelUrl", () => {
  it("reads the address cloudflared prints", () => {
    const output = `2026-12-04T10:00:00Z INF |  https://brave-otter-sun-lake.trycloudflare.com                                     |`;
    expect(findQuickTunnelUrl(output)).toBe("https://brave-otter-sun-lake.trycloudflare.com");
    expect(findQuickTunnelUrl("INF Requesting new quick Tunnel on trycloudflare.com...")).toBeUndefined();
    expect(findQuickTunnelUrl("https://evil.com/?x=.trycloudflare.com")).toBeUndefined();
  });
});

describe("lastError", () => {
  it("picks the last error line without the log prefix", () => {
    expect(lastError(["2026 INF starting", "2026 ERR failed to dial edge", "2026 INF retrying"])).toBe("failed to dial edge");
    expect(lastError(["all good"])).toBeUndefined();
  });
});

describe("locateCloudflared", () => {
  it("uses a configured path only when the file exists", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-cf-"));
    const file = path.join(dir, "cloudflared.exe");
    await fs.writeFile(file, "");
    expect(await locateCloudflared(file)).toBe(file);
    expect(await locateCloudflared(path.join(dir, "missing.exe"))).toBeUndefined();
    expect(await locateCloudflared(undefined, "win32", { PATH: dir })).toBe(file);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe("QuickTunnel", () => {
  it("reports a binary that cannot start", async () => {
    const changes: TunnelStatus[] = [];
    const tunnel = new QuickTunnel(status => changes.push(status));
    tunnel.start(path.join(os.tmpdir(), "definitely-not-cloudflared-binary"), 4317);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(changes[0]).toEqual({ state: "starting" });
    expect(tunnel.current().state).toBe("error");
    tunnel.stop();
  });

  it("shows an error without starting anything", () => {
    const tunnel = new QuickTunnel();
    tunnel.fail("cloudflared is not installed.");
    expect(tunnel.current()).toEqual({ state: "error", error: "cloudflared is not installed." });
  });
});
