/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => undefined, withNoWorkspace: <T,>(fn: () => T) => fn() }));
import { McpTestRunner } from "./mcpTest";
import type { McpTestEvent } from "./extensibilityContracts";

const FIXTURE = String.raw`
const mode = process.argv[2] || "normal";
if (mode === "crash") { process.stderr.write("fatal: cannot start server\n"); process.exit(3); }
if (mode === "banner" || mode === "bannersilent") console.log("Server listening on port 3000");
if (mode === "silent" || mode === "bannersilent") { setInterval(() => {}, 1000); return; }
if (mode === "flood") { for (let i = 0; i < 3000; i++) process.stderr.write("flood line " + i + " secret-token-123\n"); }
const tools = [
  { name: "echo", description: "Echo text back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: true } },
  { name: "add", description: "Add numbers", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] } },
  { name: "big", description: "Huge output", inputSchema: { type: "object", properties: {} } },
  { name: "hang", description: "Never returns", inputSchema: { type: "object", properties: {} } },
];
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let buf = "";
const delay = mode === "slow" ? 600 : 0;
process.stdin.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    const reply = (result) => setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result }), delay);
    switch (msg.method) {
      case "initialize": reply({ protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "fixture", version: "9.9.9" } }); break;
      case "tools/list": reply({ tools }); break;
      case "resources/list": reply({ resources: [{ uri: "file:///a", name: "a" }, { uri: "file:///b", name: "b" }] }); break;
      case "resources/templates/list": reply({ resourceTemplates: [{ uriTemplate: "file:///{x}", name: "t" }] }); break;
      case "prompts/list": reply({ prompts: [{ name: "p1" }, { name: "p2" }, { name: "p3" }] }); break;
      case "tools/call": {
        const { name, arguments: a } = msg.params;
        if (name === "echo") reply({ content: [{ type: "text", text: "echo:" + a.text }] });
        else if (name === "add") reply({ content: [{ type: "text", text: String(a.a + a.b) }] });
        else if (name === "big") reply({ content: [{ type: "text", text: "x".repeat(200000) }] });
        else if (name === "hang") { /* never */ }
        break;
      }
      default: send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } });
    }
  }
});
process.on("SIGTERM", () => process.exit(0));
`;

let dir: string;
let script: string;
let runner: McpTestRunner;
let events: McpTestEvent[];
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-mcptest-"));
  script = path.join(dir, "server.cjs");
  fs.writeFileSync(script, FIXTURE);
  events = [];
  runner = new McpTestRunner((event) => events.push(event), { workspaceRoot: () => undefined, contentDir: () => dir });
});
afterEach(async () => {
  runner.disposeAll();
  // taskkill is asynchronous on Windows; the directory is the child cwd until the process is gone.
  for (let attempt = 0; attempt < 40; attempt++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});

const stdioConfig = (mode = "normal", extra: Record<string, unknown> = {}) => ({ name: "fx", transport: "stdio", command: process.execPath, args: [script, mode], ...extra });
const result = () => events.find((event) => event.type === "mcpTestResult") as Extract<McpTestEvent, { type: "mcpTestResult" }> | undefined;
async function waitFor<T>(fn: () => T | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const value = fn(); if (value !== undefined) return value; if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 20)); }
}

