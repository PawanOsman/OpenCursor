/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";

vi.mock("child_process", () => ({ spawn: vi.fn() }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/host-folder", withNoWorkspace: <T,>(work: () => T) => work(), hasWorkspaceFolder: () => false }));
import { McpManager } from "./mcpClient";

const requests: { method: string; params: any }[] = [];
let proc: EventEmitter & { stdin: PassThrough; stdout: PassThrough };
beforeEach(() => {
  requests.length = 0;
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation((() => {
    proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    proc.stdin.on("data", (data: Buffer) => {
      for (const line of String(data).split("\n").filter(Boolean)) {
        const request = JSON.parse(line);
        if (request.method) requests.push({ method: request.method, params: request.params });
        const reply = (result: unknown) => proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
        if (request.method === "initialize") reply({});
        if (request.method === "tools/list") reply({ tools: [] });
        if (request.method === "prompts/list") reply({ prompts: [{ name: "greet", arguments: [{ name: "who", required: true }] }] });
        if (request.method === "prompts/get") reply({ messages: [{ role: "user", content: { type: "text", text: `Hello ${request.params.arguments.who}` } }] });
      }
    });
    return proc;
  }) as never);
});

const server = { name: "fixture", transport: "stdio" as const, command: process.execPath, enabled: true };

describe("McpManager prompts", () => {
  it("lists and fetches prompts of connected servers and tracks a revision", async () => {
    const manager = new McpManager();
    expect(manager.promptRevision()).toBe("");
    await manager.sync([server]);
    const revision = manager.promptRevision();
    expect(revision).toContain("fixture#");
    expect(await manager.listPrompts()).toEqual([{ server: "fixture", scope: "user", prompts: [{ name: "greet", arguments: [{ name: "who", required: true }] }] }]);
    expect(await manager.getPrompt("fixture", "greet", { who: "Ada" })).toEqual({ text: "Hello Ada", truncated: false });
    expect(requests.find((r) => r.method === "prompts/get")?.params).toEqual({ name: "greet", arguments: { who: "Ada" } });
    proc.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/prompts/list_changed" }) + "\n");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(manager.promptRevision()).not.toBe(revision);
    manager.disposeAll();
  });

  it("offers nothing and refuses a fetch once the server is gone", async () => {
    const manager = new McpManager();
    await manager.sync([{ ...server, enabled: false }]);
    expect(await manager.listPrompts()).toEqual([]);
    await expect(manager.getPrompt("fixture", "greet")).rejects.toThrow(/not connected/);
  });
});
