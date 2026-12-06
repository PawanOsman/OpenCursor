/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Settings-page handlers for the extensibility features: creating rules and skills at user or project scope,
 * importing/exporting skill packages, importing external rules and skills into the data dir, project-scoped MCP
 * servers and the MCP "Test connection" runner. SettingsPanel delegates every one of these message types here so its
 * switch only gains one-line cases.
 */

import * as vscode from "@opencursor/host";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { userContentDir } from "../dataHome";
import { getWorkspaceRoot, hasWorkspaceFolder } from "../context/workspaceUtils";
import { listRules, listSkills } from "../context/workspaceContext";
import { createInstruction, importExternalRule, importExternalSkill } from "../integrations/instructionStore";
import { exportSkillZip, inspectSkillSource, installSkills, normalizeSkillName, type ConflictMode, type SkillImportPlan } from "../integrations/skillArchive";
import { UPLOAD_ID, UploadStaging } from "../integrations/uploadStaging";
import { McpTestRunner, TEST_ID } from "../integrations/mcpTest";
import { validateMcpServerConfig } from "../integrations/mcpValidate";
import { definitionHash, deleteProjectServer, readProjectServers, trustProjectServer, writeProjectServer } from "../integrations/mcpProjectConfig";
import { mcpManager, type McpServerConfig } from "../integrations/mcpClient";
import { describeCommandLine, describeEnvironment } from "../integrations/pluginManager";
import type { FeaturesExtras, InstructionScope, SkillPreview } from "../integrations/extensibilityContracts";

