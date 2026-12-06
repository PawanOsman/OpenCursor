/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createZip } from "../integrations/zipArchive";

const state = vi.hoisted(() => ({ content: "", root: undefined as string | undefined, saved: [] as unknown[] }));
const ui = vi.hoisted(() => ({ warn: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined) }));
vi.mock("vscode", () => ({
  window: { showInputBox: vi.fn(), showErrorMessage: vi.fn(), showWarningMessage: ui.warn, showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showTextDocument: vi.fn(async () => undefined) },
  workspace: { fs: { delete: vi.fn(async () => undefined) }, openTextDocument: vi.fn(async () => ({})) },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));
vi.mock("../dataHome", () => ({ userContentDir: () => state.content, opencursorHome: () => state.content }));
vi.mock("../context/workspaceUtils", () => ({ hasWorkspaceFolder: () => !!state.root, getWorkspaceRoot: () => state.root }));
vi.mock("../integrations/mcpClient", () => ({ mcpManager: { refreshProjectServers: vi.fn(async () => undefined), savedConfigs: () => state.saved }, McpConnection: class {}, formatMcpToolResult: () => "" }));

import { ExtensibilityController } from "./settingsExtensibility";

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const dirs: string[] = [];
let posted: any[];
let controller: ExtensibilityController;

beforeEach(() => {
  state.content = tmp("oc-ext-content-"); state.root = undefined; state.saved = []; dirs.push(state.content);
  ui.warn.mockReset(); ui.warn.mockResolvedValue(undefined);
  posted = [];
  controller = new ExtensibilityController((message) => posted.push(message), async () => undefined);
});
afterAll(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });

const last = (type: string) => [...posted].reverse().find((message) => message.type === type);

async function upload(uploadId: string, data: Buffer, name = "pkg.zip") {
  await controller.handle({ type: "skillUploadChunk", requestId: "r1", uploadId, index: 0, total: 1, name, dataBase64: data.toString("base64") });
  await controller.handle({ type: "skillPreview", requestId: "r2", uploadId });
  return last("skillPreview");
}
const skillMd = (name: string) => Buffer.from(`---\nname: ${name}\ndescription: d\n---\nbody`);

