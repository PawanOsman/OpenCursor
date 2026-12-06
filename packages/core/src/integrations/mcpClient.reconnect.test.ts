/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "fs";
import * as path from "path";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";

vi.mock("child_process", () => ({ spawn: vi.fn() }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/host-folder", withNoWorkspace: <T,>(work: () => T) => work(), hasWorkspaceFolder: () => false }));
import { McpManager, MCP_CLIENT_VERSION, mcpReconnectDelay } from "./mcpClient";

const procs: EventEmitter[] = [];
beforeEach(() => {
  procs.length = 0;
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation((() => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    proc.stdin.on("data", (data) => {
      for (const line of String(data).split("\n").filter(Boolean)) {
        const request = JSON.parse(line);
        if (request.method === "initialize") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {} }) + "\n");
        if (request.method === "tools/list") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "t" }] } }) + "\n");
        if (request.method === "tools/call") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "pong" }] } }) + "\n");
      }
    });
    procs.push(proc);
    return proc;
  }) as never);
});
afterEach(() => { vi.useRealTimers(); });

const server = { name: "fixture", transport: "stdio" as const, command: process.execPath, enabled: true };

describe("MCP reconnect", () => {
  it("backs off exponentially, capped at 60s", () => {
    expect([0, 1, 2, 5, 10].map(mcpReconnectDelay)).toEqual([1000, 2000, 4000, 32000, 60000]);
  });

  it("reconnects lazily on the next tool call after the process crashed", async () => {
    const manager = new McpManager();
    await manager.sync([server]);
    expect(spawn).toHaveBeenCalledTimes(1);
    procs[0].emit("close", 1);
    expect(manager.status()[0].connected).toBe(false);
    const result = await manager.callToolDetailed("mcp__fixture__t", {});
    expect(result.isError).toBeFalsy();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.status()[0].connected).toBe(true);
    manager.disposeAll();
  });

  it("reconnects in the background after the backoff delay", async () => {
    vi.useFakeTimers();
    const manager = new McpManager();
    await manager.sync([server]);
    procs[0].emit("close", 1);
    expect(manager.status()[0].reconnect).toBe("pending");
    await vi.advanceTimersByTimeAsync(1100);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.status()[0].connected).toBe(true);
    manager.disposeAll();
  });

  it("does not revive a server that was disposed on purpose", async () => {
    vi.useFakeTimers();
    const manager = new McpManager();
    await manager.sync([server]);
    manager.disposeAll();
    procs[0].emit("close", 0);
    await vi.advanceTimersByTimeAsync(70_000);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("reports the real package version to servers", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));
    expect(MCP_CLIENT_VERSION).toBe(pkg.version);
  });
});
