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
vi.mock("@opencursor/host", () => ({ workspace: { workspaceFolders: undefined } }));
import { McpManager } from "./mcpClient";
import { setFallbackWorkspaceRoot, withWorkspaceRoot } from "../context/workspaceUtils";

beforeEach(() => {
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation((() => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    proc.stdin.on("data", (data) => {
      const request = JSON.parse(String(data));
      if (request.method === "initialize") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: {} }) + "\n");
      if (request.method === "tools/list") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "t" }] } }) + "\n");
    });
    return proc;
  }) as never);
  setFallbackWorkspaceRoot("/neutral");
});

// windowsLaunch refuses a bare command that is not on PATH; `spawn` is mocked here, so any existing program path will do.
const server = { name: "fixture", transport: "stdio" as const, command: process.execPath, enabled: true };
const cwds = () => vi.mocked(spawn).mock.calls.map((call) => (call[2] as { cwd?: string }).cwd);

describe("MCP rebind to no folder from inside a run scope", () => {
  it("restarts in the neutral directory even though notifyIdle runs inside the finished run's scope", async () => {
    const manager = new McpManager();
    await withWorkspaceRoot("/A", async () => {
      await manager.rebindRoot("/A");
      await manager.sync([server]);
    });
    let busy = true;
    await manager.rebindRoot(undefined, () => busy);
    busy = false;
    await withWorkspaceRoot("/A", () => manager.notifyIdle());
    expect(cwds()).toEqual([path.resolve("/A"), path.resolve("/neutral")]);
    manager.disposeAll();
    setFallbackWorkspaceRoot(undefined);
  });
});
