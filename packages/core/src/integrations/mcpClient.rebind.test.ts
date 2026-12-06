/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "path";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";

vi.mock("child_process", () => ({ spawn: vi.fn() }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/host-folder", withNoWorkspace: <T,>(work: () => T) => work() }));
import { McpManager } from "./mcpClient";

const killed: string[] = [];
beforeEach(() => {
  killed.length = 0;
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(((_file: string, _args: string[], options: { cwd?: string }) => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => { killed.push(options.cwd ?? ""); }) });
    proc.stdin.on("data", (data) => {
      const request = JSON.parse(String(data));
      if (request.method === "initialize") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {} }) + "\n");
      if (request.method === "tools/list") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "t" }] } }) + "\n");
    });
    return proc;
  }) as never);
});

// windowsLaunch refuses a bare command that is not on PATH; `spawn` is mocked here, so any existing program path will do.
const server = { name: "fixture", transport: "stdio" as const, command: process.execPath, enabled: true };
const cwds = () => vi.mocked(spawn).mock.calls.map((call) => (call[2] as { cwd?: string }).cwd);

describe("MCP servers follow the opened folder", () => {
  it("restarts a stdio server started in another folder, with the new cwd", async () => {
    const manager = new McpManager();
    await manager.rebindRoot("/a");
    await manager.sync([server]);
    expect(cwds()).toEqual([path.resolve("/a")]);
    await manager.rebindRoot("/b", () => false);
    expect(cwds()).toEqual([path.resolve("/a"), path.resolve("/b")]);
    expect(killed).toHaveLength(1);
    expect(manager.listTools().map((tool) => tool.qualifiedName)).toEqual(["mcp__fixture__t"]);
    manager.disposeAll();
  });

  it("does not restart a server that already runs in the target folder", async () => {
    const manager = new McpManager();
    await manager.rebindRoot("/a");
    await manager.sync([server]);
    await manager.rebindRoot("/a", () => false);
    expect(spawn).toHaveBeenCalledTimes(1);
    manager.disposeAll();
  });

  it("waits for the active run to end before restarting, then applies on notifyIdle", async () => {
    const manager = new McpManager();
    await manager.rebindRoot("/a");
    await manager.sync([server]);
    let busy = true;
    await manager.rebindRoot("/b", () => busy);
    expect(spawn).toHaveBeenCalledTimes(1);
    await manager.notifyIdle();
    expect(spawn).toHaveBeenCalledTimes(1);
    busy = false;
    await manager.notifyIdle();
    expect(cwds()).toEqual([path.resolve("/a"), path.resolve("/b")]);
    await manager.notifyIdle();
    expect(spawn).toHaveBeenCalledTimes(2);
    manager.disposeAll();
  });

  it("leaves remote servers alone", async () => {
    const manager = new McpManager();
    await manager.rebindRoot("/a");
    await manager.rebindRoot("/b", () => false);
    expect(spawn).not.toHaveBeenCalled();
  });
});