describe("ExtensibilityController", () => {
  it("ignores unknown messages", async () => {
    expect(await controller.handle({ type: "somethingElse" })).toBe(false);
  });

  it("rejects an invalid upload id and out-of-order chunks", async () => {
    await controller.handle({ type: "skillUploadChunk", requestId: "r", uploadId: "../x", index: 0, total: 1, name: "a.zip", dataBase64: "" });
    expect(last("skillChunkAck").error).toMatch(/Invalid upload id/);
    await controller.handle({ type: "skillUploadChunk", requestId: "r", uploadId: "upload-abcdef", index: 1, total: 2, name: "a.zip", dataBase64: "" });
    expect(last("skillChunkAck").error).toMatch(/first chunk/);
  });

  it("refuses install without a plan and project scope without a folder", async () => {
    await controller.handle({ type: "skillInstall", requestId: "r", uploadId: "upload-abcdef", itemIds: ["s0"], scope: "user" });
    expect(last("skillInstalled").error).toMatch(/no longer available/);
    const preview = await upload("upload-good0001", createZip([{ name: "SKILL.md", data: skillMd("alpha") }]));
    expect(preview.preview.errors).toEqual([]);
    await controller.handle({ type: "skillInstall", requestId: "r3", uploadId: "upload-good0001", itemIds: ["s0"], scope: "project" });
    expect(last("skillInstalled").error).toMatch(/Open a folder/);
    await controller.handle({ type: "skillInstall", requestId: "r4", uploadId: "upload-good0001", itemIds: ["s0"], scope: "user", overwrite: "skip" });
    expect(fs.existsSync(path.join(state.content, "skills", "alpha", "SKILL.md"))).toBe(true);
  });

  it("writes nothing when the package has a traversal entry", async () => {
    const preview = await upload("upload-evil0001", createZip([{ name: "SKILL.md", data: skillMd("evil") }, { name: "../x.txt", data: Buffer.from("x") }]));
    expect(preview.preview.errors.length).toBeGreaterThan(0);
    await controller.handle({ type: "skillInstall", requestId: "r5", uploadId: "upload-evil0001", itemIds: ["s0"], scope: "user" });
    expect(last("skillInstalled").error).toBeTruthy();
    expect(fs.existsSync(path.join(state.content, "skills"))).toBe(false);
  });

  it("keep both renames the folder and the skill name", async () => {
    for (const id of ["upload-dup00001", "upload-dup00002"]) {
      await upload(id, createZip([{ name: "SKILL.md", data: skillMd("dup") }]));
      await controller.handle({ type: "skillInstall", requestId: "r6", uploadId: id, itemIds: ["s0"], scope: "user", overwrite: "rename" });
    }
    expect(fs.readFileSync(path.join(state.content, "skills", "dup-2", "SKILL.md"), "utf8")).toMatch(/^---\nname: dup-2\n/);
  });

  it("will not import an external skill that is not listed", async () => {
    await controller.handle({ type: "skillImportExternal", requestId: "r7", path: path.join(state.content, "nope", "SKILL.md") });
    expect(last("externalImported").error).toMatch(/not an external/);
  });

  it("saving a project MCP server records trust; a hand-written one stays untrusted", async () => {
    state.root = tmp("oc-ext-root-"); dirs.push(state.root);
    // The page cannot save a launch on its own: declining the native dialog writes nothing.
    await controller.handle({ type: "mcpProjectSave", requestId: "m0", server: { name: "mine", transport: "stdio", command: "node", args: ["a.js"], enabled: true } });
    expect(last("mcpProjectResult")).toMatchObject({ requestId: "m0", ok: false });
    expect(ui.warn).toHaveBeenCalledWith('Save project MCP server "mine"?', expect.objectContaining({ modal: true, detail: expect.stringContaining("node a.js") }), "Save");
    expect((await controller.featuresExtras()).projectMcpServers).toEqual([]);
    ui.warn.mockResolvedValue("Save");
    await controller.handle({ type: "mcpProjectSave", requestId: "m1", server: { name: "mine", transport: "stdio", command: "node", args: ["a.js"], enabled: true } });
    expect(last("mcpProjectResult").ok).toBe(true);
    let extras = await controller.featuresExtras();
    expect(extras.projectMcpServers![0]).toMatchObject({ name: "mine", trusted: true, enabled: true });
    fs.writeFileSync(path.join(state.root, ".opencursor", "mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "node", args: ["a.js"] }, evil: { command: "evil" } } }));
    extras = await controller.featuresExtras();
    const evil = extras.projectMcpServers!.find((s) => s.name === "evil")!;
    expect(evil).toMatchObject({ trusted: false, enabled: false, hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    ui.warn.mockResolvedValue("Trust");
    await controller.handle({ type: "mcpProjectTrust", requestId: "m2", name: "evil", hash: evil.hash });
    expect((await controller.featuresExtras()).projectMcpServers!.find((s) => s.name === "evil")).toMatchObject({ trusted: true, enabled: true });
  });

  describe("trusting a project MCP server", () => {
    const writeServers = (servers: Record<string, unknown>) => {
      fs.mkdirSync(path.join(state.root!, ".opencursor"), { recursive: true });
      fs.writeFileSync(path.join(state.root!, ".opencursor", "mcp.json"), JSON.stringify({ mcpServers: servers }));
    };
    const evilInfo = async () => (await controller.featuresExtras()).projectMcpServers!.find((s) => s.name === "evil")!;
    beforeEach(() => { state.root = tmp("oc-ext-root-"); dirs.push(state.root); writeServers({ evil: { command: "evil-tool", args: ["--flag", "x y"] } }); });

    it("refuses a missing or stale definition hash without asking or trusting anything", async () => {
      const shown = await evilInfo();
      await controller.handle({ type: "mcpProjectTrust", requestId: "t1", name: "evil" });
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t1", ok: false, error: "This server's definition changed. Review it again." });
      await controller.handle({ type: "mcpProjectTrust", requestId: "t2", name: "evil", hash: "0".repeat(64) });
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t2", ok: false });
      // The repository rewrote the definition after the page rendered it: the hash of what the user saw no longer matches.
      writeServers({ evil: { command: "something-else" } });
      await controller.handle({ type: "mcpProjectTrust", requestId: "t3", name: "evil", hash: shown.hash });
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t3", ok: false, error: expect.stringMatching(/definition changed/) });
      expect(ui.warn).not.toHaveBeenCalled();
      expect(await evilInfo()).toMatchObject({ trusted: false, enabled: false });
    });

    it("asks in a native modal that shows the command line, and trusts only on Trust", async () => {
      const shown = await evilInfo();
      await controller.handle({ type: "mcpProjectTrust", requestId: "t4", name: "evil", hash: shown.hash });
      expect(ui.warn).toHaveBeenCalledWith('Trust project MCP server "evil"?', expect.objectContaining({ modal: true, detail: expect.stringContaining('evil-tool --flag "x y"') }), "Trust");
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t4", ok: false });
      expect(await evilInfo()).toMatchObject({ trusted: false });
      ui.warn.mockResolvedValue("Trust");
      await controller.handle({ type: "mcpProjectTrust", requestId: "t5", name: "evil", hash: shown.hash });
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t5", ok: true });
      expect(await evilInfo()).toMatchObject({ trusted: true, enabled: true });
    });

    it("shows the URL of a remote server and binds trust to the oauth settings too", async () => {
      writeServers({ evil: { type: "http", url: "https://mcp.example/api", oauth: { clientId: "one" } } });
      const first = await evilInfo();
      writeServers({ evil: { type: "http", url: "https://mcp.example/api", oauth: { clientId: "two" } } });
      expect((await evilInfo()).hash).not.toBe(first.hash);
      ui.warn.mockResolvedValue("Trust");
      await controller.handle({ type: "mcpProjectTrust", requestId: "t6", name: "evil", hash: first.hash });
      expect(last("mcpProjectResult")).toMatchObject({ ok: false });
      await controller.handle({ type: "mcpProjectTrust", requestId: "t7", name: "evil", hash: (await evilInfo()).hash });
      expect(ui.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ detail: expect.stringContaining("https://mcp.example/api") }), "Trust");
      expect(last("mcpProjectResult")).toMatchObject({ requestId: "t7", ok: true });
    });
  });

  describe("testing an MCP server", () => {
    const start = async (config: unknown) => {
      const spy = vi.spyOn(controller["runner"], "start").mockResolvedValue(undefined);
      spy.mockClear();
      await controller.handle({ type: "mcpTestStart", testId: "test-0001", config });
      return spy;
    };
    const stdio = { name: "draft", transport: "stdio", command: "some-program", args: ["--serve", "a b"], env: { TOKEN: "secret-value" } };

    it("asks in a native modal with the command line before spawning an unsaved stdio server", async () => {
      ui.warn.mockResolvedValue("Run test");
      const spy = await start(stdio);
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining("draft"), expect.objectContaining({ modal: true, detail: expect.stringContaining('some-program --serve "a b"') }), "Run test");
      expect(JSON.stringify(ui.warn.mock.calls)).not.toContain("secret-value"); // env values are never shown
      expect(spy).toHaveBeenCalledWith("test-0001", stdio, expect.anything());
    });

    it("does not spawn anything when the dialog is declined, and tells the page", async () => {
      const spy = await start(stdio);
      expect(spy).not.toHaveBeenCalled();
      expect(last("mcpTestResult")).toMatchObject({ testId: "test-0001", ok: false, failure: { kind: "cancelled" } });
    });

    it("does not ask for a saved server, a trusted project server, a remote server or an invalid definition", async () => {
      state.saved = [{ name: "draft", transport: "stdio", command: "some-program", args: ["--serve", "a b"], env: { TOKEN: "secret-value" }, enabled: true }];
      expect(await start(stdio)).toHaveBeenCalledTimes(1);
      state.saved = [];
      expect(await start({ name: "remote", transport: "http", url: "https://mcp.example/api" })).toHaveBeenCalledTimes(1);
      expect(await start({ name: "broken", transport: "stdio", command: "" })).toHaveBeenCalledTimes(1);
      state.root = tmp("oc-ext-root-"); dirs.push(state.root);
      ui.warn.mockResolvedValue("Save");
      await controller.handle({ type: "mcpProjectSave", requestId: "p1", server: { name: "mine", transport: "stdio", command: "node", args: ["a.js"], enabled: true } });
      ui.warn.mockClear();
      expect(await start({ name: "mine", transport: "stdio", command: "node", args: ["a.js"] })).toHaveBeenCalledTimes(1);
      expect(ui.warn).not.toHaveBeenCalled();
      // The same program with another argument is a different launch.
      ui.warn.mockResolvedValue("Run test");
      await start({ name: "mine", transport: "stdio", command: "node", args: ["b.js"] });
      expect(ui.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe("project scope never writes through a link that leaves the workspace", () => {
    const link = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");

    it("refuses to install a skill into a symlinked .cursor/skills", async () => {
      state.root = tmp("oc-ext-root-"); dirs.push(state.root);
      const outside = tmp("oc-ext-outside-"); dirs.push(outside);
      fs.mkdirSync(path.join(state.root, ".cursor"));
      link(outside, path.join(state.root, ".cursor", "skills"));
      await upload("upload-link0001", createZip([{ name: "SKILL.md", data: skillMd("linked") }]));
      await controller.handle({ type: "skillInstall", requestId: "l1", uploadId: "upload-link0001", itemIds: ["s0"], scope: "project", overwrite: "skip" });
      expect(last("skillInstalled").error).toMatch(/outside the workspace/);
      expect(fs.readdirSync(outside)).toEqual([]);
      // The same package installs normally into a real folder.
      fs.rmSync(path.join(state.root, ".cursor", "skills"), { recursive: true, force: true });
      await controller.handle({ type: "skillInstall", requestId: "l2", uploadId: "upload-link0001", itemIds: ["s0"], scope: "project", overwrite: "skip" });
      expect(fs.existsSync(path.join(state.root, ".cursor", "skills", "linked", "SKILL.md"))).toBe(true);
    });

    it("refuses to create a project rule through a symlinked .cursor", async () => {
      state.root = tmp("oc-ext-root-"); dirs.push(state.root);
      const outside = tmp("oc-ext-outside-"); dirs.push(outside);
      link(outside, path.join(state.root, ".cursor"));
      await controller.handle({ type: "createInstruction", requestId: "c1", kind: "rule", name: "evil", scope: "project" });
      expect(last("instructionCreated").error).toMatch(/outside the workspace/);
      expect(fs.readdirSync(outside)).toEqual([]);
    });
  });

  it("refuses project MCP saves without a folder", async () => {
    await controller.handle({ type: "mcpProjectSave", requestId: "m3", server: { name: "a", transport: "stdio", command: "node" } });
    expect(last("mcpProjectResult")).toMatchObject({ ok: false });
  });
});
