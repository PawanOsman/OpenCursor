/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The server's own `instructions` (initialize result) are what an @mcp mention shows the agent.

import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";

vi.mock("child_process", () => ({ spawn: vi.fn() }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => undefined, withNoWorkspace: <T,>(work: () => T) => work() }));
import { McpManager } from "./mcpClient";

let initializeResult: Record<string, unknown>;
beforeEach(() => {
  initializeResult = {};
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation((() => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    proc.stdin.on("data", (data) => {
      const request = JSON.parse(String(data));
      if (request.method === "initialize") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: initializeResult }) + "\n");
      if (request.method === "tools/list") proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "t" }] } }) + "\n");
    });
    return proc;
  }) as never);
});

// windowsLaunch refuses a bare command that is not on PATH; `spawn` is mocked here, so any existing program path will do.
const server = { name: "fixture", transport: "stdio" as const, command: process.execPath, enabled: true };

describe("MCP server instructions", () => {
  it("surfaces the initialize instructions through status()", async () => {
    initializeResult = { instructions: "  Call login before anything else.  " };
    const manager = new McpManager();
    await manager.sync([server]);
    expect(manager.status()).toEqual([expect.objectContaining({ name: "fixture", connected: true, instructions: "Call login before anything else." })]);
    manager.disposeAll();
  });

  it("caps long instructions at 2000 characters", async () => {
    initializeResult = { instructions: "x".repeat(9000) };
    const manager = new McpManager();
    await manager.sync([server]);
    expect(manager.status()[0].instructions).toHaveLength(2000);
    manager.disposeAll();
  });

  it("omits the field when the server sends none or something that is not text", async () => {
    for (const instructions of [undefined, "   ", 42, { nested: true }]) {
      initializeResult = { instructions };
      const manager = new McpManager();
      await manager.sync([server]);
      expect(manager.status()[0]).not.toHaveProperty("instructions");
      manager.disposeAll();
    }
  });
});