type Message = { type?: unknown; [key: string]: unknown };

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const requestIdOf = (message: Message): string => (typeof message.requestId === "string" && REQUEST_ID.test(message.requestId) ? message.requestId : "");
const asScope = (value: unknown): InstructionScope => (value === "project" ? "project" : "user");
const asOverwrite = (value: unknown): ConflictMode => (value === "replace" || value === "rename" ? value : "skip");
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function samePath(a: string | undefined, b: unknown): boolean {
  if (!a || typeof b !== "string" || !b) return false;
  const left = path.resolve(a), right = path.resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** The open folder, or undefined (no folder, or the workspace layer is unavailable). */
function currentRoot(): string | undefined {
  try { return hasWorkspaceFolder() ? getWorkspaceRoot() : undefined; } catch { return undefined; }
}

/**
 * Native confirmation for a program the Settings page wants OpenCursor to start. Shows the whole command line, the working
 * directory and every environment variable name (values only when they do not look like secrets). Resolves to `button` when approved.
 */
/** A modal whose answer must come from a window the Settings page cannot script (the desktop host honours `secure`). */
export function secureModal(detail: string): vscode.MessageOptions {
  return { modal: true, detail, secure: true } as vscode.MessageOptions;
}

export async function confirmProgramLaunch(title: string, intro: string, program: { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string }, button: string): Promise<string | undefined> {
  const env = describeEnvironment(program.env);
  const detail = [
    intro, "",
    describeCommandLine(program.command, program.args),
    ...(program.cwd ? ["", `Working directory: ${program.cwd}`] : []),
    ...(env ? ["", `Environment variables: ${env}`] : []),
    "", "Only continue if you wrote or trust this definition.",
  ].join("\n");
  return vscode.window.showWarningMessage(title, secureModal(detail), button);
}

export const EXTENSIBILITY_MESSAGES =new Set([
  "createInstruction",
  "skillUploadChunk", "skillCancelUpload", "skillPickFolder", "skillPreview", "skillInstall", "skillExport", "skillImportExternal", "ruleImportExternal",
  "mcpTestStart", "mcpTestCall", "mcpTestCancel", "mcpProjectSave", "mcpProjectDelete", "mcpProjectTrust",
]);

export class ExtensibilityController {
  private readonly staging: UploadStaging;
  private readonly runner: McpTestRunner;
  private projectQueue: Promise<void> = Promise.resolve();
  private readonly plans = new Map<string, { plan: SkillImportPlan; preview: SkillPreview }>();

  constructor(private readonly post: (message: unknown) => void, private readonly refresh: () => Promise<void>) {
    this.staging = new UploadStaging(path.join(userContentDir(), ".staging"));
    void this.staging.sweep();
    this.runner = new McpTestRunner((event) => this.post(event), {
      workspaceRoot: () => (currentRoot()),
      contentDir: () => userContentDir(),
    });
  }

  /** Extra fields for the `features` reply. */
  async featuresExtras(): Promise<FeaturesExtras> {
    const root = currentRoot();
    let projectMcpServers: FeaturesExtras["projectMcpServers"] = [];
    if (root) {
      try {
        projectMcpServers = (await readProjectServers(root, userContentDir())).map((server) => ({
          name: server.name, transport: server.transport, command: server.command, args: server.args, env: server.env, cwd: server.cwd, url: server.url,
          headers: server.headers, oauth: server.oauth, timeoutMs: server.timeoutMs, description: server.description, enabled: server.enabled,
          foreign: server.foreign, trusted: server.trusted, sourceFile: server.sourceFile, hash: server.hash,
        }));
      } catch { /* an unreadable project file shows no servers */ }
    }
    return { workspaceRoot: root, userContentDir: userContentDir(), projectMcpServers };
  }

  /** Returns true when the message was handled here. */
  async handle(message: Message): Promise<boolean> {
    if (typeof message.type !== "string" || !EXTENSIBILITY_MESSAGES.has(message.type)) return false;
    try {
      switch (message.type) {
        case "createInstruction": await this.createInstruction(message); break;
        case "skillUploadChunk": await this.uploadChunk(message); break;
        case "skillCancelUpload": await this.cancelUpload(message.uploadId); break;
        case "skillPickFolder": await this.pick(message, true); break;
        case "skillPreview": await this.preview(message); break;
        case "skillInstall": await this.install(message); break;
        case "skillExport": await this.exportSkill(message); break;
        case "skillImportExternal": await this.importExternal(message, "skill"); break;
        case "ruleImportExternal": await this.importExternal(message, "rule"); break;
        case "mcpTestStart": await this.testStart(message); break;
        case "mcpTestCall": await this.runner.call(message.testId, message.callId, message.tool, message.args); break;
        case "mcpTestCancel": this.runner.cancel(message.testId); break;
        case "mcpProjectSave": case "mcpProjectDelete": case "mcpProjectTrust": {
          // One writer at a time: several saves can arrive together (importing multiple servers).
          const run = this.projectQueue.then(() => this.project(message));
          this.projectQueue = run.catch(() => undefined);
          await run;
          break;
        }
      }
    } catch (error) {
      // Individual handlers reply with their own errors; this is the last resort so a bug never takes the page down.
      const requestId = requestIdOf(message);
      if (requestId) this.post({ type: `${String(message.type)}Error`, requestId, error: errorText(error) });
    }
    return true;
  }

  dispose(): void {
    this.runner.disposeAll();
    void this.staging.disposeAll();
    this.plans.clear();
  }

  // --- create ------------------------------------------------------------------------------------------------------

  private async createInstruction(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const reply = (extra: { path?: string; error?: string }) => this.post({ type: "instructionCreated", requestId, ...extra });
    const kind = message.kind === "rule" ? "rule" : message.kind === "skill" ? "skill" : undefined;
    if (!kind || typeof message.name !== "string") return reply({ error: "Invalid request." });
    const scope = asScope(message.scope);
    const root = currentRoot();
    if (scope === "project" && !root) return reply({ error: "Open a folder to create project-level items." });
    try {
      const created = await createInstruction({
        kind, name: message.name.slice(0, 200), scope, root, contentDir: userContentDir(),
        description: typeof message.description === "string" ? message.description.slice(0, 1000) : undefined,
        alwaysApply: message.alwaysApply === true,
        globs: typeof message.globs === "string" ? message.globs.slice(0, 500) : undefined,
      });
      reply({ path: created.path });
      await this.refresh();
      await this.open(created.path);
    } catch (error) { reply({ error: errorText(error) }); }
  }

  private async open(file: string): Promise<void> {
    try { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: false }); } catch { /* the page lists the new item anyway */ }
  }

  // --- skill packages ----------------------------------------------------------------------------------------------

  private async uploadChunk(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const uploadId = typeof message.uploadId === "string" ? message.uploadId : "";
    const index = Number(message.index);
    try {
      await this.staging.addChunk({ uploadId, index: message.index, total: message.total, name: message.name, dataBase64: message.dataBase64 });
      this.post({ type: "skillChunkAck", requestId, uploadId, index });
    } catch (error) {
      this.plans.delete(uploadId);
      this.post({ type: "skillChunkAck", requestId, uploadId, index, error: errorText(error) });
    }
  }

  private async cancelUpload(uploadId: unknown): Promise<void> {
    if (typeof uploadId !== "string") return;
    this.plans.delete(uploadId);
    await this.staging.cancel(uploadId);
  }

  private async pick(message: Message, folder: boolean): Promise<void> {
    const requestId = requestIdOf(message);
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: !folder, canSelectFolders: folder, canSelectMany: false,
      title: folder ? "Choose a skill folder (contains SKILL.md)" : "Choose a skill package (.zip) or SKILL.md",
      filters: folder ? undefined : { "Skill package": ["zip", "md"], "All files": ["*"] },
    } as never);
    const file = picked?.[0]?.fsPath;
    if (!file) { this.post({ type: "skillPreview", requestId }); return; }
    const uploadId = `pick-${randomBytes(8).toString("hex")}`;
    this.staging.registerExternal(uploadId, file);
    await this.runPreview(requestId, uploadId, file);
  }

  private async preview(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const uploadId = typeof message.uploadId === "string" && UPLOAD_ID.test(message.uploadId) ? message.uploadId : "";
    const file = this.staging.fileFor(uploadId);
    if (!file) { this.post({ type: "skillPreview", requestId, error: "The upload is no longer available. Try again." }); return; }
    await this.runPreview(requestId, uploadId, file);
  }

  private async runPreview(requestId: string, uploadId: string, file: string): Promise<void> {
    const root = currentRoot();
    const exists = (target: string) => fs.lstat(target).then(() => true, () => false);
    const { preview, plan } = await inspectSkillSource(file, {
      uploadId, displayName: this.staging.nameFor(uploadId),
      existing: async (folder) => {
        const user = path.join(userContentDir(), "skills", folder);
        if (await exists(user)) return { existingPath: user, scope: "user" as const };
        const project = root ? path.join(root, ".cursor", "skills", folder) : undefined;
        if (project && await exists(project)) return { existingPath: project, scope: "project" as const };
        return undefined;
      },
    });
    if (plan) this.plans.set(uploadId, { plan, preview });
    else await this.staging.cancel(uploadId);
    this.post({ type: "skillPreview", requestId, preview });
  }

  private async install(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const fail = (error: string) => this.post({ type: "skillInstalled", requestId, installed: [], skipped: [], error });
    const uploadId = typeof message.uploadId === "string" ? message.uploadId : "";
    const entry = this.plans.get(uploadId);
    if (!entry) return fail("The package is no longer available. Choose it again.");
    const scope = asScope(message.scope);
    const root = currentRoot();
    if (scope === "project" && !root) return fail("Open a folder to install a project-level skill.");
    const itemIds = Array.isArray(message.itemIds) ? message.itemIds.filter((id): id is string => typeof id === "string").slice(0, 100) : [];
    if (!itemIds.length) return fail("Select at least one skill.");
    const destBase = scope === "project" ? path.join(root!, ".cursor", "skills") : path.join(userContentDir(), "skills");
    const result = await installSkills(entry.plan, entry.preview, itemIds, {
      destBase, overwrite: asOverwrite(message.overwrite), confineTo: scope === "project" ? root : undefined,
      trash: async (dir) => { await vscode.workspace.fs.delete(vscode.Uri.file(dir), { recursive: true, useTrash: true }); },
    });
    this.post({ type: "skillInstalled", requestId, installed: result.installed.map(({ name, path: file }) => ({ name, path: file })), skipped: result.skipped, ...(result.errors.length && !result.installed.length ? { error: result.errors.join(" ") } : {}) });
    if (result.installed.length || !result.errors.length) {
      this.plans.delete(uploadId);
      await this.staging.cancel(uploadId);
    }
    await this.refresh();
  }

  private async exportSkill(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const skill = (await listSkills()).find((item) => !item.pluginId && samePath(item.path, message.path));
    if (!skill || path.basename(skill.path) !== "SKILL.md") { this.post({ type: "skillExported", requestId, error: "That skill is no longer listed." }); return; }
    const folder = path.dirname(skill.path);
    const name = normalizeSkillName(path.basename(folder)) || "skill";
    const target = await vscode.window.showSaveDialog({ title: "Export skill as .zip", defaultUri: vscode.Uri.file(path.join(userContentDir(), `${name}.zip`)), filters: { "Skill package": ["zip"] } } as never);
    if (!target) { this.post({ type: "skillExported", requestId }); return; }
    try {
      const file = /\.zip$/i.test(target.fsPath) ? target.fsPath : `${target.fsPath}.zip`;
      await exportSkillZip(folder, file);
      this.post({ type: "skillExported", requestId, savedTo: file });
    } catch (error) { this.post({ type: "skillExported", requestId, error: errorText(error) }); }
  }

  private async importExternal(message: Message, kind: "skill" | "rule"): Promise<void> {
    const requestId = requestIdOf(message);
    const reply = (extra: { path?: string; error?: string; skipped?: boolean }) => this.post({ type: "externalImported", requestId, kind, ...extra });
    const overwrite = asOverwrite(message.overwrite);
    if (kind === "skill") {
      const skill = (await listSkills()).find((item) => item.origin === "external" && samePath(item.path, message.path));
      if (!skill) return reply({ error: "That skill is not an external skill." });
      const result = await importExternalSkill(skill.path, userContentDir(), overwrite, async (dir) => { await vscode.workspace.fs.delete(vscode.Uri.file(dir), { recursive: true, useTrash: true }); });
      reply(result.installed[0] ? { path: result.installed[0].path } : result.skipped.length ? { skipped: true } : { error: result.errors.join(" ") || "Nothing was imported." });
    } else {
      const rule = (await listRules()).find((item) => item.origin === "external" && samePath(item.path, message.path));
      if (!rule?.path) return reply({ error: "That rule is not an external rule." });
      const result = await importExternalRule(rule.path, userContentDir(), overwrite);
      reply(result.installed ? { path: result.installed } : result.skipped ? { skipped: true } : { error: result.error ?? "Nothing was imported." });
    }
    await this.refresh();
  }

  // --- MCP test ----------------------------------------------------------------------------------------------------

  /** A stdio test starts a local program named by the page: confirm in a native dialog unless that exact server is already saved. */
  private async testStart(message: Message): Promise<void> {
    const options = { timeoutMs: typeof message.timeoutMs === "number" ? message.timeoutMs : undefined, scope: message.scope === "project" ? "project" as const : "user" as const };
    const checked = validateMcpServerConfig(message.config, { requireName: false });
    // An invalid definition spawns nothing: the runner reports what is wrong with it.
    if (checked.ok && checked.config.transport === "stdio" && !(await this.isSavedLaunch(checked.config))) {
      const config = checked.config;
      const choice = await confirmProgramLaunch(`Run an unsaved MCP server${config.name ? ` "${config.name}"` : ""} to test it?`, "This starts a program on your computer:", config, "Run test");
      if (choice !== "Run test") {
        if (typeof message.testId === "string" && TEST_ID.test(message.testId)) {
          this.post({ type: "mcpTestResult", testId: message.testId, ok: false, failure: { kind: "cancelled", title: "Cancelled", hint: "The test was not started." }, logTail: "" });
        }
        return;
      }
    }
    await this.runner.start(message.testId, message.config, options);
  }

  /**
   * The Settings page can write MCP servers that start programs. A stdio launch that is not exactly one already saved (user settings,
   * a plugin or a trusted project server) needs the user's yes in a native dialog the page cannot click. True when it may go ahead.
   */
  async confirmNewStdioLaunch(config: McpServerConfig, title: string, button: string): Promise<boolean> {
    if (config.transport !== "stdio" || await this.isSavedLaunch(config)) return true;
    return (await confirmProgramLaunch(title, "This saves a program that OpenCursor will start on your computer:", config, button)) === button;
  }

  /** True when a saved server (user settings, a plugin, or a trusted project server) launches exactly this program with this environment. */
  async isSavedLaunch(config: { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string }): Promise<boolean> {
    const launch = (server: { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string }) =>
      JSON.stringify([server.command ?? "", server.args ?? [], Object.entries(server.env ?? {}).sort(), (server.cwd ?? "").trim()]);
    const saved: McpServerConfig[] = [...mcpManager.savedConfigs()];
    const root = currentRoot();
    if (root) {
      try { saved.push(...(await readProjectServers(root, userContentDir())).filter((server) => server.trusted)); } catch { /* an unreadable project file saves nothing */ }
    }
    const wanted = launch(config);
    return saved.some((server) => server.transport === "stdio" && launch(server) === wanted);
  }

  // --- project MCP servers -----------------------------------------------------------------------------------------

  private async project(message: Message): Promise<void> {
    const requestId = requestIdOf(message);
    const reply = (ok: boolean, error?: string) => this.post({ type: "mcpProjectResult", requestId, ok, ...(error ? { error } : {}) });
    const root = currentRoot();
    if (!root) return reply(false, "Open a folder to use project-level MCP servers.");
    try {
      if (message.type === "mcpProjectSave") {
        const checked = validateMcpServerConfig(message.server);
        if (!checked.ok) return reply(false, checked.errors.map((issue) => issue.message).join(" "));
        const originalName = typeof message.originalName === "string" ? message.originalName : undefined;
        const taken = (await readProjectServers(root, userContentDir())).some((server) => server.name.toLowerCase() === checked.config.name.toLowerCase() && server.name.toLowerCase() !== (originalName ?? "").toLowerCase());
        if (taken) return reply(false, `A project server named "${checked.config.name}" already exists.`);
        // Saving writes the trust record too, so a new or changed launch is confirmed here, outside the page.
        if (!await this.confirmNewStdioLaunch(checked.config, `Save project MCP server "${checked.config.name}"?`, "Save")) return reply(false, "The server was not saved: the launch was not confirmed.");
        await writeProjectServer(root, { ...checked.config, scope: "project" }, originalName, userContentDir());
      } else if (message.type === "mcpProjectDelete") {
        if (typeof message.name !== "string" || !await deleteProjectServer(root, message.name)) return reply(false, "That server is not in .opencursor/mcp.json.");
      } else {
        const target = (await readProjectServers(root, userContentDir())).find((server) => server.name === message.name);
        if (!target) return reply(false, "That project server was not found.");
        // Trust is granted for the definition the page showed, not for whatever the file says now.
        if (typeof message.hash !== "string" || definitionHash(root, target) !== message.hash) return reply(false, "This server's definition changed. Review it again.");
        const choice = target.transport === "stdio"
          ? await confirmProgramLaunch(`Trust project MCP server "${target.name}"?`, `Runs a program on your computer from ${target.sourceFile}:`, target, "Trust")
          : await vscode.window.showWarningMessage(`Trust project MCP server "${target.name}"?`, secureModal([`Connects to a server declared in ${target.sourceFile}:`, "", `${target.transport}: ${target.url ?? ""}`.slice(0, 4000) + ((target.url ?? "").length > 4000 ? "… (cut, the full address is in the file)" : ""), ...(target.headers && Object.keys(target.headers).length ? ["", `Header names: ${Object.keys(target.headers).join(", ")}`] : [])].join("\n")), "Trust");
        if (choice !== "Trust") return reply(false, "Trust was not granted.");
        await trustProjectServer(root, userContentDir(), target);
      }
      await mcpManager.refreshProjectServers();
      reply(true);
      await this.refresh();
    } catch (error) { reply(false, errorText(error)); }
  }
}