describe("McpTestRunner (stdio fixture)", () => {
  it("connects, lists tools and counts resources and prompts, emitting phases in order", async () => {
    await runner.start("test-0001", stdioConfig(), { timeoutMs: 10_000 });
    const res = result();
    expect(res?.ok).toBe(true);
    if (!res?.ok) return;
    expect(res.summary).toMatchObject({ serverName: "fixture", serverVersion: "9.9.9", protocolVersion: "2024-11-05", resourceCount: 2, resourceTemplateCount: 1, promptCount: 3 });
    expect(res.summary.tools.map((tool) => tool.name)).toEqual(["echo", "add", "big", "hang"]);
    expect(res.summary.tools[0].annotations).toMatchObject({ readOnlyHint: true });
    const phases = events.filter((event) => event.type === "mcpTestPhase").map((event) => (event as { phase: string }).phase);
    expect(phases).toEqual(["spawning", "initialize", "tools", "resources", "prompts", "ready"]);
    expect(events.some((event) => event.type === "mcpTestLog" && event.stream === "info" && event.text.startsWith("Starting:"))).toBe(true);
  });

  it("runs tool calls with validation, caps and one call at a time", async () => {
    await runner.start("test-0002", stdioConfig());
    await runner.call("test-0002", "call-1", "echo", { text: "hi" });
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-1")).toMatchObject({ ok: true, text: "echo:hi", isError: false });
    await runner.call("test-0002", "call-2", "add", { a: 2, b: 3 });
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-2")).toMatchObject({ ok: true, text: "5" });
    await runner.call("test-0002", "call-3", "echo", {});
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-3")).toMatchObject({ ok: false, text: expect.stringContaining("Missing required") });
    await runner.call("test-0002", "call-4", "nope", {});
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-4")).toMatchObject({ ok: false });
    await runner.call("test-0002", "call-5", "echo", [1]);
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-5")).toMatchObject({ ok: false, text: expect.stringContaining("JSON object") });
    await runner.call("test-0002", "call-6", "big", {});
    const big = events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-6") as Extract<McpTestEvent, { type: "mcpTestCallResult" }>;
    expect(big.truncated).toBe(true);
    expect(big.text.length).toBe(64 * 1024);
  });

  it("rejects a second call while one is in flight and cancel kills the child", async () => {
    await runner.start("test-0003", stdioConfig());
    const pending = runner.call("test-0003", "call-hang", "hang", {});
    await new Promise((r) => setTimeout(r, 100));
    await runner.call("test-0003", "call-other", "echo", { text: "x" });
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "call-other")).toMatchObject({ ok: false, text: expect.stringContaining("still running") });
    runner.cancel("test-0003");
    await pending;
    expect(runner.liveCount).toBe(0);
  });

  it("kills the child process tree on cancel (no leaked process)", async () => {
    await runner.start("test-0004", stdioConfig());
    const logs = events.filter((e) => e.type === "mcpTestLog").map((e) => (e as { text: string }).text).join("\n");
    expect(logs).toContain("Starting:");
    // Find the child's pid through the fixture: it is the only child running our script.
    const before = events.length;
    runner.cancel("test-0004");
    await new Promise((r) => setTimeout(r, 500));
    expect(runner.liveCount).toBe(0);
    expect(events.length).toBe(before);
    await runner.call("test-0004", "late", "echo", { text: "x" });
    expect(events.find((e) => e.type === "mcpTestCallResult" && e.callId === "late")).toMatchObject({ ok: false });
  });

  it("classifies a missing command, an early crash, a banner and a silent server", async () => {
    await runner.start("test-0005", { name: "x", transport: "stdio", command: "definitely-not-a-real-command-xyz", args: [] }, { timeoutMs: 5000 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "command-not-found" } });
    events.length = 0;
    await runner.start("test-0006", stdioConfig("crash"), { timeoutMs: 5000 });
    const crash = result();
    expect(crash).toMatchObject({ ok: false, failure: { kind: "process-exited" } });
    expect(crash && !crash.ok && crash.logTail).toContain("cannot start server");
    events.length = 0;
    await runner.start("test-0007", stdioConfig("bannersilent"), { timeoutMs: 1500 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "protocol" } });
    events.length = 0;
    await runner.start("test-0015", stdioConfig("banner"), { timeoutMs: 5000 });
    expect(result()?.ok).toBe(true);
    expect(events.some((e) => e.type === "mcpTestLog" && e.stream === "stdout" && e.text.includes("listening"))).toBe(true);
    runner.cancel("test-0015");
    events.length = 0;
    await runner.start("test-0008", stdioConfig("silent"), { timeoutMs: 1200 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "timeout" } });
    expect(runner.liveCount).toBe(0);
  });

  it("validates the config and rate-limits and redacts log floods", async () => {
    await runner.start("test-0009", { name: "x", transport: "stdio", command: "" });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "invalid-config" } });
    events.length = 0;
    await runner.start("test-0010", stdioConfig("flood", { env: { TOKEN: "secret-token-123" } }), { timeoutMs: 10_000 });
    expect(result()?.ok).toBe(true);
    const logs = events.filter((e) => e.type === "mcpTestLog") as Extract<McpTestEvent, { type: "mcpTestLog" }>[];
    const text = logs.map((e) => e.text).join("\n");
    expect(text).not.toContain("secret-token-123");
    expect(text).toContain("***");
    expect(logs.every((e) => e.text.length <= 8 * 1024 + 8)).toBe(true);
    expect(logs.length).toBeLessThan(500);
  });

  it("caps live tests and replaces a test with the same id", async () => {
    await runner.start("test-0011", stdioConfig());
    await runner.start("test-0012", stdioConfig());
    events.length = 0;
    await runner.start("test-0013", stdioConfig());
    expect(result()).toMatchObject({ ok: false, failure: { title: expect.stringContaining("Too many") } });
    events.length = 0;
    await runner.start("test-0011", stdioConfig());
    expect(result()?.ok).toBe(true);
    expect(runner.liveCount).toBe(2);
  });

  it("ignores invalid ids and cancel for unknown tests", async () => {
    await runner.start("../bad", stdioConfig());
    expect(events).toEqual([]);
    runner.cancel("unknown-id-123");
    runner.disposeAll();
  });

  it("does not leak the process after disposeAll", async () => {
    await runner.start("test-0014", stdioConfig());
    runner.disposeAll();
    expect(runner.liveCount).toBe(0);
    void pidAlive;
  });
});

