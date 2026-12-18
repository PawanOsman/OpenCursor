/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { exportMcpJson, parseMcpImport } from "./mcpConfigFormat";
import { commandLine, draftFromConfig, draftToConfig, emptyDraft, isSecretKey, maskValue, splitCommandLine, validateDraft } from "./mcpDraft";

describe("parseMcpImport", () => {
  it("reads Claude Desktop config", () => {
    const result = parseMcpImport(JSON.stringify({ mcpServers: { fs: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"], env: { TOKEN: "abc" } } } }));
    expect(result.error).toBeUndefined();
    expect(result.servers[0].config).toEqual({ name: "fs", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"], env: { TOKEN: "abc" }, enabled: true });
  });
  it("reads Cursor url/headers servers with and without type", () => {
    const result = parseMcpImport(JSON.stringify({ mcpServers: { a: { url: "https://x.example/mcp", headers: { Authorization: "Bearer t" } }, b: { type: "sse", url: "http://localhost:3000/sse" } } }));
    expect(result.servers.map((s) => [s.config.name, s.config.transport])).toEqual([["a", "http"], ["b", "sse"]]);
    expect(result.servers[0].config.headers).toEqual({ Authorization: "Bearer t" });
  });
  it("reads VS Code mcp.json with inputs and flags placeholders", () => {
    const result = parseMcpImport(JSON.stringify({ inputs: [{ id: "k", type: "promptString" }], servers: { gh: { type: "http", url: "https://api.example/mcp", headers: { Authorization: "Bearer ${input:k}" } }, local: { type: "stdio", command: "node", args: ["${workspaceFolder}/s.js"] } } }));
    expect(result.warnings.join(" ")).toMatch(/inputs/);
    expect(result.servers).toHaveLength(2);
    expect(result.servers[0].warnings.join(" ")).toMatch(/placeholders/);
  });
  it("reads a single server object, a bare map and add-json style", () => {
    expect(parseMcpImport('{"command":"uvx","args":["mcp-server-time"]}').servers[0].config).toMatchObject({ name: "mcp-server-time", command: "uvx" });
    expect(parseMcpImport('{"one":{"command":"a"},"two":{"url":"https://e.com/m"}}').servers.map((s) => s.config.name)).toEqual(["one", "two"]);
    const addJson = parseMcpImport(`claude mcp add-json weather '{"type":"http","url":"https://w.example/mcp"}'`);
    expect(addJson.servers[0].config).toMatchObject({ name: "weather", transport: "http", url: "https://w.example/mcp" });
  });
  it("reads plain and claude mcp add command lines", () => {
    expect(parseMcpImport("npx -y @scope/pkg-name@1.2.3 --flag").servers[0].config).toMatchObject({ name: "pkg-name", command: "npx", args: ["-y", "@scope/pkg-name@1.2.3", "--flag"] });
    expect(parseMcpImport("claude mcp add -e KEY=v files -- npx -y server-fs /tmp").servers[0].config).toMatchObject({ name: "files", command: "npx", args: ["-y", "server-fs", "/tmp"], env: { KEY: "v" } });
    expect(parseMcpImport("claude mcp add --transport sse linear https://mcp.linear.app/sse").servers[0].config).toMatchObject({ name: "linear", transport: "sse", url: "https://mcp.linear.app/sse" });
    expect(parseMcpImport("https://example.com/mcp").servers[0].config).toMatchObject({ transport: "http", name: "example.com" });
  });
  it("splits an inline command with arguments", () => {
    const result = parseMcpImport('{"mcpServers":{"x":{"command":"npx -y pkg"}}}');
    expect(result.servers[0].config).toMatchObject({ command: "npx", args: ["-y", "pkg"] });
    expect(result.servers[0].warnings.join(" ")).toMatch(/split/);
  });
  it("reports malformed input clearly", () => {
    expect(parseMcpImport("").error).toMatch(/Paste/);
    expect(parseMcpImport("{ nope").error).toMatch(/Invalid JSON/);
    expect(parseMcpImport("[1,2]").error).toBeTruthy();
    expect(parseMcpImport('{"hello":"world"}').error).toMatch(/No MCP servers/);
    const partial = parseMcpImport('{"mcpServers":{"ok":{"command":"a"},"bad":{"note":1}}}');
    expect(partial.servers).toHaveLength(1);
    expect(partial.warnings.join(" ")).toMatch(/Skipped 1/);
  });
  it("tolerates trailing commas", () => {
    expect(parseMcpImport('{"mcpServers":{"a":{"command":"x",},},}').servers).toHaveLength(1);
  });
});

describe("exportMcpJson", () => {
  const configs = [
    { name: "local", transport: "stdio" as const, command: "npx", args: ["-y", "p"], env: { API_KEY: "secret1", MODE: "prod" }, enabled: true },
    { name: "remote", transport: "http" as const, url: "https://e.com/mcp", headers: { Authorization: "Bearer zzz", "X-Team": "a" }, enabled: false },
  ];
  it("redacts secrets by default in both formats", () => {
    const claude = JSON.parse(exportMcpJson(configs, "claude", false));
    expect(claude.mcpServers.local.env).toEqual({ API_KEY: "<redacted>", MODE: "prod" });
    expect(claude.mcpServers.remote).toMatchObject({ type: "http", headers: { Authorization: "<redacted>", "X-Team": "a" }, disabled: true });
    const vscode = JSON.parse(exportMcpJson(configs, "vscode", false));
    expect(vscode.servers.local.type).toBe("stdio");
  });
  it("includes secrets on request and round-trips", () => {
    const text = exportMcpJson(configs, "claude", true);
    expect(text).toContain("secret1");
    const back = parseMcpImport(text);
    expect(back.servers.map((s) => s.config.name)).toEqual(["local", "remote"]);
    expect(back.servers[0].config.env).toEqual({ API_KEY: "secret1", MODE: "prod" });
    expect(back.servers[1].config.enabled).toBe(false);
  });
});

describe("splitCommandLine", () => {
  it.each([
    ["npx -y pkg", ["npx", "-y", "pkg"]],
    ['node "C:\\Program Files\\app\\s.js" --x', ["node", "C:\\Program Files\\app\\s.js", "--x"]],
    ["python 'a b' c\\ d", ["python", "a b", "c d"]],
    ['say "he said \\"hi\\""', ["say", 'he said "hi"']],
    ['a "" b', ["a", "", "b"]],
    ["   spaced   out  ", ["spaced", "out"]],
    ["C:\\tools\\x.exe arg", ["C:\\tools\\x.exe", "arg"]],
    ["", []],
  ])("%j", (line, words) => { expect(splitCommandLine(line)).toEqual(words); });
  it("commandLine quotes risky arguments", () => {
    expect(commandLine("npx", ["-y", "a b", ""])).toBe('npx -y "a b" ""');
  });
});

describe("drafts", () => {
  const ctx = { existingNames: ["taken"], hasFolder: true };
  it("round trips stdio configs with env and cwd", () => {
    const config = { name: "x", transport: "stdio" as const, command: "node", args: ["a", "b"], env: { K: "v" }, cwd: "C:/w", timeoutMs: 20000, enabled: true };
    const draft = draftFromConfig(config);
    const result = validateDraft(draft, ctx);
    expect(result.ok).toBe(true);
    expect(result.config).toMatchObject(config);
  });
  it("detects bearer, headers and oauth modes", () => {
    expect(draftFromConfig({ name: "a", transport: "http", url: "https://e.com", headers: { Authorization: "Bearer abc" }, enabled: true })).toMatchObject({ auth: "bearer", bearer: "abc" });
    expect(draftFromConfig({ name: "a", transport: "http", url: "https://e.com", headers: { Authorization: "Bearer abc", "X-A": "b" }, enabled: true }).auth).toBe("headers");
    expect(draftFromConfig({ name: "a", transport: "http", url: "https://e.com", oauth: { clientId: "c", scopes: ["s"] }, enabled: true })).toMatchObject({ auth: "oauth", oauthScopes: "s" });
    const bearer = { ...emptyDraft(), name: "r", transport: "http" as const, url: "https://e.com", auth: "bearer" as const, bearer: "tok" };
    expect(draftToConfig(bearer).headers).toEqual({ Authorization: "Bearer tok" });
  });
  it("validates fields, names, duplicates and scope", () => {
    const base = { ...emptyDraft(), name: "ok", command: "node" };
    expect(validateDraft(base, ctx).ok).toBe(true);
    expect(validateDraft({ ...base, name: "" }, ctx).errors.name).toBeTruthy();
    expect(validateDraft({ ...base, name: "Taken" }, ctx).errors.name).toMatch(/exists/);
    expect(validateDraft({ ...base, name: "taken" }, { ...ctx, original: "taken" }).ok).toBe(true);
    expect(validateDraft({ ...base, command: " " }, ctx).errors.command).toBeTruthy();
    expect(validateDraft({ ...base, scope: "project" }, { ...ctx, hasFolder: false }).errors.scope).toMatch(/folder/);
    expect(validateDraft({ ...base, env: [{ id: "1", key: "A", value: "1" }, { id: "2", key: "a", value: "2" }] }, ctx).errors.env).toMatch(/twice/);
    expect(validateDraft({ ...base, env: [{ id: "1", key: "1bad", value: "1" }] }, ctx).errors.env).toMatch(/valid/);
    expect(validateDraft({ ...base, timeoutMs: "10" }, ctx).errors.timeoutMs).toBeTruthy();
    const remote = { ...emptyDraft(), name: "r", transport: "http" as const, url: "http://example.com/mcp" };
    // Plain http is accepted on any host since 8452ec5 ("allow plain http remote mcp servers on any host"); only other schemes and URL credentials are refused.
    expect(validateDraft(remote, ctx).errors.url).toBeUndefined();
    expect(validateDraft({ ...remote, url: "http://localhost:3000/mcp" }, ctx).errors.url).toBeUndefined();
    expect(validateDraft({ ...remote, url: "ftp://example.com/mcp" }, ctx).errors.url).toMatch(/http:\/\/ or https:\/\//);
    expect(validateDraft({ ...remote, url: "https://user:secret@example.com/mcp" }, ctx).errors.url).toMatch(/Credentials/);
    expect(validateDraft({ ...remote, url: "https://example.com/mcp", auth: "bearer" }, ctx).errors.bearer).toBeTruthy();
    expect(validateDraft({ ...remote, url: "https://example.com/mcp", auth: "headers", headers: [{ id: "1", key: "X", value: "1" }, { id: "2", key: "x", value: "2" }] }, ctx).errors.headers).toMatch(/twice/);
  });
  it("secret key detection and masking", () => {
    expect(["API_KEY", "GITHUB_TOKEN", "password", "Secret", "AUTH_HEADER", "MODE"].map(isSecretKey)).toEqual([true, true, true, true, true, false]);
    expect(maskValue("")).toBe("");
    expect(maskValue("abcdefghijklmnopqrstuvwxyz")).toHaveLength(12);
  });
});
