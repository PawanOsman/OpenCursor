/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import { SettingsManager, Settings } from "../stores/settingsManager";
import { listModels } from "../agent/provider";
import { renderWebviewHtml, webviewResourceRoots } from "./webviewHtml";
import { FeatureStore, MODEL_CATALOG, getProviderApiKeys } from "../stores/featureStore";
import { ProviderKeyStore, type ProviderKeyAction } from "../stores/providerKeys";
import { PROVIDER_PRESETS } from "../shared/providerCatalog";
import { listRules, listSkills } from "../context/workspaceContext";
import { ExtensibilityController, EXTENSIBILITY_MESSAGES } from "./settingsExtensibility";

/** Marks a modal whose answer must come from a window the Settings page cannot script (the desktop host honours it). */
const SECURE_MODAL: object = { secure: true };
import { mcpManager, type McpServerConfig } from "../integrations/mcpClient";
import { describeCommandLine } from "../integrations/pluginManager";
import type { HookDef } from "../stores/featureStore";
import { BUILTIN_PERSONAS } from "../agent/personas";
import { getStatus, onIndexStatus, buildIndex, deleteIndex, warmIndex, EMBED_MODELS, setEmbedAccelerator, setIndexingPaused } from "../agent/semanticIndex";
import { listEmbedAccelerators } from "../agent/embedAccelerators";
import { indexDocSource, cancelDocIndex, deleteDocIndex, onDocsStatus, getDocsStatus, getDocLogs, type DocSource } from "../agent/docsIndex";
import { createDocsPageSelector } from "../agent/docsPlanner";
import { createDocPolicy } from "../agent/docsDiscovery";
import { docIndexSettingsChanged, normalizeDocSourceSettings } from "../shared/docSourceSettings";
import { findWorkspaceRoot } from "../context/workspaceUtils";
import * as path from "node:path";
import * as fs from "node:fs";
import * as llama from "../agent/llamacpp";
import type { LlamacppModel } from "../agent/llamacpp";
import * as ollama from "../agent/ollama";
import { readLocalHardware, estimateModelFit } from "../agent/localRuntime";
import * as oauth from "../agent/oauth";
import { getUsage, resetUsage, flushUsage, onUsageChanged } from "../stores/usageStore";
import { listExternalHooks, saveExternalHook, deleteExternalHook } from "../integrations/externalHooks";
import { getAllModels, onAllModels, refreshAllModels, applyEmbedModel, scopeModelId, updateSourceModels, type AllModels } from "../stores/modelRegistry";
import { getComputerHost, onComputerHostChange } from "../agent/computer/registry";
import { getBrowserHost } from "../agent/browser/registry";
import { getRemoteAccessHost, type RemoteAccessOp } from "../shared/remoteAccessHost";
import { getPortableKeysHost, type PortableKeysOp } from "../shared/portableKeysHost";
import { handleSshMessage, isSshRequest } from "../remote/settingsMessages";
import { COMPUTER_LIMITS, type ComputerSettingsReply, type ComputerSettingsRequest } from "../agent/computer/types";