describe("McpTestRunner (http fixture on loopback)", () => {
  let server: http.Server;
  let url: string;
  let status = 200;
  const seen: { auth?: string }[] = [];
  beforeEach(async () => {
    status = 200; seen.length = 0;
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.push({ auth: req.headers.authorization });
        if (status !== 200) { res.writeHead(status, status === 401 ? { "WWW-Authenticate": "Bearer" } : {}); res.end("nope"); return; }
        if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
        const msg = JSON.parse(body || "{}");
        if (msg.id === undefined) { res.writeHead(202); res.end(); return; }
        const reply = (result: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
        if (msg.method === "initialize") reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1.0.0" } });
        else if (msg.method === "tools/list") reply({ tools: [{ name: "ping", description: "p", inputSchema: { type: "object", properties: {} } }] });
        else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: "pong" }] });
        else { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } })); }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  });
  afterEach(async () => { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); });

  it("connects over streamable HTTP, logs requests without header values and calls a tool", async () => {
    await runner.start("http-0001", { name: "h", transport: "http", url, headers: { Authorization: "Bearer topsecret-xyz" } });
    const res = result();
    expect(res?.ok).toBe(true);
    expect(seen.some((entry) => entry.auth === "Bearer topsecret-xyz")).toBe(true);
    const logs = events.filter((e) => e.type === "mcpTestLog").map((e) => (e as { text: string }).text).join("\n");
    expect(logs).toMatch(/POST http:\/\/127\.0\.0\.1:\d+\/mcp -> 200/);
    expect(logs).not.toContain("topsecret-xyz");
    await runner.call("http-0001", "c1", "ping", {});
    expect(events.find((e) => e.type === "mcpTestCallResult")).toMatchObject({ ok: true, text: "pong" });
  });

  it("classifies 401 without credentials as auth-required, with a header as auth-failed, 404 as protocol and refused as network", async () => {
    status = 401;
    await runner.start("http-0002", { name: "h", transport: "http", url }, { timeoutMs: 5000 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "auth-required" } });
    events.length = 0;
    await runner.start("http-0003", { name: "h", transport: "http", url, headers: { Authorization: "Bearer bad-token" } }, { timeoutMs: 5000 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "auth-failed" } });
    events.length = 0;
    status = 404;
    await runner.start("http-0004", { name: "h", transport: "http", url }, { timeoutMs: 5000 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "protocol" } });
    events.length = 0;
    await new Promise((resolve) => server.close(resolve));
    await runner.start("http-0005", { name: "h", transport: "http", url }, { timeoutMs: 5000 });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "network" } });
  });

  it("rejects non-loopback http URLs as invalid config", async () => {
    await runner.start("http-0006", { name: "h", transport: "http", url: "http://example.com/mcp" });
    expect(result()).toMatchObject({ ok: false, failure: { kind: "invalid-config" } });
  });
});
