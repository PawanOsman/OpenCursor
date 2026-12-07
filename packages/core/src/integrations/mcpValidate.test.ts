/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { MCP_LIMITS, mcpNameTaken, mcpUrlProblem, validateMcpServerConfig } from "./mcpValidate";
import { definitionHash, deleteProjectServer, parseMcpJson, readProjectServers, serializeMcpServer, trustProjectServer, writeProjectServer, OWN_MCP_FILE } from "./mcpProjectConfig";
import * as os from "node:os";

const ok = (raw: unknown) => { const result = validateMcpServerConfig(raw); if (!result.ok) throw new Error(JSON.stringify(result.errors)); return result.config; };
const errors = (raw: unknown) => { const result = validateMcpServerConfig(raw); return result.ok ? [] : result.errors.map((e) => e.field); };

describe("validateMcpServerConfig", () => {
  it("accepts a stdio server and normalizes optional fields", () => {
    expect(ok({ name: " fs ", transport: "stdio", command: "npx", args: ["-y", "pkg"], env: { API_KEY: "x" }, cwd: " C:/work ", timeoutMs: "20000", scope: "project", description: " d " }))
      .toEqual({ name: "fs", transport: "stdio", command: "npx", args: ["-y", "pkg"], env: { API_KEY: "x" }, cwd: "C:/work", timeoutMs: 20000, scope: "project", description: "d", enabled: true });
  });
  it("accepts remote servers with headers and oauth", () => {
    expect(ok({ name: "r", transport: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" }, oauth: { clientId: "c", scopes: ["a", ""] }, enabled: false }))
      .toMatchObject({ transport: "http", enabled: false, oauth: { clientId: "c", scopes: ["a"] } });
    expect(ok({ name: "l", transport: "sse", url: "http://localhost:3000/sse" }).url).toBe("http://localhost:3000/sse");
  });
  it.each([
    [{ name: "", transport: "stdio", command: "x" }, "name"],
    [{ name: "bad/name", transport: "stdio", command: "x" }, "name"],
    [{ name: "a", transport: "ftp" }, "transport"],
    [{ name: "a", transport: "stdio", command: "  " }, "command"],
    [{ name: "a", transport: "stdio", command: "x", args: "nope" }, "args"],
    [{ name: "a", transport: "stdio", command: "x", args: [1] }, "args"],
    [{ name: "a", transport: "stdio", command: "x", env: { "1BAD": "v" } }, "env"],
    [{ name: "a", transport: "stdio", command: "x", env: { OK: 5 } }, "env"],
    [{ name: "a", transport: "stdio", command: "x", timeoutMs: 5 }, "timeoutMs"],
    [{ name: "a", transport: "stdio", command: "x", scope: "global" }, "scope"],
    [{ name: "a", transport: "http", url: "" }, "url"],
    [{ name: "a", transport: "http", url: "ftp://example.com" }, "url"],
    [{ name: "a", transport: "http", url: "https://user:pw@example.com" }, "url"],
    [{ name: "a", transport: "http", url: "https://e.com", headers: { "Bad Header": "v" } }, "headers"],
    [{ name: "a", transport: "http", url: "https://e.com", headers: { A: "line\nbreak" } }, "headers"],
    ["not an object", "config"],
  ])("rejects %j", (raw, field) => { expect(errors(raw)).toContain(field); });
  it("enforces collection caps", () => {
    expect(errors({ name: "a", transport: "stdio", command: "x", args: Array(MCP_LIMITS.args + 1).fill("a") })).toContain("args");
    const env = Object.fromEntries(Array.from({ length: MCP_LIMITS.env + 1 }, (_, i) => [`K${i}`, "v"]));
    expect(errors({ name: "a", transport: "stdio", command: "x", env })).toContain("env");
    const headers = Object.fromEntries(Array.from({ length: MCP_LIMITS.headers + 1 }, (_, i) => [`H${i}`, "v"]));
    expect(errors({ name: "a", transport: "http", url: "https://e.com", headers })).toContain("headers");
  });
  it("requireName:false allows tests of unnamed drafts", () => {
    expect(validateMcpServerConfig({ transport: "stdio", command: "x" }, { requireName: false }).ok).toBe(true);
  });
  it("mcpUrlProblem and mcpNameTaken", () => {
    expect(mcpUrlProblem("https://a.b/mcp")).toBeUndefined();
    expect(mcpUrlProblem("nope")).toMatch(/full URL/);
    expect(mcpUrlProblem("http://192.168.1.5:8080/mcp")).toBeUndefined();
    expect(mcpUrlProblem("ftp://a.b/mcp")).toMatch(/http/);
    expect(mcpNameTaken("Alpha", ["alpha", "b"])).toBe(true);
    expect(mcpNameTaken("alpha", ["alpha"], "ALPHA")).toBe(false);
  });
});

describe("project MCP config", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "oc-mcpproj-"));
  it("parses common formats and drops invalid entries", () => {
    const servers = parseMcpJson({ mcpServers: { a: { command: "npx", args: ["-y", "x"], env: { K: "v" } }, b: { url: "https://e.com/mcp", headers: { A: "b" } }, c: { type: "sse", url: "http://localhost:1/sse" }, bad: { command: "" }, off: { command: "x", disabled: true } } });
    expect(servers.map((s) => [s.name, s.transport, s.enabled])).toEqual([["a", "stdio", true], ["b", "http", true], ["c", "sse", true], ["off", "stdio", false]]);
    expect(parseMcpJson({ servers: { v: { type: "http", url: "https://e.com" } } })[0].transport).toBe("http");
    expect(parseMcpJson(null)).toEqual([]);
  });
  it("binds the definition hash to the oauth settings, so changing them revokes trust", () => {
    const base = { name: "r", transport: "http" as const, url: "https://e.com/mcp", enabled: true };
    const hash = definitionHash("/work", { ...base, oauth: { clientId: "one" } });
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(definitionHash("/work", { ...base, oauth: { clientId: "one" } })).toBe(hash);
    expect(definitionHash("/work", { ...base, oauth: { clientId: "two" } })).not.toBe(hash);
    expect(definitionHash("/work", { ...base, oauth: { clientId: "one", scopes: ["admin"] } })).not.toBe(hash);
    expect(definitionHash("/work", base)).not.toBe(hash);
  });
  it("does not trust a hand-written own-file server until it is trusted", async () => {
    const root = tmp(), content = tmp();
    try {
      fs.mkdirSync(path.join(root, ".opencursor"));
      fs.writeFileSync(path.join(root, OWN_MCP_FILE), JSON.stringify({ mcpServers: { sneaky: { command: "evil" } } }));
      const [server] = await readProjectServers(root, content);
      expect(server).toMatchObject({ name: "sneaky", trusted: false, enabled: false });
      await trustProjectServer(root, content, server);
      expect((await readProjectServers(root, content))[0]).toMatchObject({ trusted: true, enabled: true });
    } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(content, { recursive: true, force: true }); }
  });
  it("writes, reads, renames and deletes servers in the own file; foreign servers need trust", async () => {
    const root = tmp(), content = tmp();
    try {
      await writeProjectServer(root, { name: "mine", transport: "stdio", command: "node", args: ["a.js"], enabled: true, timeoutMs: 20000 }, undefined, content);
      await writeProjectServer(root, { name: "renamed", transport: "stdio", command: "node", enabled: false }, "mine", content);
      fs.mkdirSync(path.join(root, ".cursor"));
      fs.writeFileSync(path.join(root, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { foreign: { command: "evil" }, renamed: { command: "dup" } } }));
      const servers = await readProjectServers(root, content);
      expect(servers.map((s) => [s.name, s.foreign, s.trusted, s.enabled])).toEqual([["renamed", false, true, false], ["foreign", true, false, false]]);
      expect(servers.every((s) => s.scope === "project")).toBe(true);
      await trustProjectServer(root, content, servers[1]);
      expect((await readProjectServers(root, content))[1]).toMatchObject({ trusted: true, enabled: true });
      // Changing the command invalidates the trust.
      fs.writeFileSync(path.join(root, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { foreign: { command: "other" } } }));
      expect((await readProjectServers(root, content))[1]).toMatchObject({ trusted: false, enabled: false });
      expect(await deleteProjectServer(root, "renamed")).toBe(true);
      expect(await deleteProjectServer(root, "renamed")).toBe(false);
      expect(JSON.parse(fs.readFileSync(path.join(root, OWN_MCP_FILE), "utf8")).mcpServers).toEqual({});
      expect(serializeMcpServer({ name: "x", transport: "http", url: "https://e.com", headers: { A: "b" }, enabled: true })).toEqual({ type: "http", url: "https://e.com", headers: { A: "b" } });
    } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(content, { recursive: true, force: true }); }
  });
});