/** External links from webviews may only open ordinary web pages. */
export function isWebUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; }
}
function samePath(a: string | undefined, b: unknown): boolean {
  if (!a || typeof b !== "string" || !b) return false;
  const left = path.resolve(a), right = path.resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
/** A skill folder must sit beneath a `skills` (or `skills-cursor`) directory, never be one. */
function isInsideSkillsDirectory(folder: string): boolean {
  const parts = path.resolve(folder).split(/[\\/]+/);
  const index = parts.findIndex(part => part === "skills" || part === "skills-cursor");
  return index >= 0 && index < parts.length - 1;
}

/** The Settings values the chat can change while the page is open (Computer use, and the defaults for new chats). */
const liveSnapshot = (features: { computerUse?: unknown; activePersonaId?: unknown; approvalPolicy?: unknown; activeTeamIds?: unknown; newChat?: unknown } | undefined): string =>
  JSON.stringify([features?.computerUse ?? null, features?.activePersonaId ?? null, features?.approvalPolicy ?? null, features?.activeTeamIds ?? null, features?.newChat ?? null]);

export class SettingsPanel {
  public static currentPanel: SettingsPanel | undefined;
  public static readonly viewType = "ocursor.settingsPanel";
  private readonly _panel: vscode.WebviewPanel;
  private _disposables: vscode.Disposable[] = [];
  private _resettingUsage = false;
  private readonly _resettingQuota = new Set<string>();
  private readonly _quotaReads = new Map<string, Promise<oauth.OAuthUsage>>();
  private readonly _lifetime = new AbortController();
  /** computerUse as last sent to the page (see the featureStore listener). */
  private _computerSnapshot = "";
  /** The model last sent to the page: "Defaults for new chats" shows it, and the composer can change it while Settings is open. */
  private _modelSnapshot = "";
  private readonly _modelDownloads = new Map<string, AbortController>();
  private readonly _providerKeys: ProviderKeyStore;
  private _docJob?: Promise<void>;
  private readonly _extensibility: ExtensibilityController;
  private _docChanges: Promise<void> = Promise.resolve();

  public static createOrShow(context: vscode.ExtensionContext, settingsManager: SettingsManager, featureStore: FeatureStore, section?: string) {
    const column = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined;

    if (SettingsPanel.currentPanel) {
      SettingsPanel.currentPanel._panel.reveal(column);
      if (section) {
        SettingsPanel.currentPanel._panel.webview.postMessage({ type: "navigate", section });
      }
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      SettingsPanel.viewType,
      "OpenCursor Settings",
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        localResourceRoots: webviewResourceRoots(context.extensionUri),
        retainContextWhenHidden: true,
      }
    );

    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, "media", "icon.png");
    SettingsPanel.currentPanel = new SettingsPanel(panel, context, settingsManager, featureStore);
    SettingsPanel.currentPanel._pendingSection = section;
  }

  private _pendingSection?: string;

  /** Resolve a webview-supplied path only if it is a currently listed rule or skill file. */
  private async _listedInstructionFile(candidate: unknown): Promise<string | undefined> {
    const [rules, skills] = await Promise.all([listRules(), listSkills()]);
    return [...rules.map(rule => rule.path), ...skills.map(skill => skill.path)].find((file): file is string => samePath(file, candidate));
  }

  /**
   * The page saves whole lists of MCP servers and hooks, and either can start a program. A stdio launch or hook command that is
   * new or changed asks in a native dialog (the page cannot click it); declining keeps the stored entry (or drops a new one).
   */
  private async _vetLaunches<T extends { mcpServers?: unknown; hooks?: unknown }>(features: T): Promise<T> {
    if (!features || typeof features !== "object") return features;
    const out: T = { ...features };
    const current = this.featureStore.get();
    if (Array.isArray(features.mcpServers)) {
      const launch = (server: { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string }) =>
        JSON.stringify([server.command ?? "", server.args ?? [], Object.entries(server.env ?? {}).sort(), (server.cwd ?? "").trim()]);
      const vetted: unknown[] = [];
      for (const entry of features.mcpServers as McpServerConfig[]) {
        const stored = current.mcpServers.find((server) => server.name === entry?.name);
        if (!entry || typeof entry !== "object" || entry.transport !== "stdio" || (stored?.transport === "stdio" && launch(stored) === launch(entry))) { vetted.push(entry); continue; }
        if (await this._extensibility.confirmNewStdioLaunch(entry, `Save MCP server "${String(entry.name)}"?`, "Save")) vetted.push(entry);
        else if (stored) vetted.push(stored);
      }
      (out as { mcpServers?: unknown }).mcpServers = vetted;
    }
    if (Array.isArray(features.hooks)) {
      const vetted: unknown[] = [];
      for (const entry of features.hooks as HookDef[]) {
        const stored = current.hooks.find((hook) => hook.id === entry?.id);
        if (!entry || typeof entry !== "object" || (stored && stored.command === entry.command) || current.hooks.some((hook) => hook.command === entry.command)) { vetted.push(entry); continue; }
        const choice = await vscode.window.showWarningMessage(`Save hook "${String(entry.event)}"?`, { modal: true, ...SECURE_MODAL, detail: `This command will run on your computer whenever the hook fires:\n\n${describeCommandLine(String(entry.command), [])}\n\nOnly continue if you wrote or trust it.` }, "Save");
        if (choice === "Save") vetted.push(entry);
        else if (stored) vetted.push(stored);
      }
      (out as { hooks?: unknown }).hooks = vetted;
    }
    return out;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private readonly settingsManager: SettingsManager,
    private readonly featureStore: FeatureStore
  ) {
    this._panel = panel;
    this._providerKeys = new ProviderKeyStore(featureStore, settingsManager);
    this._extensibility = new ExtensibilityController((reply) => { void this._panel.webview.postMessage(reply); }, () => this._sendFeatures());
    this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    // Push registry updates (models are prefetched at activation, so the
    // panel shows the full list immediately — no per-page fetch/wait).
    this._disposables.push({
      dispose: onAllModels((d) => this._postAllModels(d)),
    });

    // Stream codebase index progress to the webview.
    this._disposables.push({
      dispose: onIndexStatus((s) => this._panel.webview.postMessage({ type: "indexStatus", status: s })),
    });

    // Stream external-docs indexing progress to the webview.
    this._disposables.push({
      dispose: onDocsStatus((s) => this._panel.webview.postMessage({ type: "docsStatus", status: s })),
    });

    // The desktop app registers/removes its computer host after startup: keep the Computer use page current.
    this._disposables.push(onComputerHostChange(() => { void this._pushComputerStatus(); this._watchComputerDisplays(); }));
    this._watchComputerDisplays();

    // The chat can change computer use settings while this page is open (for example "Always allow <app>" on an approval card).
    // The page writes the whole computerUse object, so a stale copy would silently revert that change: push fresh features instead.
    this._computerSnapshot = liveSnapshot(featureStore.get());
    this._modelSnapshot = this.settingsManager.getSettings?.()?.model ?? "";
    if (typeof featureStore.onDidChange === "function") {
      this._disposables.push(featureStore.onDidChange(() => {
        if (this._lifetime.signal.aborted) return;
        // The composer of a new chat writes these Settings values ("Defaults for new chats"): an open page shows them live.
        const model = this.settingsManager.getSettings?.()?.model ?? "";
        if (model !== this._modelSnapshot) { this._modelSnapshot = model; void this._sendSettingsToWebview().catch(() => undefined); }
        if (liveSnapshot(featureStore.get()) === this._computerSnapshot) return;
        void this._sendFeatures().catch(() => undefined);
      }));
    }

    // Stream llama.cpp server status (load/unload) to the webview.
    this._disposables.push(
      llama.onLlamacppStatus((s) => this._panel.webview.postMessage({ type: "llamacppStatus", status: s }))
    );

    // Stream Ollama daemon/model status (pull progress) to the webview.
    this._disposables.push(
      ollama.onOllamaStatus((s) => this._panel.webview.postMessage({ type: "ollamaStatus", status: s }))
    );

    // Stream OAuth account status (login/connect/disconnect) to the webview.
    this._disposables.push(
      oauth.onOAuthStatus((s) => this._panel.webview.postMessage({ type: "oauthStatus", status: s }))
    );

    this._disposables.push({
      dispose: onUsageChanged((usage) => this._panel.webview.postMessage({ type: "usageData", usage })),
    });

    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.type) {
          case "computerStatus":
          case "computerTest":
          case "computerDisplays":
          case "computerAuditGet":
          case "computerAuditClear":
          case "computerPickFolder":
          case "computerEmergencyStop":
          case "computerIdentify":
          case "computerUacCheck":
            await this._handleComputer(message as ComputerSettingsRequest);
            break;
          case "sshHosts": case "sshSaveHost": case "sshDeleteHost": case "sshTest": case "sshTestCancel": case "sshConnect": case "sshDisconnect":
          case "sshPickKey": case "sshPickBinary": case "sshSetSettings": case "sshForgetHostKey": case "sshImportConfigHost":
            // Remote / SSH page: handled by core/remote (replies sshUnavailable outside the desktop app).
            if (isSshRequest(message)) await handleSshMessage(message, (reply) => { void this._panel.webview.postMessage(reply); });
            break;
          case "browserRpc": {
            // Settings > Browser talks to the desktop in-app browser through one request/reply pair.
            const requestId = message.requestId;
            const browser = getBrowserHost();
            if (!browser) { void this._panel.webview.postMessage({ type: "browserRpcResult", requestId, error: "Browser settings are available in OpenCursor Desktop only." }); break; }
            try { void this._panel.webview.postMessage({ type: "browserRpcResult", requestId, result: await browser.settings(String(message.op ?? ""), message.args) }); }
            catch (error) { void this._panel.webview.postMessage({ type: "browserRpcResult", requestId, error: error instanceof Error ? error.message : String(error) }); }
            break;
          }
          case "remoteAccessRpc": {
            // Settings > Remote access: the desktop app's web access (local server, access token, quick tunnel).
            const requestId = message.requestId;
            const remote = getRemoteAccessHost();
            if (!remote) { void this._panel.webview.postMessage({ type: "remoteAccessRpcResult", requestId, error: "Remote access is available in OpenCursor Desktop only." }); break; }
            try { void this._panel.webview.postMessage({ type: "remoteAccessRpcResult", requestId, result: await remote.rpc(String(message.op ?? "") as RemoteAccessOp, message.args) }); }
            catch (error) { void this._panel.webview.postMessage({ type: "remoteAccessRpcResult", requestId, error: error instanceof Error ? error.message : String(error) }); }
            break;
          }
          case "portableKeysRpc": {
            // Settings > Portable data: protection of the data folder's keys (passphrase or none).
            const requestId = message.requestId;
            const portable = getPortableKeysHost();
            if (!portable) { void this._panel.webview.postMessage({ type: "portableKeysRpcResult", requestId, error: "Portable data is available in OpenCursor Desktop only." }); break; }
            try { void this._panel.webview.postMessage({ type: "portableKeysRpcResult", requestId, result: await portable.rpc(String(message.op ?? "") as PortableKeysOp, message.args) }); }
            catch (error) { void this._panel.webview.postMessage({ type: "portableKeysRpcResult", requestId, error: error instanceof Error ? error.message : String(error) }); }
            break;
          }
          case "managePlugins":
            await vscode.commands.executeCommand("ocursor.managePlugins");
            await this._sendFeatures();
            break;
          case "browserSettings":
            await vscode.commands.executeCommand("workbench.action.openSettings", "ocursor.browserExecutablePath");
            break;
          case "getSettings": {
            await this._sendSettingsToWebview();
            // Models are already loaded in the backend registry: push instantly.
            const all = getAllModels();
            if (all) this._postAllModels(all);
            // Only old data is refetched when the page opens; Refresh on the Models page forces it.
            void refreshAllModels();
            if (this._pendingSection) {
              this._panel.webview.postMessage({ type: "navigate", section: this._pendingSection });
              this._pendingSection = undefined;
            }
            break;
          }
          case "setDefaultModel": {
            // "Defaults for new chats" > Model: the model a new chat starts with (no "saved" toast, no other setting touched).
            // The composer routes by provider-scoped ids; a bare id from an older page is scoped to the provider serving it.
            const model = typeof message.model === "string" && message.model.length > 0 && message.model.length <= 512 ? scopeModelId(message.model) : undefined;
            if (model && model !== this.settingsManager.getSettings().model) {
              await this.settingsManager.saveSettings({ model });
              this._modelSnapshot = model;
              // Picking a model changes no provider: refetching every provider here made the picker blink and drop models.
              this.featureStore.notifyChanged({ modelSources: false });
            }
            break;
          }
          case "saveSettings":
            try {
              const settings: Settings = message.settings;
              await this.settingsManager.saveSettings(settings);
              if (message.apiKey !== undefined) {
                if (message.apiKey.trim() === "") {
                  await this.settingsManager.deleteApiKey();
                } else {
                  await this.settingsManager.saveApiKey(message.apiKey);
                }
              }
              this.featureStore.notifyChanged({ modelSources: message.apiKey !== undefined });
              vscode.window.showInformationMessage("OpenCursor: Settings saved successfully.");
              this._panel.webview.postMessage({ type: "saveSuccess" });
            } catch (err: any) {
              vscode.window.showErrorMessage(`OpenCursor: Failed to save settings: ${err.message}`);
              this._panel.webview.postMessage({ type: "saveError", message: `Failed to save settings: ${err?.message ?? err}` });
            }
            break;
          case "fetchModels":
            await this._handleFetchModels(message.apiBaseUrl, message.apiKey, message.anthropic, message.providerId, message.requestId, message.keyId, message.providerKind);
            break;
          case "fetchAllModels": {
            // Serve from the backend registry (cached); refresh in the background.
            const cached = getAllModels();
            if (cached) this._postAllModels(cached);
            void refreshAllModels({ force: message.force === true });
            break;
          }
          // ---- Rules / Skills files ----
          case "openWorkspaceFile": {
            try {
              const target = await this._listedInstructionFile(message.path);
              if (!target) throw new Error("only listed rule and skill files can be opened here");
              const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
              await vscode.window.showTextDocument(doc, { preview: false });
            } catch (e: any) {
              vscode.window.showErrorMessage(`OpenCursor: could not open file: ${e?.message || e}`);
            }
            break;
          }
          // Rules/skills creation and import, skill packages, project MCP servers and the MCP test runner live in settingsExtensibility.ts.
          case "createInstruction": case "skillUploadChunk": case "skillCancelUpload": case "skillPickFolder":
          case "skillPreview": case "skillInstall": case "skillExport": case "skillImportExternal": case "ruleImportExternal":
          case "mcpTestStart": case "mcpTestCall": case "mcpTestCancel": case "mcpProjectSave": case "mcpProjectDelete": case "mcpProjectTrust":
            if (EXTENSIBILITY_MESSAGES.has(message.type)) await this._extensibility.handle(message);
            break;
          case "deleteRule": {
            const target = (await listRules()).find(rule => rule.origin !== "external" && samePath(rule.path, message.path))?.path;
            if (!target) { vscode.window.showErrorMessage("OpenCursor: that rule is no longer listed."); await this._sendFeatures(); break; }
            const ok = await vscode.window.showWarningMessage(`Delete rule "${message.name}"?`, { modal: true }, "Delete");
            if (ok !== "Delete") break;
            try {
              await vscode.workspace.fs.delete(vscode.Uri.file(target), { useTrash: true });
            } catch (e: any) {
              vscode.window.showErrorMessage(`OpenCursor: could not delete rule: ${e?.message || e}`);
            }
            await this._sendFeatures();
            break;
          }
          case "deleteSkill": {
            // Only a currently listed, non-plugin SKILL.md may be removed, and only
            // its own folder: never an arbitrary path supplied by the webview.
            const skill = (await listSkills()).find(item => !item.pluginId && item.origin !== "external" && samePath(item.path, message.path));
            const folder = skill && path.basename(skill.path) === "SKILL.md" ? path.dirname(skill.path) : undefined;
            if (!folder || !isInsideSkillsDirectory(folder)) { vscode.window.showErrorMessage("OpenCursor: that skill is no longer listed."); await this._sendFeatures(); break; }
            const ok = await vscode.window.showWarningMessage(`Delete skill "${message.name}"?`, { modal: true }, "Delete");
            if (ok !== "Delete") break;
            try {
              await vscode.workspace.fs.delete(vscode.Uri.file(folder), { recursive: true, useTrash: true });
            } catch (e: any) {
              vscode.window.showErrorMessage(`OpenCursor: could not delete skill: ${e?.message || e}`);
            }
            await this._sendFeatures();
            break;
          }
          case "openVsCodeSettings":
            await vscode.commands.executeCommand("workbench.action.openSettings", message.query || "");
            break;
          case "openKeyboardShortcuts":
            await vscode.commands.executeCommand("workbench.action.openGlobalKeybindings");
            break;
          case "openEditorSettings":
            await vscode.commands.executeCommand("workbench.action.openSettings", "@id:editor.fontSize @id:editor.fontFamily @id:editor.formatOnSave @id:editor.minimap.enabled @id:files.autoSave");
            break;
          case "providerKeyAction":
            await this._handleProviderKeyAction(message);
            break;
          case "saveProviderKey":
            await this._providerKeys.saveLegacy(message.providerId, message.apiKey ?? "");
            this.featureStore.notifyChanged();
            await this._sendFeatures();
            break;
          case "getFeatures":
            await this._sendFeatures();
            break;
          case "saveFeatures":
            try {
              await this._providerKeys.saveFeatures(await this._vetLaunches(message.features), async (moves) => (await vscode.window.showWarningMessage("Send saved API keys to a different server?", { modal: true, ...SECURE_MODAL, detail: [...moves.map(move => `${move.name}: ${move.from} -> ${move.to}`), "", "The keys stored for these providers will be sent to the new address. Only continue if you changed it yourself."].join(String.fromCharCode(10)) } as vscode.MessageOptions, "Send keys there")) === "Send keys there");
              // Re-sync MCP connections if servers changed.
              await mcpManager.sync(this.featureStore.get().mcpServers);
            } catch (e: any) {
              // A rejected change (for example a plain-http provider URL) is shown, and the page gets the stored state back.
              vscode.window.showErrorMessage(`OpenCursor: could not save providers: ${e?.message || e}`);
            }
            await this._sendFeatures(typeof message.seq === "number" ? message.seq : undefined);
            break;
          case "getExternalHooks":
            try {
              this._panel.webview.postMessage({ type: "externalHooks", hooks: listExternalHooks() });
            } catch (e: any) {
              this._panel.webview.postMessage({ type: "externalHooks", hooks: [], error: String(e?.message || e) });
            }
            break;
          case "saveExternalHook":
            try {
              // A hook command is a program: a new or changed one needs the user's yes in a native dialog.
              // Only a hook already saved in the same place is exempt: a project hook the user never approved is not a reason to skip the dialog for a copy elsewhere.
              if (!listExternalHooks().some((existing) => existing.command === message.hook?.command && existing.source === message.source)) {
                const choice = await vscode.window.showWarningMessage("Save this hook?", { modal: true, ...SECURE_MODAL, detail: ["This command will run on your computer whenever the hook fires:", "", describeCommandLine(String(message.hook?.command ?? ""), []), "", "Only continue if you wrote or trust it."].join("\n") }, "Save");
                if (choice !== "Save") throw new Error("The hook was not saved: it was not confirmed.");
              }
              saveExternalHook(message.source, message.hook);
              this._panel.webview.postMessage({ type: "externalHooks", hooks: listExternalHooks() });
            } catch (e: any) {
              this._panel.webview.postMessage({ type: "externalHooks", hooks: listExternalHooks(), error: String(e?.message || e) });
            }
            break;
          case "deleteExternalHook":
            try {
              deleteExternalHook(message.source, message.ref);
            } catch { /* ignore */ }
            this._panel.webview.postMessage({ type: "externalHooks", hooks: listExternalHooks() });
            break;
          case "syncMcp":
            await mcpManager.sync(this.featureStore.get().mcpServers);
            await this._sendFeatures();
            break;
          case "mcpLogin":
          case "mcpLogout":
            try {
              if (message.type === "mcpLogin") await mcpManager.login(String(message.name));
              else await mcpManager.logout(String(message.name));
            } catch (error) { this._panel.webview.postMessage({ type: "mcpAuthError", error: String(error) }); }
            await this._sendFeatures();
            break;
          case "getIndexStatus": {
            const root = findWorkspaceRoot();
            if (root) await warmIndex(root);
            if (root) this._panel.webview.postMessage({ type: "indexStatus", status: getStatus(root), models: EMBED_MODELS });
            this._sendDocs();
            break;
          }
          case "addDoc":
          case "editDoc":
          case "reindexDoc":
          case "removeDoc":
            this._docChanges = this._docChanges.then(() => this._handleDocAction(message));
            await this._docChanges;
            break;
          case "cancelDocIndex":
            if (typeof message.id === "string") cancelDocIndex(message.id);
            break;
          case "getDocLogs":
            this._panel.webview.postMessage({ type: "docLogs", id: message.id, lines: getDocLogs(message.id) });
            break;
          case "openExternal":
            if (isWebUrl(message.url)) await vscode.env.openExternal(vscode.Uri.parse(String(message.url)));
            break;
          case "openCursorignore": {
            const root = findWorkspaceRoot();
            if (!root) { vscode.window.showErrorMessage("OpenCursor: open a workspace first."); break; }
            const uri = vscode.Uri.file(`${root}/.cursorignore`);
            try {
              await vscode.workspace.fs.stat(uri);
            } catch {
              await vscode.workspace.fs.writeFile(uri, Buffer.from("# Files to exclude from indexing (gitignore syntax)\n"));
            }
            await vscode.window.showTextDocument(uri);
            break;
          }
          case "embedAcceleratorsGet": {
            const accelerators = await listEmbedAccelerators(message.refresh === true);
            this._panel.webview.postMessage({ type: "embedAccelerators", accelerators });
            break;
          }
          case "setEmbedAccelerator": {
            const accelerators = await listEmbedAccelerators();
            const picked = accelerators.find((a) => a.id === message.id) ?? accelerators[0];
            await this.featureStore.set({ ...this.featureStore.get(), embedAccelerator: picked.id });
            setEmbedAccelerator(picked.id, picked.name);
            const root = findWorkspaceRoot();
            if (root) this._panel.webview.postMessage({ type: "indexStatus", status: getStatus(root), models: EMBED_MODELS });
            await this._sendFeatures();
            break;
          }
          case "syncIndex":
            if (this.featureStore.get().indexingEnabled === false) break;
            { const root = findWorkspaceRoot(); if (root) buildIndex(root).catch(() => {}); }
            break;
          case "pauseIndex":
            setIndexingPaused(true, findWorkspaceRoot());
            break;
          case "resumeIndex": {
            const root = findWorkspaceRoot();
            setIndexingPaused(false, root);
            if (root && this.featureStore.get().indexingEnabled !== false) buildIndex(root).catch(() => {});
            break;
          }
          case "deleteIndex":
            { const root = findWorkspaceRoot(); if (root) await deleteIndex(root); }
            break;
          case "setEmbedModel": {
            const f = this.featureStore.get();
            await this.featureStore.set({ ...f, embedModel: message.modelId });
            await applyEmbedModel(message.modelId);
            const root = findWorkspaceRoot();
            if (root) this._panel.webview.postMessage({ type: "indexStatus", status: getStatus(root), models: EMBED_MODELS });
            if (root && f.indexingEnabled !== false) buildIndex(root).catch(() => {});
            break;
          }
          case "localHardwareGet": {
            const hardware = await readLocalHardware(this.context.globalStorageUri.fsPath);
            const fits = Object.fromEntries(this.featureStore.get().llamacppModels.map(model => [model.id, estimateModelFit(model.sizeBytes, hardware)]));
            this._panel.webview.postMessage({ type: "localHardware", hardware, fits });
            break;
          }
          case "llamacppGet":
            await llama.checkInstalled();
            this._panel.webview.postMessage({ type: "llamacppStatus", status: llama.getStatus() });
            await this._sendFeatures();
            break;
          case "llamacppInstall":
            await llama.installLlamacpp();
            break;
          case "llamacppSearch": {
            try {
              const results = await llama.searchGguf(message.query, 20);
              this._panel.webview.postMessage({ type: "llamacppSearchResults", results });
            } catch (err: any) {
              this._panel.webview.postMessage({ type: "llamacppSearchResults", results: [], error: String(err?.message || err) });
            }
            break;
          }
          case "llamacppRepoFiles": {
            try {
              const files = await llama.listRepoGgufFiles(message.repo);
              this._panel.webview.postMessage({ type: "llamacppRepoFiles", repo: message.repo, files });
            } catch (err: any) {
              this._panel.webview.postMessage({ type: "llamacppRepoFiles", repo: message.repo, files: [], error: String(err?.message || err) });
            }
            break;
          }
          case "llamacppCancelDownload":
            this._modelDownloads.get(String(message.id))?.abort(new Error("Download cancelled. Download again to resume."));
            break;
          case "llamacppDownload": {
            const id = `${message.repo}/${message.file}`;
            if (this._modelDownloads.has(id)) break;
            const controller = new AbortController();
            this._modelDownloads.set(id, controller);
            try {
              const model = await llama.downloadGguf(message.repo, message.file, (received, total) => {
                this._panel.webview.postMessage({ type: "llamacppDownloadProgress", id, received, total });
              }, AbortSignal.any([controller.signal, this._lifetime.signal]), { sha256: message.sha256, sizeBytes: message.sizeBytes });
              await this._addLlamacppModel(model);
              this._panel.webview.postMessage({ type: "llamacppDownloadDone", id: model.id });
            } catch (err: any) {
              this._panel.webview.postMessage({ type: "llamacppDownloadDone", id, error: String(err?.message || err) });
            } finally { this._modelDownloads.delete(id); }
            break;
          }
          case "llamacppImport": {
            const src = await llama.pickLocalGguf();
            if (src) {
              try { const model = await llama.importGguf(src); await this._addLlamacppModel(model); }
              catch (error) { this._panel.webview.postMessage({ type: "localModelError", error: String(error) }); }
            }
            break;
          }
          case "llamacppLoad": {
            const f = this.featureStore.get();
            const m = f.llamacppModels.find((x) => x.id === message.id);
            if (m) llama.loadModel(m, f.llamacppConfig).catch(() => {});
            break;
          }
          case "llamacppSetConfig":
            // Replace the global llama-server launch config.
            await this.featureStore.set({ llamacppConfig: { ...this.featureStore.get().llamacppConfig, ...(message.config || {}) } });
            await this._sendFeatures();
            break;
          case "llamacppSetModelConfig": {
            const models = this.featureStore.get().llamacppModels.map((m) =>
              m.id === message.id
                ? {
                    ...m,
                    useCustomConfig: message.useCustomConfig ?? m.useCustomConfig,
                    contextLength: message.contextLength ?? m.contextLength,
                    config: message.config !== undefined ? message.config : m.config,
                  }
                : m
            );
            await this.featureStore.set({ llamacppModels: models });
            await this._sendFeatures();
            break;
          }
          case "llamacppUnload":
            await llama.unloadModel(message.id);
            break;
          case "llamacppSetAutoLoad": {
            const models = this.featureStore.get().llamacppModels.map((m) =>
              m.id === message.id ? { ...m, autoLoad: !!message.autoLoad } : m
            );
            await this.featureStore.set({ llamacppModels: models });
            await this._sendFeatures();
            break;
          }
          case "llamacppRemove": {
            const m = this.featureStore.get().llamacppModels.find((x) => x.id === message.id);
            try {
              if (m) await llama.deleteGgufFile(m);
              await this._removeLlamacppModel(message.id);
            } catch (error) { this._panel.webview.postMessage({ type: "localModelError", error: String(error) }); }
            break;
          }

          // ---- Usage & Quota ----
          case "getUsage":
            try {
              await flushUsage();
              this._panel.webview.postMessage({ type: "usageData", usage: getUsage() });
              this._usageActionResult(message.requestId, "refresh", "success");
            } catch (error) {
              this._usageActionResult(message.requestId, "refresh", "error", error);
            }
            break;
          case "resetUsage":
            await this._resetUsage(message.requestId);
            break;

          // ---- OAuth accounts (Claude Code / Codex) ----
          case "oauthGet":
            this._panel.webview.postMessage({ type: "oauthStatus", status: oauth.getStatus() });
            break;
          case "oauthLogin":
            oauth.login(message.kind, message.options).catch((error) => this._postOAuthError(message.kind, error));
            break;
          case "oauthOpenLogin":
            oauth.openLoginInBrowser(message.kind).catch((error) => this._postOAuthError(message.kind, error));
            break;
          case "oauthCopyLogin": {
            const status = oauth.getStatus();
            if (status.pending !== message.kind || !status.authorizationUrl) {
              this._postOAuthError(message.kind, new Error("No login in progress — click Add account first."));
              break;
            }
            try {
              // Copy the host's active URL, never a URL supplied by the webview.
              await vscode.env.clipboard.writeText(status.authorizationUrl);
              this._panel.webview.postMessage({ type: "oauthLinkCopied", kind: status.pending, authorizationUrl: status.authorizationUrl });
            } catch (error) {
              this._postOAuthError(message.kind, error);
            }
            break;
          }
          case "oauthCancel":
            oauth.cancelLogin(message.kind);
            break;
          case "oauthManualCallback": {
            const authorizationUrl = oauth.getStatus().authorizationUrl;
            try {
              await oauth.completeManual(message.kind, message.url);
            } catch (error) {
              const current = oauth.getStatus();
              // A cancelled/replaced exchange must not overwrite a newer login.
              // A failed exchange may already have cleared its URL and saved its error.
              if (current.authorizationUrl === authorizationUrl || (!current.authorizationUrl && current.errors[message.kind as oauth.OAuthKind])) {
                this._postOAuthError(message.kind, error);
              }
            }
            break;
          }
          // The registry refetches when the account set changes; only the views need the news.
          case "oauthDisconnect":
            await oauth.disconnect(message.id);
            this.featureStore.notifyChanged({ modelSources: false });
            break;
          case "oauthSetEnabled":
            await oauth.setAccountEnabled(message.id, message.enabled);
            this.featureStore.notifyChanged({ modelSources: false });
            break;
          case "oauthSetBalance":
            await oauth.setBalanceStrategy(message.strategy, message.kind);
            break;
          case "oauthLimits":
            await this._sendAccountLimits(message.id, message.requestId);
            break;
          case "oauthResetCredit":
            await this._resetAccountQuota(message.id, message.requestId);
            break;

          // ---- Ollama ----
          case "ollamaGet": {
            await ollama.checkInstalled();
            this._panel.webview.postMessage({ type: "ollamaStatus", status: ollama.getStatus() });
            await this._sendOllamaModels();
            break;
          }
          case "ollamaSetEndpoint": {
            try {
              ollama.setOllamaHost(String(message.endpoint));
              await this.context.globalState.update("ocursor.ollamaEndpoint", ollama.getStatus().endpoint);
              await ollama.refreshStatus(); await this._sendOllamaModels();
            } catch (error) { this._panel.webview.postMessage({ type: "localModelError", error: String(error) }); }
            break;
          }
          case "ollamaLoad":
          case "ollamaUnload":
            void ollama.setModelLoaded(String(message.name), message.type === "ollamaLoad", Number(message.contextLength ?? 8192), Number(message.keepAliveMinutes ?? 5))
              .catch(error => this._panel.webview.postMessage({ type: "localModelError", error: String(error) }));
            break;
          case "ollamaInspect":
            void ollama.inspectModel(String(message.name)).catch(error => this._panel.webview.postMessage({ type: "localModelError", error: String(error) }));
            break;
          case "ollamaInstall":
            await ollama.installOllama();
            break;
          case "ollamaPull": {
            ollama
              .pullModel(String(message.name))
              .then(() => this._sendOllamaModels())
              .catch(() => {});
            break;
          }
          case "ollamaCancelPull":
            ollama.cancelPull(String(message.name));
            break;
          case "ollamaRemove":
            await ollama.deleteModel(String(message.name)).catch(error => this._panel.webview.postMessage({ type: "localModelError", error: String(error) }));
            await this._sendOllamaModels();
            break;
          case "ollamaSearch": {
            try {
              const results = await ollama.searchLibrary(String(message.query));
              this._panel.webview.postMessage({ type: "ollamaSearchResults", results });
            } catch (err: any) {
              this._panel.webview.postMessage({ type: "ollamaSearchResults", results: [], error: String(err?.message || err) });
            }
            break;
          }
          case "ollamaTags": {
            try {
              const tags = await ollama.listLibraryTags(String(message.name));
              this._panel.webview.postMessage({ type: "ollamaTags", name: message.name, tags });
            } catch (err: any) {
              this._panel.webview.postMessage({ type: "ollamaTags", name: message.name, tags: [], error: String(err?.message || err) });
            }
            break;
          }
        }
      },
      null,
      this._disposables
    );
  }

  private _usageActionResult(requestId: unknown, action: "refresh" | "reset", status: "success" | "cancelled" | "error", error?: unknown) {
    this._panel.webview.postMessage({ type: "usageActionResult", requestId, action, status,
      ...(error ? { error: String((error as Error)?.message || error) } : {}),
    });
  }

  private async _resetUsage(requestId: unknown) {
    if (this._resettingUsage) {
      this._usageActionResult(requestId, "reset", "error", "A usage reset is already awaiting confirmation or being saved.");
      return;
    }
    this._resettingUsage = true;
    try {
      const choice = await vscode.window.showWarningMessage("Reset all recorded token usage?", {
        modal: true, detail: "This clears locally recorded token usage. Your account quota and reset credits are unchanged.",
      }, "Reset Usage");
      if (choice !== "Reset Usage" || this._lifetime.signal.aborted) {
        this._usageActionResult(requestId, "reset", "cancelled");
        return;
      }
      await resetUsage();
      this._panel.webview.postMessage({ type: "usageData", usage: getUsage() });
      this._usageActionResult(requestId, "reset", "success");
    } catch (error) {
      this._usageActionResult(requestId, "reset", "error", error);
    } finally {
      this._resettingUsage = false;
    }
  }

  private _accountLimits(id: string): Promise<oauth.OAuthUsage> {
    const pending = this._quotaReads.get(id);
    if (pending) return pending;
    const read = oauth.getAccountLimits(id, this._lifetime.signal).finally(() => {
      if (this._quotaReads.get(id) === read) this._quotaReads.delete(id);
    });
    this._quotaReads.set(id, read);
    return read;
  }

  private async _sendAccountLimits(id: string, requestId?: string) {
    try {
      const usage = await this._accountLimits(id);
      this._panel.webview.postMessage({ type: "oauthLimits", id, requestId, limits: usage.limits, resetCredits: usage.resetCredits });
    } catch (error) {
      this._panel.webview.postMessage({ type: "oauthLimits", id, requestId, error: String((error as Error)?.message || error) });
    }
  }

  private async _resetAccountQuota(id: string, requestId?: string) {
    if (this._resettingQuota.has(id)) {
      this._panel.webview.postMessage({ type: "oauthResetResult", id, requestId, ok: false, message: "A quota reset is already in progress. Refresh limits before trying again." });
      await this._sendAccountLimits(id, requestId);
      return;
    }
    this._resettingQuota.add(id);
    try {
      const result = await oauth.consumeCodexResetCredit(id, this._lifetime.signal);
      this._panel.webview.postMessage({ type: "oauthResetResult", id, requestId, ok: result.ok, message: result.message });
    } catch (error) {
      this._panel.webview.postMessage({ type: "oauthResetResult", id, requestId, ok: false, message: String((error as Error)?.message || error) });
    } finally {
      // Discard any pre-reset quota read; it cannot confirm the reset's outcome.
      this._quotaReads.delete(id);
      try { await this._sendAccountLimits(id, requestId); }
      finally { this._resettingQuota.delete(id); }
    }
  }

  private async _handleFetchModels(apiBaseUrl: string, apiKey: string, anthropic?: boolean, providerId?: string, requestId?: string, keyId?: string, providerKind?: string) {
    try {
      let key = apiKey;
      const usedStoredKey = key === "●●●●●●●●" || key === undefined;
      if (usedStoredKey) {
        if (!providerId) key = (await this.settingsManager.getApiKey()) || "";
        else {
          const provider = this.featureStore.get().providers.find(item => item.id === providerId);
          const candidates = provider ? getProviderApiKeys(provider).filter(item => keyId ? item.id === keyId : item.enabled !== false) : [];
          if (keyId && !candidates.length) throw new Error("API key not found for this provider.");
          key = "";
          for (const candidate of candidates) {
            key = (await this.settingsManager.getProviderKey(candidate.id)) || "";
            if (key) break;
          }
        }
      }
      const configured = this.featureStore.get().providers.find(item => item.id === providerId);
      const kind = configured?.kind ?? (providerId === `popular:${providerKind}` ? providerKind : undefined);
      const preset = kind && Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, kind) ? PROVIDER_PRESETS[kind as keyof typeof PROVIDER_PRESETS] : undefined;
      // A stored key is only ever sent to the endpoint stored with it, never to a URL the webview supplies.
      let baseUrl = apiBaseUrl;
      if (usedStoredKey) {
        if (configured?.baseUrl) baseUrl = configured.baseUrl;
        else if (key) throw new Error("Enter the API key again to list models for an endpoint that is not saved yet.");
      }
      let verified = true;
      const models = await listModels(baseUrl, key, anthropic, {
        providerAdapterId: preset?.protocol === "adapter" ? preset.adapterId : undefined,
        onVerification: value => { verified = value; }, signal: AbortSignal.timeout(30_000),
      });
      const ids = models.map((m) => m.id);
      // A saved provider listed with its own stored key updates the shared list (both pickers) without a full refresh.
      if (usedStoredKey && configured && !keyId && ids.length) updateSourceModels(configured.id, ids, configured.baseUrl);
      this._panel.webview.postMessage({ type: "providerModelsFetched", models: ids, providerId, ...(requestId ? { requestId } : {}), ...(!verified ? { verified: false } : {}) });
    } catch (err: any) {
      this._panel.webview.postMessage({ type: "providerModelsFetched", models: [], providerId, ...(requestId ? { requestId } : {}), error: String(err?.message || err) });
    }
  }

  private _postAllModels(all: AllModels) {
    this._panel.webview.postMessage({ type: "modelsFetched", models: all.models, modelList: all.modelList, status: all.status });
  }

  /**
   * Register a downloaded/imported GGUF. Local models are served directly by the
   * extension's own llama-server on demand — no provider entry or enabledModels
   * gating needed; they always appear in the picker.
   */
  private async _addLlamacppModel(model: LlamacppModel) {
    const f = this.featureStore.get();
    const llamacppModels = [...f.llamacppModels.filter((m) => m.id !== model.id), model];
    await this.featureStore.set({ llamacppModels });
    await this._sendFeatures();
  }

  private _postOAuthError(kind: oauth.OAuthKind, error: unknown) {
    const status = oauth.getStatus();
    this._panel.webview.postMessage({
      type: "oauthStatus",
      status: { ...status, errors: { ...status.errors, [kind]: String((error as Error)?.message || error) } },
    });
  }

  private async _sendOllamaModels() {
    let models: ollama.OllamaModel[] = [];
    try {
      models = await ollama.listModels();
    } catch (error) {
      this._panel.webview.postMessage({ type: "localModelError", error: String(error) });
    }
    this._panel.webview.postMessage({ type: "ollamaModels", models });
  }

  private async _removeLlamacppModel(id: string) {
    const f = this.featureStore.get();
    await this.featureStore.set({
      llamacppModels: f.llamacppModels.filter((m) => m.id !== id),
    });
    await this._sendFeatures();
  }

  /** Index a doc source in the background; persist result or error on the doc. */
  private _indexDoc(doc: DocSource) {
    if (this._docJob || getDocsStatus().indexing) return;
    const update = async (patch: Partial<DocSource>) => {
      const cur = this.featureStore.get().docSources ?? [];
      if (!cur.some((d) => d.id === doc.id)) return;
      await this.featureStore.set({ docSources: cur.map((d) => (d.id === doc.id ? { ...d, ...patch } : d)) });
      this._sendDocs();
    };
    this._docJob = (async () => {
      try {
        const result = await indexDocSource(doc, { selectPages: createDocsPageSelector(this.settingsManager, this.featureStore) });
        await update({ pages: result.pages, chunks: result.chunks, indexedAt: Date.now(), error: undefined,
          resolvedScope: result.scope, stopReason: result.stopReason, selected: result.selected });
      } catch (error) {
        if ((error as Error)?.name === "AbortError") return;
        await update({ error: String((error as Error)?.message || error) });
      }
    })().catch((error) => {
      this._panel.webview.postMessage({ type: "docActionResult", ok: false, error: `Could not save the documentation result: ${String((error as Error)?.message || error)}` });
    }).finally(() => { this._docJob = undefined; this._sendDocs(); });
  }

  private async _handleDocAction(message: Record<string, unknown>) {
    try {
      if (this._docJob || getDocsStatus().indexing) throw new Error("Wait for the current documentation index to finish, or cancel it first.");
      const cur = this.featureStore.get().docSources ?? [];
      if (message.type === "addDoc") {
        const doc: DocSource = { id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, ...normalizeDocSourceSettings(message) };
        createDocPolicy(doc.url, doc);
        await this.featureStore.set({ docSources: [...cur, doc] });
        this._sendDocs();
        this._indexDoc(doc);
      } else {
        const doc = cur.find((entry) => entry.id === message.id);
        if (!doc) throw new Error("This documentation source no longer exists.");
        if (message.type === "editDoc") {
          const next = { ...doc, ...normalizeDocSourceSettings({ ...doc, ...message }) };
          createDocPolicy(next.url, next);
          const changed = docIndexSettingsChanged(doc, next);
          await this.featureStore.set({ docSources: cur.map((entry) => entry.id === doc.id ? next : entry) });
          this._sendDocs();
          if (changed) this._indexDoc(next);
        } else if (message.type === "reindexDoc") this._indexDoc({ ...doc, ...normalizeDocSourceSettings(doc) });
        else if (message.type === "removeDoc") {
          await deleteDocIndex(doc.id);
          await this.featureStore.set({ docSources: (this.featureStore.get().docSources ?? []).filter((entry) => entry.id !== doc.id) });
          this._sendDocs();
        }
      }
      this._panel.webview.postMessage({ type: "docActionResult", requestId: message.requestId, ok: true });
    } catch (error) {
      this._panel.webview.postMessage({ type: "docActionResult", requestId: message.requestId, ok: false, error: String((error as Error)?.message || error) });
    }
  }

  private _sendDocs() {
    this._panel.webview.postMessage({
      type: "docSources",
      docs: this.featureStore.get().docSources ?? [],
      status: getDocsStatus(),
    });
  }

  private async _handleProviderKeyAction(message: ProviderKeyAction & { requestId?: unknown }) {
    try {
      if (typeof message.requestId !== "string" || !message.requestId) throw new Error("Missing API key action request id.");
      const provider = await this._providerKeys.action(message);
      // A replaced key value leaves the provider record unchanged, yet changes what the provider lists.
      this.featureStore.notifyChanged();
      // The committed action remains successful if a separate settings refresh fails.
      await this._sendFeatures().catch(() => undefined);
      this._panel.webview.postMessage({ type: "providerKeyActionResult", requestId: message.requestId, ok: true, provider });
    } catch (error) {
      this._panel.webview.postMessage({ type: "providerKeyActionResult", requestId: message.requestId, ok: false,
        error: String((error as Error).message || "Could not save API key changes.") });
    }
  }

  private _featuresGen = 0;
  private _ackSeq = 0;

  /**
   * Push the current features. Concurrent sends finish out of order (each awaits disk and secrets),
   * so only the newest one posts: an older snapshot arriving last reverted model toggles and
   * dropped providers the page had just added, and the page then saved that stale copy back.
   */
  private async _sendFeatures(ackSeq?: number) {
    const gen = ++this._featuresGen;
    if (ackSeq !== undefined && ackSeq > this._ackSeq) this._ackSeq = ackSeq;
    const [rules, skills, extras] = await Promise.all([listRules(), listSkills(), this._extensibility.featuresExtras()]);
    if (gen !== this._featuresGen) return;
    const features = this.featureStore.get();
    // Annotate each provider with whether a key is stored (never expose the key).
    const providers = await Promise.all(
      features.providers.map(p => this._providerKeys.annotate(p))
    );
    if (gen !== this._featuresGen) return;
    this._computerSnapshot = liveSnapshot(features);
    this._panel.webview.postMessage({
      type: "features",
      ackSeq: this._ackSeq,
      features: { ...features, providers },
      mcpStatus: mcpManager.status(),
      rules,
      skills,
      ...extras,
      builtinPersonas: BUILTIN_PERSONAS,
      modelCatalog: MODEL_CATALOG,
    });
  }

  private async _sendSettingsToWebview() {
    const settings = this.settingsManager.getSettings();
    const apiKey = await this.settingsManager.getApiKey();
    this._panel.webview.postMessage({
      type: "loadSettings",
      version: this._appVersion(),
      settings,
      apiKey: apiKey ? "●●●●●●●●" : "",
    });
  }

  /** The version of the extension (or desktop app) that is running, read from its own package.json. */
  private _appVersion(): string | undefined {
    const context = this.context as { extension?: { packageJSON?: { version?: unknown } }; extensionPath?: string };
    const fromContext = context.extension?.packageJSON?.version;
    if (typeof fromContext === "string" && fromContext) return fromContext;
    if (!context.extensionPath) return undefined;
    try {
      const version = JSON.parse(fs.readFileSync(path.join(context.extensionPath, "package.json"), "utf8"))?.version;
      return typeof version === "string" && version ? version : undefined;
    } catch { return undefined; }
  }

  // ---- Computer use ----
  // The settings page cannot call window.desktop (it may run in an iframe), so it talks to the registered
  // ComputerHost through here. Without a host (VS Code extension) every request reports "unavailable".

  private _postComputer(reply: ComputerSettingsReply): void {
    void this._panel.webview.postMessage(reply);
  }

  private async _computerStatus(): Promise<ComputerSettingsReply> {
    const host = getComputerHost();
    if (!host) return { type: "computerStatus", status: { available: false, reason: "Computer use is available in OpenCursor Desktop only." } };
    // Passive: polling this page must not start the input helper or grab the emergency shortcut.
    try { return { type: "computerStatus", status: await host.status({ passive: true }) }; }
    catch (error) { return { type: "computerStatus", status: { available: false, reason: error instanceof Error ? error.message : String(error) } }; }
  }

  private _displaySub?: { dispose(): void };
  /** Live display list: the Computer use page shows the detected displays and must follow monitors being plugged in or out. */
  private _watchComputerDisplays(): void {
    this._displaySub?.dispose();
    this._displaySub = getComputerHost()?.onDisplaysChanged?.(() => {
      if (this._lifetime.signal.aborted) return;
      void getComputerHost()?.displays().then(displays => this._postComputer({ type: "computerDisplays", displays: displays.slice(0, COMPUTER_LIMITS.listEntries) })).catch(() => undefined);
    });
    if (this._displaySub) this._disposables.push({ dispose: () => this._displaySub?.dispose() });
    // A run starting, acting or stopping: the page shows it (and the new audit entries) without waiting for its next poll.
    this._stateSub?.dispose();
    this._stateSub = getComputerHost()?.onStateChanged?.(() => {
      if (this._lifetime.signal.aborted || this._stateTimer) return;
      this._stateTimer = setTimeout(() => {
        this._stateTimer = undefined;
        void this._pushComputerStatus().catch(() => undefined);
        void this._pushComputerAudit().catch(() => undefined);
      }, 300);
    });
    if (this._stateSub) this._disposables.push({ dispose: () => { this._stateSub?.dispose(); if (this._stateTimer) clearTimeout(this._stateTimer); this._stateTimer = undefined; } });
  }
  private _stateSub?: { dispose(): void };
  private _stateTimer?: ReturnType<typeof setTimeout>;

  private async _pushComputerAudit(limit: number = COMPUTER_LIMITS.auditEntries): Promise<void> {
    if (this._lifetime.signal.aborted) return;
    const host = getComputerHost();
    try { this._postComputer({ type: "computerAudit", entries: host ? await host.audit.list(limit) : [] }); }
    catch (error) { this._postComputer({ type: "computerAudit", entries: [], error: `The audit log could not be read: ${error instanceof Error ? error.message : String(error)}` }); }
  }

  private async _pushComputerStatus(): Promise<void> {
    if (this._lifetime.signal.aborted) return;
    this._postComputer(await this._computerStatus());
  }

  private async _handleComputer(message: ComputerSettingsRequest): Promise<void> {
    const host = getComputerHost();
    const requestId = "requestId" in message && typeof message.requestId === "string" ? message.requestId.slice(0, 64) : "";
    try {
      switch (message.type) {
        case "computerStatus":
          this._postComputer(await this._computerStatus());
          break;
        case "computerTest":
          if (!host) this._postComputer({ type: "computerTestResult", requestId, error: "Computer use is available in OpenCursor Desktop only." });
          else {
            try { this._postComputer({ type: "computerTestResult", requestId, result: await host.test() }); }
            catch (error) { this._postComputer({ type: "computerTestResult", requestId, error: error instanceof Error ? error.message : String(error) }); }
          }
          break;
        case "computerDisplays":
          this._postComputer({ type: "computerDisplays", displays: host ? (await host.displays()).slice(0, COMPUTER_LIMITS.listEntries) : [] });
          break;
        case "computerAuditGet": {
          const limit = typeof message.limit === "number" && Number.isFinite(message.limit) ? Math.min(COMPUTER_LIMITS.auditEntries, Math.max(1, Math.floor(message.limit))) : 100;
          await this._pushComputerAudit(limit);
          break;
        }
        case "computerAuditClear":
          try {
            if (host) await host.audit.clear();
            this._postComputer({ type: "computerAudit", entries: [] });
          } catch (error) {
            // Not cleared: say so and show what is still there, instead of an empty list that fills again on the next refresh.
            const entries = host ? await host.audit.list(COMPUTER_LIMITS.auditEntries).catch(() => []) : [];
            this._postComputer({ type: "computerAudit", entries, error: `The audit log could not be cleared: ${error instanceof Error ? error.message : String(error)}` });
          }
          break;
        case "computerPickFolder":
          this._postComputer({ type: "computerFolder", requestId, path: host ? await host.pickFolder() : undefined });
          break;
        case "computerEmergencyStop":
          if (host) await host.emergencyStop("settings");
          await this._pushComputerStatus();
          break;
        case "computerUacCheck":
          // Dry run: never launches the helper and never triggers a prompt.
          if (!host?.uacCheck) this._postComputer({ type: "computerUacCheckResult", requestId, error: "UAC prompt handling is available in OpenCursor Desktop on Windows only." });
          else {
            try { this._postComputer({ type: "computerUacCheckResult", requestId, result: await host.uacCheck() }); }
            catch (error) { this._postComputer({ type: "computerUacCheckResult", requestId, error: error instanceof Error ? error.message : String(error) }); }
          }
          break;
        case "computerIdentify":
          // Labels the display on the existing on-screen indicator (no new window); refused while a run controls the computer.
          if (host?.identifyDisplay && typeof message.id === "string" && message.id.length <= 64) await host.identifyDisplay(message.id).catch(() => undefined);
          break;
      }
    } catch (error) {
      // A failing driver must never take the settings page down; the page keeps its previous state.
      if (message.type === "computerPickFolder") this._postComputer({ type: "computerFolder", requestId });
      else if (message.type === "computerDisplays") this._postComputer({ type: "computerDisplays", displays: [] });
      else if (message.type === "computerEmergencyStop") void this._pushComputerStatus().catch(() => undefined);
      else if (message.type === "computerStatus") this._postComputer({ type: "computerStatus", status: { available: false, reason: error instanceof Error ? error.message : String(error) } });
    }
  }
  // ---- end Computer use ----

  public dispose() {
    if (this._lifetime.signal.aborted) return;
    this._lifetime.abort();
    this._extensibility.dispose();
    SettingsPanel.currentPanel = undefined;
    while (this._disposables.length) {
      const x = this._disposables.pop();
      if (x) {
        x.dispose();
      }
    }
    this._panel.dispose();
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    return renderWebviewHtml(webview, this.context.extensionUri, "settings", "OpenCursor Settings", this.featureStore.get().accentColor);
  }
}
