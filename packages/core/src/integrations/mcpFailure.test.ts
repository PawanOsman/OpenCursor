/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { classifyMcpFailure } from "./mcpFailure";

const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);
const stdio = { transport: "stdio", command: "npx" };
const http = { transport: "http", url: "http://127.0.0.1:1/mcp" };

describe("classifyMcpFailure", () => {
  const table: [string, unknown, Parameters<typeof classifyMcpFailure>[1], string][] = [
    ["spawn ENOENT", err("spawn nope ENOENT", { code: "ENOENT" }), { config: { ...stdio, command: "nope" } }, "command-not-found"],
    ["windows not recognized", err("npx exited (code 1)"), { config: stdio, stderrTail: "'foo' is not recognized as an internal or external command" }, "command-not-found"],
    ["posix command not found", err("sh exited (code 127)"), { config: stdio, stderrTail: "sh: foo: command not found" }, "command-not-found"],
    ["EACCES", err("spawn x EACCES", { code: "EACCES" }), { config: stdio }, "permission-denied"],
    ["exit before init", err("node exited (code 2): boom"), { config: stdio, exitCode: 2, stderrTail: "boom" }, "process-exited"],
    ["closed", err("MCP server closed"), { config: stdio }, "process-exited"],
    ["timeout", err("timeout: MCP initialize"), { config: stdio, phase: "initialize", timeoutMs: 5000 }, "timeout"],
    ["sdk timeout", err("Request timed out", { code: -32001 }), { config: http }, "timeout"],
    ["401 no creds", err("HTTP 401", { code: 401 }), { config: http }, "auth-required"],
    ["401 with header", err("HTTP 401 Unauthorized", { code: 401 }), { config: { ...http, headers: { Authorization: "Bearer x" } } }, "auth-failed"],
    ["401 after token", err("Unauthorized"), { config: http, hadToken: true }, "auth-failed"],
    ["UnauthorizedError", Object.assign(new Error("x"), { name: "UnauthorizedError" }), { config: http }, "auth-required"],
    ["403", err("HTTP 403 forbidden", { code: 403 }), { config: http }, "forbidden"],
    ["ECONNREFUSED", err("fetch failed", { cause: { code: "ECONNREFUSED" } }), { config: http }, "network"],
    ["ENOTFOUND", err("getaddrinfo ENOTFOUND host", { code: "ENOTFOUND" }), { config: http }, "network"],
    ["ECONNRESET", err("read ECONNRESET", { code: "ECONNRESET" }), { config: http }, "network"],
    ["TLS", err("self-signed certificate", { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }), { config: http }, "tls"],
    ["json parse", new SyntaxError("Unexpected token h in JSON at position 0"), { config: stdio }, "protocol"],
    ["rpc error", err("Invalid request", { code: -32600 }), { config: http }, "protocol"],
    ["404 on http", err("Error POSTing to endpoint (HTTP 404)", { code: 404 }), { config: http }, "protocol"],
    ["banner", err("something odd"), { config: stdio, stdoutNoise: ["Server started on port 3000"] }, "protocol"],
    ["invalid config", err("Remote MCP requires HTTPS, or HTTP on localhost."), {}, "invalid-config"],
    ["cancelled flag", err("whatever"), { cancelled: true }, "cancelled"],
    ["abort", Object.assign(new Error("The operation was aborted"), { name: "AbortError" }), {}, "cancelled"],
    ["unknown", err("weird"), {}, "unknown"],
  ];
  it.each(table)("%s", (_label, error, context, kind) => {
    const failure = classifyMcpFailure(error, context);
    expect(failure.kind).toBe(kind);
    expect(failure.title).toBeTruthy();
    expect(failure.hint).toBeTruthy();
  });

  it("suggests the other HTTP transport for 404/405", () => {
    expect(classifyMcpFailure(err("HTTP 405", { code: 405 }), { config: http }).hint).toMatch(/SSE/);
    expect(classifyMcpFailure(err("HTTP 404", { code: 404 }), { config: { transport: "sse" } }).hint).toMatch(/Streamable/);
  });
  it("treats a timeout with stdout noise as a protocol problem and includes stderr in the detail", () => {
    const failure = classifyMcpFailure(err("timeout: MCP initialize"), { config: stdio, stdoutNoise: ["Listening..."], stderrTail: "warn: x" });
    expect(failure.kind).toBe("protocol");
    expect(failure.detail).toContain("Listening...");
    expect(classifyMcpFailure(err("npx exited (code 1)"), { config: stdio, exitCode: 1, stderrTail: "line1\nline2" }).detail).toContain("line2");
  });
});
