/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import { isDesktopHost } from "../shared/hostKind";
import { SettingsManager } from "../stores/settingsManager";
import { runAgent } from "../agent/loop";
import { wrapNotification } from "../agent/notificationText";
import type { DetachedAgent, DetachHost, RunNotification } from "../agent/loopTypes";
import type { ContextState } from "../agent/contextState";
import type { Collaborator } from "../agent/collaborationState";
import { bgShells, detachedShells, killShellProcess, liveShellIds, onDetachedShellChange, onShellActivity, renderShell, shellSessionCwds, stopDetachedShells, type BgShell } from "../agent/tools/shared";
import { NO_FOLDER_INSTRUCTIONS, withNoFolderTools } from "../agent/noFolder";
import { AgentEvent, Mode, Attachment } from "../agent/types";
import { generateTitle, pickModel } from "../agent/provider";
import { providerApiKeyPool, type ApiKeyPool } from "../agent/provider/apiKeyPool";
import { OAUTH_KINDS, isOAuthProviderKind } from "../shared/oauthProviders";
import { PROVIDER_PRESETS } from "../shared/providerCatalog";
import { renderWebviewHtml, webviewResourceRoots } from "./webviewHtml";
import { ConversationStore, capRunEvents, titleFromText } from "../stores/conversationStore";
import { ConversationHub } from "../stores/conversationHub";
import type { SidebarFolderOptions } from "../stores/folderBackend";
import type { SessionFolder, WorkspaceController, WorkspaceSwitchOptions } from "../shared/sessionFolders";
import { mcpManager } from "../integrations/mcpClient";
import { applyModelOutputEdit, type ModelOutputEdit } from "./sidebar/modelOutputEdit";
import * as os from "node:os";
import { FeatureStore, MODEL_CATALOG, kindMatches, optionsToParams, parseContextLabel, providerEnabled, type ModelDef, type ModelOption, type ProviderConfig } from "../stores/featureStore";
import { effectiveContextLength, ensureLoaded, isRunning, serverUrlFor } from "../agent/llamacpp";
import * as ollama from "../agent/ollama";
import * as oauth from "../agent/oauth";
import { recordUsage } from "../stores/usageStore";
import { DEFAULT_APPROVAL, evaluateApproval, primeRemotePaths, deniedSubject, actionTypeForCall, actionTypesForCall, subjectFor, type ApprovalActionType, type ApprovalMode, type ApprovalPolicy } from "../agent/approvalPolicy";
import { stripModelScope, suggestPattern } from "./sidebar/approvalSuggest";
import { getComputerHost, onComputerHostChange } from "../agent/computer/registry";
import { forgetComputerRun, peekComputerRun } from "../agent/computer/runState";
import { normalizeAppList } from "../agent/computer/settings";
import { modelVision } from "../agent/computer/vision";
import { COMPUTER_LIMITS, DEFAULT_COMPUTER_USE, type ComputerApprovalMode, type ComputerConsent, type ComputerConsentRequest, type ComputerRunOptions, type ComputerUseConfig } from "../agent/computer/types";
import { effectiveComputerUse } from "../agent/computer/session";
import { customFromGlobal } from "../agent/computer/custom";
import { configuredExecutionProfile } from "../agent/execution";
import { clearLegacySessionDefaults, readLegacySessionDefaults } from "../stores/sessionDefaults";
import { migrateLegacyDefaults, toSettingsWrite, type NewChatHelpers } from "../stores/newChatDefaults";
import { SidebarOrderStore } from "../stores/sidebarOrder";
import { getAllModels, onAllModels, refreshAllModels, type AllModels } from "../stores/modelRegistry";
import { normalizeSessionTitle } from "../shared/sessionManage";
import { applyPatch, buildApprovalPolicy, isEmptyUnstarted, isUnsnapshotted, materialize, overlayModelOptions, resolveSession, SESSION_MODES, viewFor, type ResolvedSession, type SessionGlobals, type SessionTransient, type ViewHost } from "./sidebar/sessionState";
import { AGENT_RULE_TYPES, normalizeSessionComposer, type AgentApprovalPreset, type AgentRules, type AgentRuleType, type SessionSettingPatch, type SessionStateView } from "../shared/sessionSettings";
import { describeComputerAction } from "../shared/computerPresentation";
import type { PendingApproval, RunSession } from "./sidebar/session";
import { runHooks, runBlockingHooks } from "../integrations/hooksRunner";
import { loadSlashCommands, parseSlashInvocation, resolveSlashCommandAsync, toInfo } from "../context/slashCommands";
import { findWorkspaceRoot, getWorkspaceRoot, hasFallbackWorkspaceRoot, safePath, withWorkspaceRoot } from "../context/workspaceUtils";
import { GIT_SAFE_ARGS, GIT_SAFE_ENV, isCommitSha } from "../context/safeSpawn";
import { resolveExecutable } from "../context/executables";
import { remoteScopeRef, currentRemote } from "../remote/scope";
import { allPersonas, getPersona, visiblePersonas } from "../agent/personas";
import { pendingChanges, computeHunks } from "../stores/pendingChanges";
import { replyNeeded } from "../shared/awaitingReply";
import { workflowAgentParentId } from "../shared/workflowSnapshot";
import { generateFollowUps } from "../agent/followUps";
import { applyEvent, closeTrailingThinking, forceSettleOpenWork, parseMentionTokens, renderMentionTokens, setQuestionAnswers, turnsForStorage, turnsToTranscript, type AgentEvent as SharedAgentEvent, type Turn } from "../shared/turns";
import { resolveFileIcon, invalidateFileIconCache } from "./fileIcons";
import {
  searchFilesAndFolders, searchCommits, searchDocSources, searchTerminals,
  searchRules, searchCode, branchDiffItem, resolveMentions, searchSkills, searchPlugins, searchMcpServers, searchQuick, invalidateMentionCaches,
  disabledMcpMentions, findSkillFile, type MentionEnv, type MentionItem as HostMentionItem,
} from "../context/mentions";
import { supportsOAuthTools } from "../shared/oauthProviders";
import { getLog, logError } from "../logging";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { RunJournal } from "../stores/runJournal";
import { snapshotContextState } from "../stores/bodyJson";
import { workspaceStorageDirectory } from "./sidebar/storage";
import { createConversationWorktree } from "../integrations/worktrees";
import { reviewInstructions, type QueuedMessage, type ReviewTarget, type GoalStatus, type ChatWorkspaceState } from "../shared/chatSession";
import { exportExtension, parseExportFormat, serializeConversation } from "./conversationExport";

/** Chat links may only open ordinary web pages. */
function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; }
}

/** What a conversation is told when one of its background commands exits. */
function backgroundCommandNote(sh: BgShell): RunNotification {
  const label = sh.description || (sh.command.length > 60 ? sh.command.slice(0, 57) + "…" : sh.command);
  const outcome = sh.status === "completed" ? "finished" : "failed";
  return { source: `Background command ${outcome}: ${label}`, text: `The background command \`${sh.command}\` ${outcome}.\n\n${renderShell(sh)}` };
}

/** Consecutive turns an automatic notification may start before the user writes again. */
const MAX_NOTIFICATION_TURNS = 25;
/** Longest message the user can write to a running subagent. */
const MAX_SUBAGENT_MESSAGE = 8 * 1024;

/** The model-facing form of an event that starts a turn: clearly not the user's words. */
function notificationPrompt(source: string, text: string): string {
  return `${wrapNotification(source, text)}\n\n`
    + "This is an automatic notification, not a message typed by the user. Act on it as the conversation so far requires: continue work that was waiting for it, "
    + "or briefly tell the user the outcome. If it needs no action, say so in one line.";
}

/** Streaming saves: at most one per this long, stretched to 3x the last write time (up to the maximum) for a large transcript. */
const PERSIST_DELAY_MS = 800;
const MAX_PERSIST_DELAY_MS = 8_000;

/** Events a running conversation that is not on screen still delivers to the webview (see _postAgentEvent). */
const BACKGROUND_EVENTS: ReadonlySet<string> = new Set(["run-status", "usage", "error", "max-steps", "user-steering", "subagents-detached"]);

export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "ocursor.chatView";
  private _view?: vscode.WebviewView;
  /** One independent agent run per conversation, so chats run concurrently. */
  private _sessions = new Map<string, RunSession>();
  private _deleting = new Set<string>();
  private _titleAborts = new Map<string, AbortController>();
  /** The follow-up suggestion in flight for a conversation; a new run or a stop drops it. */
  private _followUpAborts = new Map<string, AbortController>();
  /** The background command whose output is open in the task list: polled while it is shown. */
  private _outputWatch?: { id: string; timer: ReturnType<typeof setInterval> };
  /** The user's manual order of the sidebar folder groups (item 19); pinned chats carry their own `pinOrder`. */
  private _groupOrder: SidebarOrderStore;
  /** Full access picked in the unsent session while Settings asks to repeat the warning: lives in memory only, never a default. */
  private _transient?: SessionTransient;
  /** Sessions ("" = the unsent one) whose Full access warning was confirmed during this app run. */
  private _confirmedFull = new Set<string>();
  private _sessionEdits: Promise<void> = Promise.resolve();
  private _disposables: { dispose(): void }[] = [];
  private _queueWorkers = new Map<string, Promise<void>>();
  private _queuePaused = new Set<string>();
  /** Consent cards answered "always allow this app": read once by _requestComputerConsent. */
  private _consentAlways = new Set<string>();
  /** Serialize queue controls, and keep submissions from resuming a handoff. */
  private _queueActions = new Map<string, Promise<void>>();
  private _pendingNewConversation?: Promise<string>;
  private _workflowReady: Promise<void>;
  private _journals = new Map<string, RunJournal>();
  private _disposed = false;
  /** Mentions requested before the webview reported `ready` (e.g. the first Ctrl+L). */
  private _pendingMentions: HostMentionItem[] = [];
  private _webviewReady = false;
  /** Shared debug/log output channel (View → Output → "OpenCursor"). */
  public static get log(): vscode.OutputChannel {
    return getLog();
  }
  private _store: ConversationHub;
  private _activeId?: string;
  /** Desktop: switches the opened folder live (validate, rebind host/index/MCP, then `activateFolder`). */
  private _controller?: WorkspaceController;
  /** The folder switch in flight; sends and state requests wait for it. */
  private _activating: Promise<void> = Promise.resolve();
  private _searchSeq = 0;
  /** Original ("before") file contents keyed by path, for the diff virtual-doc provider. */
  /** Ids of locally-pulled Ollama models (for routing without a provider entry). */
  private _ollamaModelIds = new Set<string>();
  /** Map fetched model id -> provider id that served it (for exact routing). */
  private _modelProvider = new Map<string, string>();
  /** Map model id -> OAuth provider kind that serves it. */
  private _oauthModelKind = new Map<string, oauth.OAuthKind>();
  /** Provider→ids from the shared model registry (which fetches, times out, persists and keeps last-known lists). */
  private _fetchedCache: { providerId: string; ids: string[] }[] | null = null;
  /** Refresh state and per-source errors, shown by the composer picker. */
  private _modelStatus: AllModels["status"] | undefined;
  /** The last modelsFetched payload sent, so an identical list is not re-sent (it re-rendered the picker). */
  private _lastModelsPayload = "";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly settingsManager: SettingsManager,
    private readonly featureStore: FeatureStore,
    folderOptions?: SidebarFolderOptions,
  ) {
    this._groupOrder = new SidebarOrderStore(context.globalState);
    this._disposables.push(onComputerHostChange(() => this._sendSessionState()));
    // Background commands belong to a conversation: list them while they run and wake the conversation when one exits.
    this._disposables.push({ dispose: onDetachedShellChange((sh) => {
      this._sendWorkflowState();
      // A command that was stopped on purpose (KillShell, the Stop button, shutdown) has nothing to report.
      if (sh.done && sh.status !== "aborted" && sh.ownerKey) void this._notifyConversation(sh.ownerKey, backgroundCommandNote(sh)).catch((error) => logError("background.notify", error, { conversationId: sh.ownerKey }));
    }) });
    // Any command starting or exiting changes which tool calls still have a live process behind them.
    this._disposables.push({ dispose: onShellActivity(() => this._sendWorkflowState()) });
    this._store = new ConversationHub(folderOptions
      ? { context, backend: folderOptions.backend, initialFolder: folderOptions.initialFolder }
      : { store: new ConversationStore(context) });
    this._controller = folderOptions?.controller;
    // The former hidden new-session defaults move into Settings once, before anything reads them.
    this._workflowReady = Promise.all([this._store.recoverInterruptedRuns(), this._migrateLegacyDefaults()]).then(() => undefined);
    if (folderOptions) {
      // Every folder's sessions are listed: read the sidecars in the background and re-send the list when they land or change.
      this._store.onDidChange(() => this._sendConversations());
      void this._store.scan().then(() => this._refreshFolderExistence()).catch((error) => logError("sessions.scan", error));
    }
    // One registry feeds the composer and Settings; a refresh in either shows in both.
    const fromRegistry = (all: AllModels) => {
      this._fetchedCache = all.sources.map((source) => ({ providerId: source.scope, ids: source.ids }));
      this._modelStatus = all.status;
      this._publishFetched(this._fetchedCache);
    };
    const current = getAllModels();
    if (current) {
      this._fetchedCache = current.sources.map((source) => ({ providerId: source.scope, ids: source.ids }));
      this._modelStatus = current.status;
    }
    this._disposables.push({ dispose: onAllModels(fromRegistry) });
  }

  public async newChat(): Promise<void> {
    await vscode.commands.executeCommand("ocursor.chatView.focus");
    await this._newConversation();
  }

  public hasActiveRuns(): boolean {
    return [...this._sessions.values()].some(session => !session.settled) || this._queueWorkers.size > 0
		|| [...this._detached.values()].some(entry => entry.agents.size > 0)
		|| [...bgShells.values()].some(sh => sh.detached && !sh.done);
  }

  public async dispose(): Promise<void> {
    this._disposed = true;
    this._unwatchBackground();
    for (const disposable of this._disposables.splice(0)) disposable.dispose();
    for (const id of this._sessions.keys()) { this._queuePaused.add(id); this._cancelSession(id); }
    this._stopDetached();
    await Promise.allSettled([...this._sessions.values()].map((session) => session.done));
    await Promise.allSettled([...this._queueWorkers.values()]);
    // Save first: killing process trees can take seconds and the host may be on a quit deadline.
    await this._store.flush().catch((error) => logError("store.flush", error));
    await stopDetachedShells().catch((error) => logError("background.stop", error));
    this._store.dispose();
    await Promise.all([...this._journals.values()].map((journal) => journal.flush()));
  }

  public setWorkspaceController(controller: WorkspaceController | undefined): void {
    this._controller = controller;
  }

  /** Workspace scope of a conversation (see ConversationHub.scopeFor): its worktree or owning folder; null = no folder. */
  private _scopeFor(id: string | null | undefined): string | null | undefined {
    return this._store.scopeFor(id);
  }

  /** Root used to evaluate approval policy outside a run's own scope. */
  private _policyRoot(convId: string | undefined): string {
    return withWorkspaceRoot(this._scopeFor(convId), () => getWorkspaceRoot());
  }

  /** Last run ended: MCP servers left in the previous folder can restart now. */
  private _noteIdle(): void {
    if (!this.hasActiveRuns()) void mcpManager.notifyIdle().catch((error) => logError("mcp.rebind", error));
  }

  /**
   * Bind the sidebar to a folder without restarting (desktop). Running sessions keep their own folder:
   * nothing in `_sessions` is touched, only which folder new chats and the shown list belong to.
   */
  public activateFolder(folder: string | undefined, options: WorkspaceSwitchOptions = {}): Promise<void> {
    const run = this._activating.catch(() => {}).then(() => this._activateFolder(folder, options));
    this._activating = run;
    return run;
  }

  private async _activateFolder(folder: string | undefined, options: WorkspaceSwitchOptions): Promise<void> {
    await this._workflowReady;
    this._view?.webview.postMessage({ type: "folderSwitch", phase: "start", path: folder });
    try {
      const blank = options.newChatIfBlank && !options.selectConversationId && this._isBlankChat();
      options = blank ? { ...options, newChat: true } : options;
      await this._store.activate(folder);
      let target = options.selectConversationId ?? (options.newChat ? undefined : this._store.getActiveId());
      if (target && !(await this._store.ensure(target))) target = undefined;
      this._activeId = target;
      this._pendingNewConversation = undefined;
      // A fresh chat starts clean: nothing picked in the previous unsent composer (Full access...) follows it.
      if (!target) { this._transient = undefined; this._confirmedFull.delete(""); }
      if (target || options.newChat) await this._store.setActiveId(target);
      this._postInitialState();
      this._sendWorkflowState();
      this._sendPendingChanges();
      this._view?.webview.postMessage({ type: "folderSwitch", phase: "done", folderId: this._store.currentFolderId(), path: folder });
      void this._refreshFolderExistence();
    } catch (error) {
      logError("folder.activate", error);
      this._view?.webview.postMessage({ type: "folderSwitch", phase: "error", path: folder, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /** Whether the chat on screen is a new one with nothing sent yet. */
  private _isBlankChat(): boolean {
    if (!this._activeId) return true;
    const active = this._store.peek(this._activeId);
    return !active || isEmptyUnstarted(active, this._sessions.has(active.id));
  }

  /** Ask the host which folders still exist (a few at a time) and re-send the list when that changed anything. */
  private async _refreshFolderExistence(): Promise<void> {
    const controller = this._controller;
    if (!controller) return;
    const pending = this._store.folders().filter((folder) => folder.kind === "folder" && folder.path && !folder.current);
    let changed = false;
    for (let i = 0; i < pending.length; i += 8) {
      await Promise.all(pending.slice(i, i + 8).map(async (folder) => {
        try { if (this._store.setExists(folder.id, await controller.exists(folder.path!))) changed = true; } catch { /* unknown stays unchecked */ }
      }));
    }
    if (changed && !this._disposed) this._sendConversations();
  }

  /** Switch to the folder a sidebar group stands for. Returns false (after telling the user) when it cannot be opened. */
  private async _openFolderGroup(folderId: string, options: WorkspaceSwitchOptions): Promise<boolean> {
    const folder = this._store.folders().find((candidate) => candidate.id === folderId);
    const controller = this._controller;
    if (!folder || !controller) return false;
    const target = folder.kind === "none" ? null : folder.path;
    if (target === undefined) { void vscode.window.showWarningMessage("OpenCursor: this session's folder is unknown."); return false; }
    if (target !== null && !(await controller.exists(target))) {
      this._store.setExists(folder.id, false);
      this._sendConversations();
      void vscode.window.showWarningMessage("OpenCursor: this folder no longer exists.");
      return false;
    }
    try { await controller.switchTo(target, options); return true; }
    catch (error) { void vscode.window.showErrorMessage(`OpenCursor: ${error instanceof Error ? error.message : String(error)}`); return false; }
  }

  /** `newConversation`: a chat in the opened folder, or (with a folder id) in another folder, switching to it first. */
  private async _newConversationIn(folderId: string | undefined, personaId?: string): Promise<void> {
    if (folderId && this._store.foldersEnabled && folderId !== this._store.currentFolderId()) {
      if (personaId) await this._applySessionSetting(undefined, { personaId });
      await this._openFolderGroup(folderId, { newChat: true });
    } else await this._newConversation(personaId);
  }

  /** Folder group header menu. */
  private async _folderAction(folderId: string, action: string): Promise<void> {
    if (action === "newChat") await this._newConversationIn(folderId);
    else if (action === "open") {
      // "No folder" never reopens an old chat: opening it is a new chat there.
      const none = this._store.folders().find((folder) => folder.id === folderId)?.kind === "none";
      if (none) await this._newConversationIn(folderId);
      else if (folderId !== this._store.currentFolderId()) await this._openFolderGroup(folderId, {});
    }
    // "locate" (re-assigning a moved folder) is not implemented: the menu does not offer it, and the sessions stay view-only.
  }

  /** Title matches arrive at once, transcript matches folder by folder (`partial`); a newer search cancels this one. */
  private _searchConversations(data: { query?: unknown; archived?: unknown; requestId?: unknown }): void {
    const seq = ++this._searchSeq;
    void this._store.search(String(data.query ?? ""), { archived: data.archived === true },
      (list, partial, truncated) => this._view?.webview.postMessage({ type: "conversationSearchResults", requestId: data.requestId, list, ...(this._store.foldersEnabled ? { partial, ...(truncated ? { truncated } : {}) } : {}) }),
      () => seq !== this._searchSeq || this._disposed,
    ).catch((error) => logError("sessions.search", error));
  }

  /** A session whose folder is gone or unknown can be read, not run. */
  private async _runnable(id: string): Promise<boolean> {
    if (!this._store.foldersEnabled) return true;
    const folder = this._store.folderOf(id);
    if (folder && !folder.current && folder.kind === "folder" && folder.path && this._controller) {
      try { this._store.setExists(folder.id, await this._controller.exists(folder.path)); } catch { /* keep the previous answer */ }
    }
    const reason = this._store.unrunnableReason(id);
    if (!reason) return true;
    this._view?.webview.postMessage({ type: "error", convId: id, message: reason });
    return false;
  }

  /** Copies a conversation and opens the copy; with a turn index the copy ends at that message ("fork from here"). */
  private async _forkConversation(id: string, turnIndex?: number): Promise<void> {
    if (this._sessions.get(id)) throw new Error("Wait for the active run to finish before forking its conversation.");
    const fork = await this._store.fork(id);
    if (typeof turnIndex === "number" && Number.isInteger(turnIndex) && turnIndex >= 0) await this._truncateConversation(fork.id, turnIndex + 1);
    await this._selectConversation(fork.id);
  }

  private _unwatchBackground() {
    if (this._outputWatch) clearInterval(this._outputWatch.timer);
    this._outputWatch = undefined;
  }

  /** Streams one background command's output to the task list while it is open (the newest output, bounded). */
  private _watchBackground(convId: string | undefined, id: string) {
    this._unwatchBackground();
    const shell = () => { const sh = bgShells.get(id); return sh && sh.ownerKey === convId ? sh : undefined; };
    if (!convId || !shell()) return;
    let sent = -1;
    const push = () => {
      const sh = shell();
      if (!sh) { this._unwatchBackground(); this._view?.webview.postMessage({ type: "backgroundOutput", convId, id, text: "", done: true }); return; }
      const size = sh.outputChars ?? sh.output.length;
      if (size !== sent || sh.done) {
        sent = size;
        // eslint-disable-next-line no-control-regex
        const text = sh.output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n").slice(-20_000);
        this._view?.webview.postMessage({ type: "backgroundOutput", convId, id, text, done: sh.done });
      }
      if (sh.done) this._unwatchBackground();
    };
    this._outputWatch = { id, timer: setInterval(push, 500) };
    push();
  }

  private _sendWorkflowState() {
    const conversations = this._store.listMetadata();
    this._view?.webview.postMessage({ type: "workflowState",
      queues: Object.fromEntries(conversations.map((c) => [c.id, (c.queue ?? []).filter((item, index) => {
        const live = this._sessions.get(c.id);
        const head = live?.settled ? (c.queue ?? []).findIndex(entry => entry.status !== "running") : 0;
        // A worker starting an idle conversation is already sending its head request.
        return !(index === head && item.status === "queued" && this._queueWorkers.has(c.id)
          && (!live || live.settled) && !this._queuePaused.has(c.id) && !this._queueActions.has(c.id));
      })])),
      steeringQueues: Object.fromEntries(conversations.map(c => [c.id, c.steeringQueue ?? []])),
      // Conversations whose agent has answered and is only waiting for background work.
      parked: conversations.filter(c => { const live = this._sessions.get(c.id); return !!live?.parked && !live.settled; }).map(c => c.id),
      // Background commands still running, per conversation.
      background: Object.fromEntries(conversations.map(c => [c.id, detachedShells(c.id).map(sh => ({ id: sh.id, title: sh.description || sh.command, command: sh.command, startedAt: sh.startedAt }))]).filter(([, jobs]) => (jobs as unknown[]).length)),
      // Every command whose process is still alive, so a tool call's one-time "still running" snapshot can be told apart from a live process.
      liveShells: Object.fromEntries(conversations.map(c => [c.id, liveShellIds(c.id)]).filter(([, ids]) => (ids as string[]).length)),
      goals: Object.fromEntries(conversations.filter((c) => c.goal).map((c) => [c.id, c.goal])),
    });
  }

  private async _submitMessage(data: { convId?: string | null; text: string; attachments?: Attachment[]; model?: string; mode?: Mode; requestId?: string }) {
    await this._workflowReady;
    // A send racing a folder switch lands in the folder that switch ends in.
    await this._activating.catch(() => {});
    if (this._disposed) return;
    if (!data.text?.trim() && !data.attachments?.length) return;
    let id = data.convId === undefined ? this._activeId : data.convId ?? undefined;
    if (id && !(await this._store.ensure(id))) return;
    if (id && !(await this._runnable(id))) return;
    const created = !id;
    if (!id) {
      this._pendingNewConversation ??= this._store.create(this._resolve(undefined).personaId).then((conversation) => conversation.id);
      id = await this._pendingNewConversation;
      this._activeId = id;
      await this._store.setActiveId(id);
    }
    if (this._deleting.has(id) || !this._store.has(id)) return;
    const resolved = this._resolve(id, true);
    // The first message freezes the composer settings of the session; the model and mode sent with it are authoritative.
    await this._snapshotComposer(id, { model: data.model, mode: data.mode });
    const item: QueuedMessage = { id: data.requestId || randomUUID(), text: data.text, attachments: data.attachments,
      model: data.model ?? resolved.model, mode: data.mode ?? resolved.mode, createdAt: Date.now(), status: "queued" };
    const enqueued = await this._store.enqueue(id, item);
    this._view?.webview.postMessage({ type: "requestAccepted", requestId: item.id, convId: id, created });
    this._sendConversations();
    if (enqueued && !this._queueActions.has(id)) {
      this._queuePaused.delete(id);
      void this._drainQueue(id);
    }
    this._sendWorkflowState();
    if (enqueued) this._steerIntoParkedRun(id);
  }

  /**
   * A run that has answered and only waits for background work takes the user's next messages at once, as updates to
   * that run, instead of leaving them queued until the background work ends. Messages with attachments stay queued.
   */
  private _steerIntoParkedRun(id: string): void {
    const live = this._sessions.get(id);
    if (!live?.parked || live.settled || live.abort.signal.aborted || this._queuePaused.has(id)) return;
    for (const item of this._store.getMetadata(id)?.queue ?? []) {
      if (item.status !== "queued" || item.notification || item.attachments?.length || !item.text.trim() || (item.text.startsWith("/") && parseSlashInvocation(item.text))) continue; // slash commands run as their own request
      void this._queueAction(id, item.id, "steer").catch((error) => logError("queue.steer-parked", error, { conversationId: id }));
    }
  }

  /**
   * Deliver an event to a conversation: a background command exited, another conversation wrote. A working (or parked)
   * run receives it at its next step; an idle conversation starts a turn for it, through the same queue as a sent message.
   */
  private async _notifyConversation(id: string, note: RunNotification): Promise<boolean> {
    await this._workflowReady;
    if (this._disposed || this._deleting.has(id) || !(await this._store.ensure(id)) || this._store.getMetadata(id)?.archivedAt) return false;
    const live = this._sessions.get(id);
    if (live && !live.settled && !live.abort.signal.aborted) {
      live.inbox.push(note);
      for (const wake of [...live.wakers]) wake();
      return true;
    }
    const streak = this._notificationStreak.get(id) ?? 0;
    if (streak >= MAX_NOTIFICATION_TURNS) {
      // A command that restarts itself or two agents answering each other: wait for the user instead of looping unattended.
      this._notificationStreak.set(id, streak + 1);
      if (streak === MAX_NOTIFICATION_TURNS) void vscode.window.showWarningMessage(`OpenCursor: "${this._store.getMetadata(id)?.title || "A conversation"}" received ${MAX_NOTIFICATION_TURNS} automatic notifications in a row without your input. Further ones are held back until you write to it.`);
      return false;
    }
    const resolved = this._resolve(id, true);
    const item: QueuedMessage = { id: randomUUID(), text: note.text, notification: note.source, model: resolved.model, mode: resolved.mode, createdAt: Date.now(), status: "queued" };
    const enqueued = await this._store.enqueue(id, item);
    // A conversation the user stopped stays stopped: the event waits in its queue until they resume.
    if (enqueued && !this._queueActions.has(id) && !this._queuePaused.has(id)) void this._drainQueue(id);
    this._sendWorkflowState();
    return enqueued;
  }

  /** ListConversations / SendConversationMessage for the run of conversation `from`. */
  private async _conversationControl(from: string, request: { action: "list" } | { action: "send"; id: string; message: string }): Promise<string> {
    const others = this._store.listMetadata().filter(c => c.id !== from && !c.archivedAt);
    if (request.action === "list") {
      if (!others.length) return "There are no other conversations.";
      return JSON.stringify(others.slice(0, 100).map(c => {
        const live = this._sessions.get(c.id);
        return { id: c.id, title: c.title, folder: this._store.folderOf(c.id)?.path, status: live && !live.settled ? (live.parked ? "waiting on background work" : "working") : "idle", updatedAt: new Date(c.updatedAt).toISOString() };
      }));
    }
    const target = others.find(c => c.id === request.id);
    if (!target) return "error: unknown conversation ID. Call ListConversations for the valid IDs.";
    // Two agents answering each other could go on forever: cap how often one conversation may write to others.
    const now = Date.now();
    const sent = (this._conversationSends.get(from) ?? []).filter(at => now - at < 3_600_000);
    if (sent.length >= 30) return "error: this conversation has sent 30 messages to other conversations in the last hour. Stop and report to the user instead.";
    this._conversationSends.set(from, [...sent, now]);
    const sender = this._store.getMetadata(from)?.title || "another conversation";
    const delivered = await this._notifyConversation(target.id, {
      source: `Message from ${sender}`,
      text: `Message from the conversation "${sender}" (ID ${from}). To answer, use SendConversationMessage with that ID.\n\n${request.message}`,
    });
    if (!delivered) return "error: that conversation cannot receive messages right now (archived, deleted, or its queue could not be saved).";
    const live = this._sessions.get(target.id);
    return `Message delivered to "${target.title}". ${live && !live.settled ? "Its agent is working and will read it at its next step." : this._queuePaused.has(target.id) ? "That conversation is stopped; it reads the message when the user resumes it." : "Its agent is starting a turn to handle it."} A reply, if any, arrives here automatically; do not wait or poll for it.`;
  }
  private readonly _conversationSends = new Map<string, number[]>();
  /** Turns started by automatic notifications since the user last wrote, per conversation: bounds self-sustaining loops. */
  private readonly _notificationStreak = new Map<string, number>();
  /** Background subagents that outlived the run that started them, by conversation. */
  private readonly _detached = new Map<string, { state: ContextState; sessions: Set<RunSession>; agents: Map<string, DetachedAgent> }>();
  /** Events of detached subagents, applied to the conversation's transcript while no run owns it. */
  private readonly _side = new Map<string, { pending: Map<string, AgentEvent>; timer?: ReturnType<typeof setTimeout>; turns?: Turn[]; persist?: ReturnType<typeof setTimeout> }>();

  /** The run sessions whose approvals, questions and subagent aborts are still reachable: live ones and those a detached subagent still belongs to. */
  private *_everySession(): Iterable<[string, RunSession]> {
    for (const entry of this._sessions) yield entry;
    for (const [id, detached] of this._detached) for (const session of detached.sessions) if (this._sessions.get(id) !== session) yield [id, session];
  }

  /** What a run needs to leave background subagents working after it ends, and to find the ones earlier runs left. */
  private _detachHost(convId: string, session: RunSession, state: ContextState): DetachHost {
    return {
      alive: () => [...(this._detached.get(convId)?.agents.values() ?? [])],
      adopt: (agents) => {
        const entry = this._detached.get(convId) ?? { state, sessions: new Set<RunSession>(), agents: new Map<string, DetachedAgent>() };
        entry.state = state;
        entry.sessions.add(session);
        this._detached.set(convId, entry);
        for (const agent of agents) {
          entry.agents.set(agent.id, agent);
          void agent.promise.then(async (report) => {
            // Stopped with the conversation (deleted, reverted, app closing): nothing left to report to.
            if (this._detached.get(convId) !== entry || entry.agents.get(agent.id) !== agent) return;
            entry.agents.delete(agent.id);
            await this._flushSide(convId);
            if (!entry.agents.size) this._detached.delete(convId);
            if (!this._sessions.has(convId) && this._store.has(convId)) await this._store.update(convId, { contextState: entry.state });
            this._sendWorkflowState();
            if (agent.abort.signal.aborted) return;
            await this._notifyConversation(convId, {
              source: "Subagent finished: " + agent.title,
              text: "The background subagent \"" + agent.title + "\" (task " + agent.id + ") finished. Its report:\n\n" + report,
            });
          }).catch((error) => logError("background.detached", error, { conversationId: convId }));
        }
        this._sendWorkflowState();
      },
      message: (note) => {
        void this._notifyConversation(convId, {
          source: "Message from " + note.title,
          text: "Message from collaborator " + note.title + " (" + note.id + "), which is still working. If it needs an answer, reply with SendAgentMessage.\n\n" + note.text,
        }).catch((error) => logError("background.detached", error, { conversationId: convId }));
      },
    };
  }

  /** Stop the detached subagents of one conversation, or of all of them. */
  private _stopDetached(convId?: string): Promise<unknown>[] {
    const exits: Promise<unknown>[] = [];
    for (const [id, entry] of [...this._detached]) {
      if (convId && id !== convId) continue;
      this._detached.delete(id);
      for (const agent of entry.agents.values()) { try { agent.abort.abort(); } catch { /* already stopped */ } exits.push(agent.promise.catch(() => undefined)); }
    }
    // What these children had buffered belongs to a transcript that is being replaced or deleted: never write it back.
    for (const [id, buffer] of [...this._side]) {
      if (convId && id !== convId) continue;
      if (buffer.timer) clearTimeout(buffer.timer);
      if (buffer.persist) clearTimeout(buffer.persist);
      this._side.delete(id);
    }
    return exits;
  }

  /** The conversation is rolled back even when some files could not be: say which ones. */
  private _warnUnreverted(result: { failed: { path: string; error: string }[] }): void {
    if (!result.failed.length) return;
    void vscode.window.showWarningMessage(`OpenCursor: ${result.failed.length} file${result.failed.length === 1 ? "" : "s"} could not be reverted: ${result.failed.slice(0, 3).map(item => item.path).join(", ")}${result.failed.length > 3 ? ", …" : ""}`);
  }

  /** Deny every question and approval a session is still waiting on. */
  private _denyWaiting(session: RunSession): void {
    for (const [qid, resolve] of [...session.pendingQuestions]) {
      session.pendingQuestions.delete(qid);
      try { resolve({}); } catch { /* ignore */ }
    }
    for (const p of [...session.pendingApprovals.values()]) {
      try { p.resolve(false); } catch { /* ignore */ }
    }
  }

  /** Tell the model, without waking it, that work it was promised a report for will not report (stopped by the user). */
  private async _recordLostWork(convId: string, text: string): Promise<void> {
    const live = this._sessions.get(convId);
    if (live && !live.settled && !live.abort.signal.aborted) {
      live.inbox.push({ source: "Background work stopped", text });
      for (const wake of [...live.wakers]) wake();
      return;
    }
    const conversation = this._store.peek(convId);
    if (conversation && !this._deleting.has(convId)) await this._store.update(convId, { steps: [...conversation.steps, { kind: "user", text, synthetic: true }] });
  }

  /** A collaborator of a conversation, with whether it is working right now (live run or detached from an ended one). */
  private _findCollaborator(convId: string, agentId: string): { agent: Collaborator; alive: boolean } | undefined {
    const live = this._sessions.get(convId);
    const detached = this._detached.get(convId);
    for (const state of [live?.contextState, detached?.state]) {
      const agent = state?.agents?.find(item => item.id === agentId);
      if (agent) return { agent, alive: agent.status === "running" && (!!detached?.agents.has(agentId) || (!!live && !live.settled && !live.abort.signal.aborted)) };
    }
    return undefined;
  }

  /** The user writes to a working subagent from its tab: it reads the message at its next step, like one from an agent. */
  private async _messageSubagent(convId: string | undefined, callId: string, agentId: string, text: string): Promise<void> {
    const body = text.trim().slice(0, MAX_SUBAGENT_MESSAGE);
    if (!convId || !callId || !body) return;
    const found = this._findCollaborator(convId, agentId);
    if (!found?.alive) {
      void vscode.window.showWarningMessage("OpenCursor: This subagent is no longer running.");
      return;
    }
    found.agent.mailbox.push(`Message from the user: ${body}`);
    found.agent.updatedAt = Date.now();
    this._sideEvent(convId, { type: "subagent-event", callId, event: { type: "user-steering", text: body } } as AgentEvent);
  }

  /** The Resume button of an interrupted subagent: the agent is asked to continue it with Task resume=<id>. */
  private async _resumeSubagent(convId: string | undefined, agentId: string): Promise<void> {
    if (!convId || !agentId) return;
    await this._flushSide(convId);
    const conversation = this._store.peek(convId);
    const agent = this._sessions.get(convId)?.contextState.agents?.find(item => item.id === agentId) ?? conversation?.contextState?.agents?.find(item => item.id === agentId);
    if (!agent || agent.status === "running") return;
    // The user clicked Resume, so this is their request: a real message, not an automatic notification the model treats as untrusted data.
    const text = `Resume the interrupted subagent "${agent.title}" (task ${agent.id}): call Task with resume="${agent.id}", run_in_background=true and a short prompt asking it to continue where it stopped.`;
    // A second click while the first request waits would run it twice.
    if (this._store.getMetadata(convId)?.queue?.some(item => item.text === text && (item.status === "queued" || item.status === "running"))) return;
    await this._submitMessage({ convId, text });
  }

  /** The Stop button of one agent of a workflow whose run has ended: its abort handle lives on the run that started it. */
  private _cancelWorkflowAgent(callId: string): boolean {
    if (!workflowAgentParentId(callId)) return false;
    for (const [convId, session] of this._everySession()) {
      if (this._sessions.get(convId) === session) continue; // a live run settles its own cards below
      const abort = session.subagentAborts.get(callId);
      if (!abort) continue;
      try { abort(); } catch { /* already stopped */ }
      this._sideEvent(convId, { type: "subagent-event", callId, event: { type: "run-status", status: "cancelled" } } as AgentEvent);
      return true;
    }
    return false;
  }

  /** The Stop button of a detached subagent's card. Returns whether the call id belonged to one. */
  private _cancelDetached(callId: string): boolean {
    for (const [convId, entry] of this._detached) {
      const agent = entry.agents.get(callId);
      if (!agent) continue;
      try { agent.abort.abort(); } catch { /* already stopped */ }
      this._sideEvent(convId, { type: "subagent-event", callId, event: { type: "run-status", status: "cancelled" } } as AgentEvent);
      // The last child of an ended run is gone: whatever it was waiting on for the user has no one to answer to.
      if (entry.agents.size <= 1) for (const old of entry.sessions) if (this._sessions.get(convId) !== old) this._denyWaiting(old);
      void this._flushSide(convId).then(() => this._recordLostWork(convId, `The user stopped the background subagent "${agent.title}" (task ${agent.id}). It will not report; do not wait for it.`)).catch((error) => logError("background.lost", error, { conversationId: convId }));
      return true;
    }
    return false;
  }

  /** An event of a subagent whose run ended: it still belongs to the transcript it was started in. */
  private _sideEvent(convId: string, event: AgentEvent): void {
    let buffer = this._side.get(convId);
    if (!buffer) { buffer = { pending: new Map() }; this._side.set(convId, buffer); }
    const ev = event as unknown as SharedAgentEvent;
    if (ev.type === "subagent-event" && (ev.event.type === "text-delta" || ev.event.type === "thinking-delta")) {
      const key = ev.callId + ":" + ev.event.type;
      const prev = buffer.pending.get(key) as unknown as Extract<SharedAgentEvent, { type: "subagent-event" }> | undefined;
      if (prev) {
        const text = (prev.event as { text: string }).text + ev.event.text;
        buffer.pending.set(key, { type: "subagent-event", callId: ev.callId, event: { type: ev.event.type, text } } as unknown as AgentEvent);
      } else buffer.pending.set(key, event);
      if (!buffer.timer) buffer.timer = setTimeout(() => this._applyPending(convId), 50);
      return;
    }
    // Discrete events keep their order relative to the streamed text before them.
    this._applySide(convId, [...buffer.pending.values(), event]);
    buffer.pending.clear();
    if (buffer.timer) { clearTimeout(buffer.timer); buffer.timer = undefined; }
  }

  private _applySide(convId: string, events: AgentEvent[]): void {
    const buffer = this._side.get(convId);
    if (!buffer || !events.length) return;
    const live = this._sessions.get(convId);
    if (live) {
      buffer.turns = undefined;
      for (const event of events) live.turns = applyEvent(live.turns, event as unknown as SharedAgentEvent);
      this._schedulePersistTurns(convId, live);
    } else {
      let turns = buffer.turns;
      if (!turns) {
        const conversation = this._store.peek(convId);
        if (!conversation) return;
        turns = conversation.turns;
      }
      for (const event of events) turns = applyEvent(turns, event as unknown as SharedAgentEvent);
      buffer.turns = turns;
      if (!buffer.persist) buffer.persist = setTimeout(() => void this._persistSide(convId), 800);
    }
    for (const event of events) this._postAgentEvent(convId, event);
  }

  /**
   * The conversation on screen gets the whole stream. A running conversation that is not on screen only needs what the tab bar,
   * the token ring and the queue show; its transcript reaches the webview whole (host-owned, live) when the user switches to it
   * (_openConversation -> loadConversation), so streaming every token and tool frame to a view that does not draw it only costs CPU.
   */
  private _postAgentEvent(convId: string, event: AgentEvent): void {
    this._postAttention(convId, event as unknown as SharedAgentEvent);
    if (convId !== this._activeId && !BACKGROUND_EVENTS.has((event as { type: string }).type)) return;
    this._view?.webview.postMessage({ type: "agentEvent", convId, event });
  }

  /** Open AskQuestion calls per conversation, so the list can show which ones wait for an answer. */
  private readonly _openQuestions = new Map<string, Set<string>>();

  /**
   * The conversation list shows what each conversation needs from the user. A conversation that is not on screen does not get its
   * transcript events, so the host tells the list directly: a question opened or closed, or the run ended on a question.
   */
  private _postAttention(convId: string, event: SharedAgentEvent): void {
    const post = (state: "question" | "reply" | null) => this._view?.webview.postMessage({ type: "threadAttention", convId, state });
    if (event.type === "tool-call-started" && (event.name === "AskQuestion" || event.name === "ask_question")) {
      let open = this._openQuestions.get(convId);
      if (!open) this._openQuestions.set(convId, open = new Set());
      open.add(event.callId);
      post("question");
    } else if (event.type === "tool-call-completed") {
      const open = this._openQuestions.get(convId);
      if (open?.delete(event.callId) && !open.size) { this._openQuestions.delete(convId); post(null); }
    } else if (event.type === "run-status" && event.status !== "running" && event.status !== "background") {
      if (this._openQuestions.delete(convId)) post(null);
      if (event.status !== "finished") return;
      const turns = this._sessions.get(convId)?.turns ?? [];
      const last = turns[turns.length - 1];
      const text = last && last.role === "assistant" ? [...last.blocks].reverse().find((block) => block.kind === "text" && block.text.trim()) : undefined;
      if (text && text.kind === "text" && replyNeeded(text.text)) post("reply");
    }
  }

  private async _persistSide(convId: string): Promise<void> {
    const buffer = this._side.get(convId);
    if (!buffer) return;
    if (buffer.persist) { clearTimeout(buffer.persist); buffer.persist = undefined; }
    const turns = buffer.turns;
    buffer.turns = undefined;
    // A run that started meanwhile owns the transcript and saves it itself.
    try {
      if (turns && !this._sessions.has(convId) && this._store.has(convId)) await this._store.update(convId, { turns: turnsForStorage(turns) });
    } finally {
      // Nothing is waiting any more: do not keep an entry per conversation that ever had a detached subagent.
      const after = this._side.get(convId);
      if (after === buffer && !after.pending.size && !after.timer && !after.persist && !after.turns) this._side.delete(convId);
    }
  }

  /** Apply the coalesced events now, without saving. */
  private _applyPending(convId: string): void {
    const buffer = this._side.get(convId);
    if (!buffer) return;
    if (buffer.timer) { clearTimeout(buffer.timer); buffer.timer = undefined; }
    const events = [...buffer.pending.values()];
    buffer.pending.clear();
    this._applySide(convId, events);
  }

  /** Apply what is buffered and save it, e.g. before a run starts from the stored transcript. */
  private async _flushSide(convId: string): Promise<void> {
    for (let round = 0; round < 5; round++) {
      const buffer = this._side.get(convId);
      if (!buffer) return;
      this._applyPending(convId);
      await this._persistSide(convId);
      // An event may have arrived while the save was in flight: take it too, so the run that follows starts from everything.
      const after = this._side.get(convId);
      if (!after || (!after.pending.size && !after.turns)) return;
    }
  }

  private _drainQueue(id: string): Promise<void> {
    const current = this._queueWorkers.get(id);
    if (current) return current;
    // Start on a microtask only after the lock is installed.
    const worker = Promise.resolve().then(async () => {
      while (!this._disposed && !this._queuePaused.has(id) && !this._queueActions.has(id) && !this._deleting.has(id)) {
        const conversation = this._store.getMetadata(id);
        if (!conversation || conversation.archivedAt) break;
        const next = conversation.queue?.[0];
        // Unknown interrupted execution is never automatically replayed.
        if (!next || next.status !== "queued") break;
        const live = this._sessions.get(id);
        if (live) { await live.done; continue; }
        await this._store.updateQueue(id, (queue) => queue.map((item) => item.id === next.id ? { ...item, status: "running", startedAt: Date.now(), error: undefined } : item));
        // Queue controls can arrive while the durable running claim is flushing.
        if (this._disposed || this._queuePaused.has(id) || this._queueActions.has(id)) {
          await this._store.updateQueue(id, queue => queue.map(item => item.id === next.id && item.status === "running" ? { ...item, status: "queued", startedAt: undefined } : item));
          break;
        }
        if (!this._store.getMetadata(id)?.queue?.some(item => item.id === next.id && item.status === "running")) continue;
        this._sendWorkflowState();
        let result: string | undefined;
        let failure: string | undefined;
        try {
          const prompt = next.resume ? `Continue this interrupted request. First reconcile the current files and conversation with work already completed. Do not blindly repeat commands or external side effects. Complete only the remaining work.\n\nOriginal request:\n${next.text}` : next.text;
          result = await this._handleMessage(prompt, next.attachments, { convId: id, model: next.model, mode: next.mode, runId: next.id, notification: next.notification });
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
          logError("queue.run", error, { conversationId: id });
        }
        // Send now deliberately retires the old request before aborting it.
        // Its cancellation must not manufacture a recovery entry or pause the replacement.
        if (!this._store.getMetadata(id)?.queue?.some(item => item.id === next.id)) {
          this._sendWorkflowState();
          continue;
        }
        if (result === "finished") {
          // Persist completion and queue removal together; duplicate client delivery
          // cannot resurrect a completed request after the webview reconnects.
          const latest = this._store.peek(id);
          if (latest) await this._store.update(id, { queue: (latest.queue ?? []).filter((item) => item.id !== next.id),
            runEvents: capRunEvents([...latest.runEvents ?? [], { runId: next.id, type: "queue.finished", at: Date.now() }]) });
        } else {
          await this._store.updateQueue(id, (queue) => queue.map((item) => item.id === next.id ? { ...item, status: result === "cancelled" ? "interrupted" : "failed", error: failure ?? (result === "cancelled" ? "Request stopped. Resume to continue remaining work." : "Request did not finish. Check the conversation before retrying.") } : item));
          this._queuePaused.add(id);
        }
        this._sendWorkflowState();
      }
    }).catch((error) => {
      this._queuePaused.add(id);
      logError("queue.persistence", error, { conversationId: id });
      this._view?.webview.postMessage({ type: "error", convId: id, message: "Unable to save the request queue. Execution was stopped to preserve recovery state." });
    }).finally(() => {
      this._queueWorkers.delete(id);
      this._noteIdle();
      // A request may arrive while the previous worker's last disk flush settles.
      const conversation = this._store.getMetadata(id);
      if (!this._disposed && !this._queuePaused.has(id) && !this._queueActions.has(id) && !this._deleting.has(id) && !conversation?.archivedAt && conversation?.queue?.[0]?.status === "queued") void this._drainQueue(id);
    });
    this._queueWorkers.set(id, worker);
    return worker;
  }

  private _queueAction(id: string, requestId: string, action: "remove" | "run" | "steer" | "up" | "down" | "edit"): Promise<void> {
    const previous = this._queueActions.get(id);
    const ready = previous ? previous.catch(() => {}) : this._workflowReady;
    const actionWork = ready.then(() => this._applyQueueAction(id, requestId, action)).finally(() => {
      if (action === "steer") {
        this._sendWorkflowState();
        this._view?.webview.postMessage({ type: "queueSteeringResult", convId: id, requestId,
          accepted: !!this._store.getMetadata(id)?.steeringQueue?.some(item => item.id === requestId) });
      }
    });
    this._queueActions.set(id, actionWork);
    return actionWork.finally(() => {
      if (this._queueActions.get(id) !== actionWork) return;
      this._queueActions.delete(id);
      if (!this._disposed && !this._queuePaused.has(id)) void this._drainQueue(id);
    });
  }

  /** A deliberate Stop retires the active request while preserving unsent follow-ups. */
  private _stopRun(id: string): Promise<void> {
    this._queuePaused.add(id);
    const previous = this._queueActions.get(id);
    const ready = previous ? previous.catch(() => {}) : this._workflowReady;
    const stopping = ready.then(async () => {
      this._queuePaused.add(id);
      const session = this._sessions.get(id);
      const conversation = this._store.peek(id);
      const retired = conversation?.queue?.filter(item => item.status === "running") ?? [];
      // update() changes the in-memory queue synchronously, before abort cleanup
      // can classify this request as an unexpected interruption.
      const saved = retired.length && conversation ? this._store.update(id, {
        queue: (conversation.queue ?? []).filter(item => item.status !== "running"),
        runEvents: capRunEvents([...conversation.runEvents ?? [], ...retired.map(item => ({ runId: item.id, type: "queue.cancelled", at: Date.now() }))]),
      }) : Promise.resolve();
      this._cancelSession(id);
      await saved;
      this._sendWorkflowState();
      await session?.done;
      await this._queueWorkers.get(id);
    });
    this._queueActions.set(id, stopping);
    return stopping.finally(() => {
      if (this._queueActions.get(id) === stopping) this._queueActions.delete(id);
    });
  }

  private async _applyQueueAction(id: string, requestId: string, action: "remove" | "run" | "steer" | "up" | "down" | "edit") {
    if (this._disposed || this._deleting.has(id)) return;
    const item = this._store.getMetadata(id)?.queue?.find((q) => q.id === requestId);
    if (!item) return;
    if (action === "edit") {
      if (item.status === "running") throw new Error("This request has already started. Stop it before editing.");
      const text = item.status === "queued" ? item.text : `Reconcile any already completed work before continuing this interrupted request:\n\n${item.text}`;
      const draft = { text, attachments: item.attachments ?? [] };
      const workspace = this._store.getWorkspaceState();
      const key = this.featureStore.get().perTabDrafts ? id : "\u0000shared";
      // Save the draft before removing its source. If the host stops between the
      // writes, recovery retains both instead of losing the user's request.
      await this._store.setWorkspaceState({ drafts: { ...workspace.drafts, [key]: draft } });
      await this._store.updateQueue(id, (queue) => queue.filter((entry) => entry.id !== requestId));
      this._view?.webview.postMessage({ type: "queueDraft", convId: id, draft });
    } else if (action === "run") {
      if (item.status === "running") return;
      this._queuePaused.add(id);
      const current = this._sessions.get(id);
      const snapshot = this._store.peek(id)!;
      const replaced = snapshot.queue?.find(entry => entry.status === "running" && entry.id !== requestId);
      if (replaced || current) {
        const retired = [...replaced ? [replaced] : [], ...snapshot.steeringQueue ?? []];
        // Save the deliberate replacement before aborting: a restart must not
        // offer to replay an action the user explicitly superseded.
        await this._store.update(id, { queue: [
          { ...item, status: "queued", resume: item.status !== "queued" || item.resume, error: undefined },
          ...(snapshot.queue ?? []).filter(entry => entry.id !== replaced?.id && entry.id !== requestId),
        ], steering: [], steeringQueue: [],
          runEvents: capRunEvents([...snapshot.runEvents ?? [], ...retired.map(entry => ({ runId: entry.id, type: "queue.superseded", at: Date.now() }))]) });
      }
      if (current && this._sessions.get(id) === current) { this._cancelSession(id); await current.done; }
      await this._queueWorkers.get(id);
      await this._store.updateQueue(id, (queue) => {
        const selected = queue.find((q) => q.id === requestId);
        if (!selected) return queue;
        return [{ ...selected, status: "queued", resume: selected.status !== "queued" || selected.resume, error: undefined }, ...queue.filter((q) => q.id !== requestId)];
      });
      this._queuePaused.delete(id);
    } else if (action === "steer") {
      if (item.status !== "queued") return;
      if (item.attachments?.length) throw new Error("Steering supports text messages. Use Send now for attached files.");
      await this._acceptSteering(id, item, true);
    } else {
      if (item.status === "running") throw new Error("Stop this request before changing its queue entry.");
      await this._store.updateQueue(id, (queue) => {
        if (action === "remove") return queue.filter((q) => q.id !== requestId);
        const index = queue.findIndex((q) => q.id === requestId);
        const other = index + (action === "up" ? -1 : 1);
        if (index >= 0 && other >= 0 && other < queue.length && queue[other].status !== "running") [queue[index], queue[other]] = [queue[other], queue[index]];
        return queue;
      });
    }
    this._sendWorkflowState();
  }

  private async _steerMessage(id: string, text: string) {
    if (!text?.trim()) return;
    await this._workflowReady;
    await this._acceptSteering(id, { id: randomUUID(), text, status: "queued", createdAt: Date.now(), model: this._resolve(id, true).model, mode: this._modeFor(id) });
  }

  private async _acceptSteering(id: string, item: QueuedMessage, fromQueue = false) {
    const live = this._sessions.get(id);
    const conversation = this._store.peek(id);
    if (!conversation || this._disposed || this._deleting.has(id)) return;
    if (!live || live.settled || live.abort.signal.aborted || this._queuePaused.has(id)) {
      // If completion won the race, the original queued request stays intact.
      if (!fromQueue) await this._submitMessage({ convId: id, ...item, requestId: item.id });
      return;
    }
    if (conversation.steeringQueue?.some(entry => entry.id === item.id)) return;
    await this._store.update(id, {
      queue: fromQueue ? (conversation.queue ?? []).filter(entry => entry.id !== item.id) : conversation.queue,
      steeringQueue: [...conversation.steeringQueue ?? [], item],
      runEvents: capRunEvents([...conversation.runEvents ?? [], { runId: item.id, type: "queue.steered", at: Date.now(), data: { text: item.text } }]),
    });
    if (this._sessions.get(id) !== live || live.settled || live.abort.signal.aborted) {
      await this._restorePendingSteering(id);
      if (!this._queuePaused.has(id)) void this._drainQueue(id);
      return;
    }
    // A run parked on background work wakes for the user.
    for (const wake of [...live.wakers]) wake();
    this._view?.webview.postMessage({ type: "steeringAccepted", convId: id });
  }

  /** Undelivered guidance remains an ordinary queued message after a run ends. */
  private async _restorePendingSteering(id: string) {
    const conversation = this._store.getMetadata(id);
    if (!conversation?.steeringQueue?.length) return;
    const queue = conversation.queue ?? [];
    const ids = new Set(queue.map(item => item.id));
    await this._store.update(id, { steeringQueue: [], queue: [...queue, ...conversation.steeringQueue.filter(item => !ids.has(item.id)).map(item => ({ ...item, status: "queued" as const, error: undefined }))] });
    this._sendWorkflowState();
  }

  private async _setGoal(id: string | undefined, objective: string, tokenBudget?: number) {
    if (!objective?.trim()) throw new Error("Enter an objective for the goal.");
    if (tokenBudget !== undefined && (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0)) throw new Error("Token budget must be a positive whole number.");
    if (!id) {
      const conversation = await this._store.create(this._resolve(undefined).personaId);
      id = conversation.id;
      await this._selectConversation(id);
    }
    const existing = this._store.getMetadata(id)?.goal;
    if (this._sessions.has(id)) throw new Error("Wait for the active run to finish before starting a new goal.");
    if (existing && existing.status !== "complete") throw new Error("Complete the existing goal before replacing its objective.");
    await this._store.update(id, { goal: { objective: objective.trim(), status: "active", tokenBudget, tokensUsed: 0, updatedAt: Date.now() } });
    this._sendWorkflowState();
    await this._submitMessage({ convId: id, text: objective.trim() });
  }

  private async _setGoalStatus(id: string, status: GoalStatus) {
    if (!["active", "paused", "blocked", "budgetLimited", "complete"].includes(status)) throw new Error("Invalid goal status.");
    const goal = this._store.getMetadata(id)?.goal;
    if (!goal) return;
    if (status === "active" && goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget) throw new Error("This goal has reached its token budget.");
    await this._store.update(id, { goal: { ...goal, status, updatedAt: Date.now() } });
    if (status !== "active") { this._queuePaused.add(id); this._cancelSession(id); }
    this._sendWorkflowState();
    if (status === "active" && goal.status !== "active") {
      const next = this._store.getMetadata(id)?.queue?.[0];
      if (next) await this._queueAction(id, next.id, "run");
      else await this._submitMessage({ convId: id, text: `Resume the goal: ${goal.objective}. Inspect the current task state and complete the remaining work.` });
    }
  }

  /** Custom slash commands visible to the active conversation. Workspace ones need a trusted workspace. */
  private _slashCommands() {
    return loadSlashCommands({ workspaceRoot: findWorkspaceRoot(), trusted: vscode.workspace.isTrusted === true }).catch(() => []);
  }

  public async startReview(target?: ReviewTarget): Promise<void> {
    const workspaceRoot = this._activeId ? this._store.getMetadata(this._activeId)?.workspaceRoot : undefined;
    if (!target) {
      const selection = await vscode.window.showQuickPick([
        { label: "Uncommitted changes", value: "uncommitted" }, { label: "Compare with a branch", value: "baseBranch" },
        { label: "Review a commit", value: "commit" }, { label: "Custom review", value: "custom" },
      ], { placeHolder: "Choose the scope of the code review" });
      if (!selection) return;
      if (selection.value === "uncommitted") target = { type: "uncommitted" };
      else {
        const value = await vscode.window.showInputBox({ prompt: selection.value === "baseBranch" ? "Base branch" : selection.value === "commit" ? "Commit hash or reference" : "Review instructions" });
        if (!value?.trim()) return;
        target = selection.value === "baseBranch" ? { type: "baseBranch", branch: value.trim() } : selection.value === "commit" ? { type: "commit", commit: value.trim() } : { type: "custom", instructions: value.trim() };
      }
    }
    if (!["uncommitted", "baseBranch", "commit", "custom"].includes(target.type)) throw new Error("Invalid review target.");
    const conversation = await this._store.create();
    await this._store.update(conversation.id, { title: "Code review", reviewTarget: target, workspaceRoot });
    await vscode.commands.executeCommand("ocursor.chatView.focus");
    await this._selectConversation(conversation.id);
    await this._submitMessage({ convId: conversation.id, text: reviewInstructions(target), mode: "ask" });
  }

  public async implementTodo(uri?: vscode.Uri, line?: number): Promise<void> {
    // From the command palette there are no CodeLens arguments: use the cursor.
    if (!uri || typeof line !== "number") {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== "file") {
        void vscode.window.showInformationMessage("OpenCursor: place the cursor on a TODO comment, or use the \"Implement with OpenCursor\" CodeLens.");
        return;
      }
      uri = editor.document.uri;
      line = editor.selection.active.line;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    if (line < 0 || line >= document.lineCount) return;
    const text = document.lineAt(line).text.trim();
    await this.newChat();
    await this._submitMessage({ text: `Implement the TODO at ${vscode.workspace.asRelativePath(uri, false)}:${line + 1}:\n${text}\n\nInspect the surrounding code and relevant tests before editing, and verify the change.`, mode: "agent" });
  }

  /**
   * Convert pasted text into a @code mention when it matches an open project file.
   * Only scans open documents, not the whole workspace on disk.
   */
  private _resolvePastedCode(text: string): HostMentionItem | undefined {
    const needle = text.replace(/\r\n/g, "\n").trim();
    // Too short to be a meaningful code reference.
    if (needle.length < 8 || !needle.includes("\n") && needle.length < 24) return undefined;
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== "file" || doc.isUntitled) continue;
      const idx = doc.getText().replace(/\r\n/g, "\n").indexOf(needle);
      if (idx === -1) continue;
      const rel = vscode.workspace.asRelativePath(doc.uri, false);
      // Outside the workspace (asRelativePath returns the full path unchanged).
      if (rel === doc.uri.fsPath) continue;
      const before = doc.getText().replace(/\r\n/g, "\n").slice(0, idx);
      const start = before.split("\n").length;
      const end = start + needle.split("\n").length - 1;
      return {
        kind: "code",
        path: `${rel}:${start}-${end}`,
        name: `${rel.split("/").pop()}:${start}-${end}`,
        detail: rel,
      };
    }
    return undefined;
  }

  /** Ctrl+L: insert the current editor selection as a @code mention in the composer. */
  public addSelectionToChat() {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const sel = ed.selection;
    const rel = vscode.workspace.asRelativePath(ed.document.uri, false);
    // Empty selection → mention the whole file.
    const mention: HostMentionItem = sel.isEmpty
      ? { kind: "file", path: rel, name: rel.split("/").pop() || rel }
      : {
          kind: "code",
          path: `${rel}:${sel.start.line + 1}-${sel.end.line + 1}`,
          name: `${rel.split("/").pop()}:${sel.start.line + 1}-${sel.end.line + 1}`,
          detail: rel,
        };
    // A freshly created webview cannot receive messages until it reports ready.
    if (this._view && this._webviewReady) void this._view.webview.postMessage({ type: "insertMention", mention });
    else this._pendingMentions.push(mention);
    void vscode.commands.executeCommand("ocursor.chatView.focus");
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;
    this._webviewReady = false;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: webviewResourceRoots(this.context.extensionUri),
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    // Keep the webview's pending-changes bar in sync with the store.
    const sub = pendingChanges.onChange(() => this._sendPendingChanges());
    // Live-refresh personas / provider availability when settings change.
    const cfgSub = this.featureStore.onDidChange(() => {
      // Skill/plugin/MCP toggles in Settings must reach the @ menu without waiting out its short cache.
      invalidateMentionCaches();
      // The defaults for new chats ARE the Settings values, so a Settings change reaches the unsent composer through this refresh.
      this._sendConfigState();
      this._sendSessionState();
      // The registry refetches on provider/key changes; everything else (enabled models, options, UI prefs)
      // re-renders from the current results.
      this._publishFetched(this._fetchedCache || []);
      this._reevaluatePendingApprovals();
    });
    // Accounts connecting/disconnecting change which listed models are usable; the registry refetches on its own.
    const oauthSub = oauth.onOAuthStatus(() => {
      this._sendConfigState();
      this._publishFetched(this._fetchedCache || []);
    });
    // Re-resolve file icons when the user switches icon themes.
    const iconSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("workbench.iconTheme")) invalidateFileIconCache();
    });
    webviewView.onDidDispose(() => {
      if (this._view === webviewView) { this._view = undefined; this._webviewReady = false; }
      sub();
      cfgSub.dispose();
      oauthSub.dispose();
      iconSub.dispose();
    });

    webviewView.webview.onDidReceiveMessage(async (data) => {
      const conversationId = data.convId ?? this._activeId;
      await withWorkspaceRoot(this._scopeFor(conversationId), async () => {
      try {
      switch (data.type) {
        case "ready":
          await this._sendInitialState();
          this._webviewReady = true;
          for (const mention of this._pendingMentions.splice(0)) this._view?.webview.postMessage({ type: "insertMention", mention });
          break;
        case "sendMessage":
          if (data.fromIndex == null) {
            await this._submitMessage(data);
          } else await this._handleMessage(data.text, data.attachments, {
            convId: data.convId,
            fromIndex: data.fromIndex,
            model: data.model,
            mode: data.mode,
            revertFiles: data.revertFiles,
          });
          break;
        case "updateChatWorkspace":
          await this._store.setWorkspaceState(data.state as Partial<ChatWorkspaceState>);
          break;
        case "queueAction":
          await this._queueAction(data.convId, data.id, data.action);
          break;
        case "steerMessage":
          await this._steerMessage(data.convId, data.text);
          break;
        case "forkConversation":
          await this._forkConversation(data.id, data.turnIndex);
          break;
        case "archiveConversation":
          if (this._sessions.has(data.id)) throw new Error("Stop the active run before archiving this conversation.");
          await this._store.update(data.id, { archivedAt: data.archived === false ? undefined : Date.now() });
          if (this._activeId === data.id && data.archived !== false) await this._newConversation();
          this._sendConversations();
          break;
        case "pinConversation":
          // Pinned state lives in the session metadata (any folder), so it follows the session across restarts and windows.
          // A fresh pin has no manual position yet (it shows first); unpinning forgets it.
          await this._store.update(data.id, { pinnedAt: data.pinned ? Date.now() : undefined, pinOrder: undefined });
          this._sendConversations();
          break;
        case "renameConversation":
          await this._renameConversation(data.id, data.title);
          break;
        case "reorderPinned":
          await this._reorderPinned(data.ids);
          break;
        case "setGroupOrder":
          await this._groupOrder.merge(data.order);
          this._sendConversations();
          break;
        case "searchConversations":
          this._searchConversations(data);
          break;
        case "setGoal":
          await this._setGoal(data.convId, data.objective, data.tokenBudget);
          break;
        case "setGoalStatus":
          await this._setGoalStatus(data.convId, data.status);
          break;
        case "startReview":
          await this.startReview(data.target);
          break;
        case "createWorktreeConversation": {
          const root = findWorkspaceRoot();
          if (!root) throw new Error("Open a folder before creating a worktree conversation.");
          const worktree = await createConversationWorktree(root, path.join(this.context.globalStorageUri.fsPath, "worktrees"), data.title);
          const conversation = await this._store.create();
          await this._store.update(conversation.id, { title: `Worktree: ${worktree.branch}`, workspaceRoot: worktree.path });
          await this._selectConversation(conversation.id);
          break;
        }
        case "continueRun":
          // "Continue" button after hitting the step limit. Optionally flips
          // the global Auto Continue setting first.
          if (data.always) await this.featureStore.set({ autoContinue: true });
          await this._handleMessage("Continue", undefined, { convId: data.convId, model: data.model, mode: data.mode });
          break;
        case "revertToMessage": {
          if (this._activeId && this._store.has(this._activeId)) {
            const convId = this._activeId;
            const session = this._sessions.get(convId);
            if (session) { this._cancelSession(convId); await session.done; }
            // Children that kept running could write files after the revert: stop them first.
            await Promise.race([Promise.allSettled(this._stopDetached(convId)), new Promise(resolve => setTimeout(resolve, 3000))]);
            if (data.revertFiles) this._warnUnreverted(await pendingChanges.rejectAllSettled({ conversationId: convId, fromTurnIndex: data.index }));
            await this._truncateConversation(convId, data.index);
            this._sendConversations();
          }
          break;
        }
        case "browseAttachments":
          await this._browseAttachments();
          break;
        case "openSettings":
          vscode.commands.executeCommand("ocursor.openSettings", data.section);
          break;
        case "setApprovalPreset":
          await this._setApprovalPreset(data.preset, data.convId);
          break;
        case "setSessionSetting":
          await this._applySessionSetting(data.convId, data.patch);
          break;
        case "openBrowserTab":
          vscode.commands.executeCommand("simpleBrowser.show", isWebUrl(data.url) ? data.url : "https://www.google.com");
          break;
        case "exportConversation": {
          const exportId = data.convId || this._activeId || "";
          await this._store.ensureLoaded(exportId);
          const conv = this._store.get(exportId);
          if (!conv) break;
          const exportFormat = parseExportFormat(data.format);
          const safe = (conv.title || "conversation").replace(/[^\w-]+/g, "_").slice(0, 60);
          // Another folder's session starts in its own folder (when that still exists), else in the opened folder or home.
          const owning = this._store.folderOf(exportId);
          const startIn = owning?.path && owning.exists !== false ? vscode.Uri.file(owning.path) : undefined;
          const target = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.joinPath(startIn ?? vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir()), `${safe}.${exportExtension(exportFormat)}`),
            filters: exportFormat === "markdown" ? { Markdown: ["md"] } : { JSON: ["json"] },
          });
          if (!target) break;
          await vscode.workspace.fs.writeFile(target, Buffer.from(serializeConversation(conv, exportFormat), "utf8"));
          vscode.window.showInformationMessage(`Exported conversation to ${target.fsPath}`);
          break;
        }
        case "newConversation":
          await this._newConversationIn(typeof data.folderId === "string" ? data.folderId : undefined, data.personaId);
          break;
        case "folderAction":
          await this._folderAction(typeof data.folderId === "string" ? data.folderId : "", data.action);
          break;
        case "setPersona":
          await this._setPersona(data.personaId);
          break;
        case "selectConversation":
          await this._selectConversation(data.id);
          break;
        case "deleteConversation":
          await this._deleteConversation(data.id);
          break;
        // The host owns every transcript (live and stored). The webview never
        // persists turns: its copy may be partial after a reload, and a late
        // snapshot would overwrite a background run's saved result.
        case "setModelOutputEditing": {
          const id = typeof data.convId === "string" ? data.convId : undefined;
          if (!id) break;
          await this._store.ensure(id);
          if (!this._store.getMetadata(id)) break;
          await this._store.update(id, { allowModelOutputEdits: data.enabled === true });
          this._sendConversations();
          break;
        }
        case "editModelOutput":
          await this._editModelOutput(data);
          break;
        case "watchBackground":
          this._watchBackground(data.convId ?? this._activeId ?? undefined, typeof data.id === "string" ? data.id : "");
          break;
        case "unwatchBackground":
          this._unwatchBackground();
          break;
        case "stopBackground": {
          // Stop one background command of a conversation (or all of them when no id is given).
          const id = data.convId ?? this._activeId;
          if (!id) break;
          for (const sh of detachedShells(id)) {
            if (data.id && sh.id !== data.id) continue;
            const proc = sh.proc;
            sh.abort?.();
            if (proc) void killShellProcess(proc);
            void this._recordLostWork(id, `The user stopped the background command \`${sh.command}\` (${sh.id}). It will not report; do not wait for it.`).catch((error) => logError("background.lost", error, { conversationId: id }));
          }
          this._sendWorkflowState();
          break;
        }
        case "cancelRun": {
          const id = data.convId ?? this._activeId;
          if (id) await this._stopRun(id);
          break;
        }
        case "cancelSubagent":
          // A subagent that outlived its run is stopped through the host, which also settles its card.
          if (this._cancelDetached(data.callId) || this._cancelWorkflowAgent(data.callId)) break;
          // callId is globally unique; abort tool/subagent and settle the card now.
          for (const [cid, s] of this._sessions) {
            const a = s.subagentAborts.get(data.callId);
            // Fire abort first so withToolTimeout(signal) rejects immediately.
            if (a) {
              try { a(); } catch { /* ignore */ }
              // Keep handler until tool loop observes abort (Delete/Read may still be mid-IO).
              // Re-register a no-op-safe re-fire; delete after settle event below.
            }
            // Mark card settled immediately so spinner stops even if the worker
            // never emits a terminal event (timeout / hung process / missing path).
            let hit = false;
            let toolName = "Tool";
            const timedOut = data.reason === "timeout";
            s.turns = s.turns.map((turn) => {
              if (turn.role !== "assistant") return turn;
              let changed = false;
              const blocks = turn.blocks.map((b) => {
                if (b.kind !== "tool" || b.callId !== data.callId) return b;
                toolName = b.name;
                // Always force-settle on cancel/timeout so EDIT/Delete stop spinning.
                if (b.status === "running" || b.subStatus === "running" || timedOut || data.reason === "user") {
                  hit = true;
                  changed = true;
                  const subStatus =
                    b.name === "Task" || b.name === "task" || b.subStatus
                      ? (timedOut ? ("error" as const) : ("cancelled" as const))
                      : b.subStatus;
                  // TodoWrite/Read: use "completed" instead of "error" to avoid red X
                  const isTodo = b.name === "TodoWrite" || b.name === "TodoRead"
                    || b.name === "todo_write" || b.name === "todo_read";
                  return {
                    ...b,
                    status: isTodo ? "completed" as const : "error" as const,
                    result:
                      b.result ||
                      (isTodo ? "(todos: cancelled)" :
                        timedOut
                        ? `(timeout after ${Math.round((b.timeoutMs || 0) / 1000)}s)`
                        : "(cancelled)"),
                    subStatus,
                  };
                }
                return b;
              });
              return changed ? { ...turn, blocks } : turn;
            });
            if (!hit && !a) continue;
            if (a) s.subagentAborts.delete(data.callId);
            this._persistTurnsNow(cid, s);
            const resultMsg = timedOut
              ? `(timeout after tool budget)`
              : "(cancelled)";
            // TodoWrite/Read: cancel/timeout should NOT show red X in UI.
            // The "(cancelled)" string doesn't match parseTodos patterns, so
            // status "error" + empty parse = red X + "(no todos)" which stops
            // processing visually. Use "completed" for TodoWrite/Read.
            const isTodo = toolName === "TodoWrite" || toolName === "TodoRead"
              || toolName === "todo_write" || toolName === "todo_read";
            this._view?.webview.postMessage({
              type: "agentEvent",
              convId: cid,
              event: {
                type: "tool-call-completed",
                callId: data.callId,
                name: toolName,
                status: isTodo ? "completed" : "error",
                result: isTodo ? "(todos: cancelled)" : resultMsg,
              },
            });
            if (toolName === "Task" || toolName === "task") {
              this._view?.webview.postMessage({
                type: "agentEvent",
                convId: cid,
                event: {
                  type: "subagent-event",
                  callId: data.callId,
                  event: { type: "run-status", status: timedOut ? "error" : "cancelled" },
                },
              });
            }
            break;
          }
          break;
        case "messageSubagent":
          await this._messageSubagent(data.convId ?? this._activeId, String(data.callId ?? ""), String(data.agentId || data.callId || ""), String(data.text ?? ""));
          break;
        case "resumeSubagent":
          await this._resumeSubagent(data.convId ?? this._activeId, String(data.agentId || data.callId || ""));
          break;
        case "resolveApproval":
          await this._resolveApproval(data);
          break;
        case "answerQuestion":
          this._answerQuestion(data.callId, data.answers || {});
          break;
        // Legacy composer messages map onto the per-session path (VS Code keeps working).
        case "setMode":
          await this._applySessionSetting(data.convId, { mode: data.mode });
          break;
        case "setActiveTeams":
          await this._applySessionSetting(data.convId, { teamIds: Array.isArray(data.teamIds) ? data.teamIds : [] });
          break;
        case "fetchModels":
          // An explicit Retry asks the network; a view opening only refreshes old data.
          await this._handleFetchModels(data.force === true);
          break;
        case "selectModel":
          await this._applySessionSetting(data.convId, { model: String(data.model ?? "") });
          break;
        case "saveModelOptions": {
          // Composer option edits belong to the session (or the new-session defaults); Settings > Models owns the global record.
          const values = Object.fromEntries((Array.isArray(data.options) ? data.options as ModelOption[] : []).filter((option) => typeof option?.key === "string" && typeof option.value === "string").map((option) => [option.key, option.value]));
          await this._applySessionSetting(data.convId, { modelOptions: { modelId: String(data.modelId ?? ""), values } });
          break;
        }
        case "resetModelOptions": {
          // The composer resets this session's overrides only; Settings > Models owns the global values. No network.
          await this._resetSessionModelOptions(data.convId === undefined ? this._activeId : data.convId ?? undefined, String(data.modelId ?? ""));
          this._publishFetched(this._fetchedCache || []);
          break;
        }
        case "openFile":
          await this._openFile(data.path, data.startLine, data.endLine);
          break;
        case "runInTerminal": {
          // A code block's Run button (VS Code). The user clicked it; the desktop app runs these in its own Terminal pane instead.
          const command = typeof data.command === "string" ? data.command.slice(0, 8000) : "";
          if (!command.trim()) break;
          const root = getWorkspaceRoot();
          const wanted = typeof data.cwd === "string" && data.cwd && !/[\r\n]/.test(data.cwd) ? data.cwd : undefined;
          const terminal = vscode.window.createTerminal({ name: "OpenCursor", cwd: root || undefined });
          terminal.show();
          if (wanted) terminal.sendText(`cd "${wanted}"`, true);
          terminal.sendText(command, true);
          break;
        }
        case "getFileIcon": {
          const icon = resolveFileIcon(data.filename);
          this._view?.webview.postMessage({ type: "fileIcon", filename: data.filename, icon });
          break;
        }
        case "searchFiles":
          await this._searchFiles(data.query, data.requestId);
          break;
        case "searchMentions":
          await this._searchMentions(data.kind, data.query, data.requestId);
          break;
        case "listSlashCommands":
          // Re-read on every menu open: command files change while the app runs, and the list is small and capped.
          this._view?.webview.postMessage({ type: "slashCommands", requestId: data.requestId, convId: conversationId, commands: (await this._slashCommands()).map(toInfo) });
          break;
        case "openMention":
          await this._openMention(data.kind, data.path);
          break;
        case "checkMentions":
          await this._checkMentions(data.requestId, data.text);
          break;
        case "enableMcpServers":
          await this._enableMcpServers(data.requestId, data.servers);
          break;
        case "resolvePastedCode":
          this._view?.webview.postMessage({
            type: "pasteResolved",
            requestId: data.requestId,
            mention: this._resolvePastedCode(data.text),
          });
          break;
        case "acceptChange":
          if (this._activeId) await pendingChanges.accept(data.path, { conversationId: this._activeId });
          break;
        case "rejectChange":
          if (this._activeId) await pendingChanges.reject(data.path, { conversationId: this._activeId });
          break;
        case "acceptAllChanges":
          if (this._activeId) await pendingChanges.acceptAll({ conversationId: this._activeId });
          break;
        case "rejectAllChanges":
          if (this._activeId) await pendingChanges.rejectAll({ conversationId: this._activeId });
          break;
        case "diffChange":
          await this._showDiff(data.path);
          break;
        case "logError":
          SidebarProvider.log.appendLine(`[${new Date().toISOString()}] [webview] ${data.message}`);
          if (data.info) SidebarProvider.log.appendLine(data.info);
          break;
        case "openLog":
          SidebarProvider.log.show(true);
          break;
      }
      } catch (error) {
        logError("sidebar.action", error, { action: data.type });
        const message = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`OpenCursor: ${message}`);
        this._view?.webview.postMessage({ type: "error", convId: data.convId ?? this._activeId, message });
      }
      });
    });
  }

  /**
   * Webview-supplied paths may only open local files in the workspace (or a
   * conversation's worktree), extension storage, or files with tracked agent
   * edits. UNC / network paths are refused before any file system access.
   */
  private _openablePath(input: string): string {
    if (typeof input !== "string" || /^(?:\\\\|\/\/)/.test(input.trim())) throw new Error("network paths cannot be opened from chat");
    const resolved = safePath(input);
    if (/^(?:\\\\|\/\/)/.test(resolved)) throw new Error("network paths cannot be opened from chat");
    const roots = [
      ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      ...this._store.listMetadata().flatMap((conversation) => conversation.workspaceRoot ? [conversation.workspaceRoot] : []),
      ...this._store.knownRoots(),
      findWorkspaceRoot(), this.context.globalStorageUri?.fsPath, this.context.storageUri?.fsPath,
    ].filter((root): root is string => !!root);
    const inside = roots.some((root) => {
      const relative = path.relative(path.resolve(root), resolved);
      return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    });
    if (!inside && !pendingChanges.has(resolved)) throw new Error("the path is outside the workspace");
    return resolved;
  }

  /** Save a user edit of assistant text or reasoning to the transcript and the model history. */
  private async _editModelOutput(data: Partial<ModelOutputEdit> & { convId?: string }) {
    const id = typeof data.convId === "string" ? data.convId : undefined;
    const conversation = id ? this._store.get(id) : undefined;
    if (!id || !conversation) throw new Error("Conversation no longer exists.");
    // Steering updates are the user's own words, editable like their messages;
    // changing the model's output still needs the per-conversation opt-in.
    if (data.kind !== "steering" && !conversation.allowModelOutputEdits) throw new Error("Turn on \"Allow editing model output\" for this conversation first.");
    if (this._sessions.has(id) || this._queueWorkers.has(id)) throw new Error("Wait for the active run to finish before editing it.");
    if (!Number.isSafeInteger(data.turnIndex) || !Number.isSafeInteger(data.blockIndex) || (data.kind !== "text" && data.kind !== "thinking" && data.kind !== "steering")
      || typeof data.text !== "string" || typeof data.previousText !== "string") throw new Error("Invalid edit.");
    const result = applyModelOutputEdit(conversation.turns, conversation.steps, conversation.contextState, {
      turnIndex: data.turnIndex!, blockIndex: data.blockIndex!, kind: data.kind, previousText: data.previousText, text: data.text,
    });
    await this._store.update(id, { turns: result.turns, steps: result.steps, contextState: result.contextState });
    this._view?.webview.postMessage({ type: "modelOutputEdited", convId: id, turns: result.turns });
    if (!result.historyUpdated) void vscode.window.showInformationMessage("OpenCursor: the edit is shown in the chat, but this part of the conversation was already compacted for the model, so the model will keep seeing the summary.");
  }

  /** Line counts per changed file; every agent edit re-sends the bar, but only edited files need a new diff. */
  private _changeStats = new Map<string, { before: string; after: string; previewOnly?: boolean; added: number; removed: number }>();
  private _sendPendingChanges() {
    if (!this._view) return;
    const stats = new Map<string, { before: string; after: string; previewOnly?: boolean; added: number; removed: number }>();
    const changes = (this._activeId ? pendingChanges.list({ conversationId: this._activeId }) : []).map((c) => {
      let stat = this._changeStats.get(c.path);
      if (!stat || stat.before !== c.before || stat.after !== c.after || stat.previewOnly !== c.previewOnly) {
        let added = 0;
        let removed = 0;
        for (const h of c.previewOnly ? [] : computeHunks(c.before, c.after)) {
          added += h.afterLines.length;
          removed += h.beforeLines.length;
        }
        stat = { before: c.before, after: c.after, previewOnly: c.previewOnly, added, removed };
      }
      stats.set(c.path, stat);
      return { path: c.path, existedBefore: c.existedBefore, added: stat.added, removed: stat.removed };
    });
    this._changeStats = stats;
    this._view.webview.postMessage({ type: "pendingChanges", changes });
  }

  /** Open VS Code's native diff between the original and current file contents. */
  private async _showDiff(relPath: string) {
    const scope = this._activeId ? { conversationId: this._activeId } : undefined;
    const change = scope ? pendingChanges.get(relPath, scope) : undefined;
    if (!change) {
      await this._openFile(relPath);
      return;
    }
    try {
      await vscode.commands.executeCommand("ocursor.viewDiff", relPath, scope);
    } catch (err: any) {
      vscode.window.showErrorMessage(`OpenCursor: Could not show diff: ${err?.message}`);
    }
  }

  /** Fuzzy file/folder search for @-mentions in the composer. */
  private async _searchFiles(query: string, requestId: number) {
    // Same scorer + scan cache as FileSearch / categorized @-mentions.
    let items: { path: string; name: string; kind: "file" | "folder" }[] = [];
    try {
      const hits = await searchFilesAndFolders(query, 30);
      items = hits
        .filter((h) => h.kind === "file" || h.kind === "folder")
        .map((h) => ({ path: h.path, name: h.name, kind: h.kind as "file" | "folder" }));
    } catch {
      items = [];
    }
    this._view?.webview.postMessage({ type: "fileSearchResults", requestId, items });
  }

  /** Where @skill / @plugin / @mcp mentions look things up: this computer's registries, never the remote host. */
  private _mentionEnv(): MentionEnv {
    return { mcpConfigs: this.featureStore.get().mcpServers, remote: !!currentRemote() };
  }

  /**
   * Before an interactive send: which mentioned MCP servers are configured but disabled? The composer asks the user
   * (enable / send without / cancel). Queued and other non-interactive sends never come through here and degrade to
   * "send without it" in resolveMentions.
   */
  private readonly _offeredMcp = new Map<string, number>();
  private async _checkMentions(requestId: string, text: string) {
    let disabled: string[] = [];
    try { disabled = await disabledMcpMentions(parseMentionTokens(String(text ?? "")), this._mentionEnv()); } catch { disabled = []; }
    // Only servers offered here (and recently) can be enabled by the follow-up click.
    const now = Date.now();
    for (const [name, at] of this._offeredMcp) if (now - at > 10 * 60_000) this._offeredMcp.delete(name);
    for (const name of disabled) this._offeredMcp.set(name, now);
    this._view?.webview.postMessage({ type: "mentionCheckResult", requestId, disabled });
  }

  /** The user clicked "Enable and send": persist enabled:true for those user-scope servers and wait for them to connect. */
  private async _enableMcpServers(requestId: string, servers: string[]) {
    const enabled: string[] = [];
    try {
      const now = Date.now();
      const wanted = new Set((Array.isArray(servers) ? servers : []).filter((name): name is string => typeof name === "string" && now - (this._offeredMcp.get(name) ?? 0) <= 10 * 60_000));
      for (const name of wanted) this._offeredMcp.delete(name);
      const current = this.featureStore.get().mcpServers;
      // Plugin-owned servers follow the plugin's flag and project servers need their own trust; only plain user servers are enabled here.
      const next = current.map((server) => {
        if (!wanted.has(server.name) || server.enabled || server.scope === "project") return server;
        enabled.push(server.name);
        return { ...server, enabled: true };
      });
      if (enabled.length) {
        await this.featureStore.set({ mcpServers: next });
        SidebarProvider.log.appendLine(`[mentions] enabled MCP server(s) on user request: ${enabled.join(", ")}`);
        await mcpManager.sync(this.featureStore.get().mcpServers);
        await mcpManager.whenSettled(15_000);
      }
    } catch (e: any) {
      logError("mentions.enable-mcp", e);
    }
    this._view?.webview.postMessage({ type: "mcpServersEnabled", requestId, enabled });
  }

  /** Categorized @-mention search. */
  private async _searchMentions(kind: string, query: string, requestId: number) {
    let items: HostMentionItem[] = [];
    try {
      switch (kind) {
        case "files":
          items = await searchFilesAndFolders(query);
          break;
        case "code":
          items = await searchCode(query);
          break;
        case "docs":
          items = searchDocSources(this.featureStore.get().docSources ?? [], query);
          break;
        case "git":
          items = await searchCommits(query);
          break;
        case "terminals":
          items = searchTerminals(query);
          break;
        case "rules":
          items = await searchRules(query);
          break;
        case "chats": {
          const q = (query || "").toLowerCase();
          items = this._store
            .list()
            .filter((c) => !q || c.title.toLowerCase().includes(q))
            .slice(0, 15)
            .map((c) => ({ kind: "composer" as const, path: c.id, name: c.title, detail: "past chat" }));
          break;
        }
        case "branch":
          items = [branchDiffItem()];
          break;
        case "skills":
          if (!query) invalidateMentionCaches(); // opening the category: always list fresh
          items = await searchSkills(query, this._mentionEnv());
          break;
        case "plugins":
          if (!query) invalidateMentionCaches();
          items = await searchPlugins(query, this._mentionEnv());
          break;
        case "mcp":
          items = await searchMcpServers(query, this._mentionEnv());
          break;
        case "quick":
          items = await searchQuick(query, this._mentionEnv());
          break;
        case "link":
          items = /^https?:\/\//.test(query) ? [{ kind: "link", path: query, name: query, detail: "fetch page" }] : [];
          break;
      }
    } catch {
      items = [];
    }
    this._view?.webview.postMessage({ type: "mentionSearchResults", requestId, kind, items });
  }

  /** Click on a mention pill: open/select the mentioned object. */
  private async _openMention(kind: string, p: string) {
    try {
      switch (kind) {
        case "code": {
          const m = /^(.+):(\d+)-(\d+)$/.exec(p);
          if (m) await this._openFile(m[1], Number(m[2]), Number(m[3]));
          else await this._openFile(p);
          break;
        }
        case "folder": {
          const uri = vscode.Uri.file(this._openablePath(p));
          await vscode.commands.executeCommand(vscode.workspace.getWorkspaceFolder(uri) ? "revealInExplorer" : "revealFileInOS", uri);
          break;
        }
        case "terminal": {
          const t = vscode.window.terminals.find((t) => t.name === p);
          t ? t.show() : vscode.window.showWarningMessage(`OpenCursor: terminal "${p}" not found`);
          break;
        }
        case "rule":
          await this._openFile(`.cursor/rules/${p}`);
          break;
        case "composer":
          await this._selectConversation(p);
          break;
        case "skill": {
          // The tag holds a skill NAME; the file comes from this computer's registry, never from the tag.
          const file = await findSkillFile(p, this._mentionEnv());
          if (file) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true });
          else vscode.window.showWarningMessage(`OpenCursor: skill "${p}" is not available`);
          break;
        }
        case "plugin":
        case "mcp":
          await vscode.commands.executeCommand("ocursor.openSettings", "mcp");
          break;
        case "doc": {
          const doc = (this.featureStore.get().docSources ?? []).find((d) => d.id === p);
          if (doc && isWebUrl(doc.url)) await vscode.env.openExternal(vscode.Uri.parse(doc.url));
          break;
        }
        case "link":
          if (!isWebUrl(p)) throw new Error("only http and https links can be opened");
          await vscode.env.openExternal(vscode.Uri.parse(p));
          break;
        case "git": {
          // Show the commit in a readonly virtual doc.
          const { spawn } = await import("child_process");
          const root = findWorkspaceRoot();
          if (!root) break;
          // Only a commit id from the picker reaches git: anything else (such as `--output=<file>`) would be an option.
          if (!isCommitSha(p)) throw new Error("not a commit id");
          const gitBin = resolveExecutable("git", { workspaceRoot: root });
          if (!gitBin) throw new Error("Git was not found on PATH.");
          const out = await new Promise<string>((res) => {
            const c = spawn(gitBin, [...GIT_SAFE_ARGS, "show", "--no-textconv", "--no-ext-diff", "--end-of-options", p], { cwd: root, windowsHide: true, env: { ...process.env, ...GIT_SAFE_ENV } });
            let o = "";
            c.stdout.on("data", (d) => (o += d));
            c.on("error", () => res(""));
            c.on("close", () => res(o));
          });
          if (out) {
            const doc = await vscode.workspace.openTextDocument({ content: out, language: "diff" });
            await vscode.window.showTextDocument(doc, { preview: true });
          }
          break;
        }
        case "branch_diff":
          await vscode.commands.executeCommand("workbench.view.scm");
          break;
        default:
          await this._openFile(p);
      }
    } catch (e: any) {
      SidebarProvider.log.appendLine(`[openMention] ${kind} ${p}: ${e?.message || e}`);
    }
  }

  private async _openFile(relPath: string, startLine?: number, endLine?: number) {
    if (!relPath) {
      return;
    }
    try {
      // Use the same resolver as tools so model-facing `/workspace/...` paths
      // become this workspace on Windows instead of the nonexistent C:\workspace.
      const uri = vscode.Uri.file(this._openablePath(relPath));
      // Race open so a missing/network path cannot hang the extension host forever.
      const doc = await Promise.race([
        vscode.workspace.openTextDocument(uri),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error("timed out opening file (path missing or unreachable)")), 5_000),
        ),
      ]);
      const editor = await vscode.window.showTextDocument(doc, { preview: true });
      if (startLine) {
        const s = Math.max(0, startLine - 1);
        const e = Math.max(s, (endLine ?? startLine) - 1);
        const endChar = doc.lineAt(Math.min(e, doc.lineCount - 1)).text.length;
        const range = new vscode.Range(s, 0, Math.min(e, doc.lineCount - 1), endChar);
        editor.selection = new vscode.Selection(range.start, range.end);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }
    } catch (err: any) {
      logError("ui.open-file", err, { path: relPath });
      vscode.window.showErrorMessage(`OpenCursor: Could not open ${relPath}: ${err?.message || err}`);
    }
  }

  private async _sendInitialState() {
    await this._workflowReady;
    await this._activating.catch(() => {});
    // Resolve active conversation (or leave empty until first message).
    this._activeId = this._store.getActiveId();
    if (this._activeId && !this._store.has(this._activeId)) {
      this._activeId = undefined;
    }
    this._postInitialState();
    // Paint the known models now; the network refresh (if the data is old) must not hold up "ready".
    void this._handleFetchModels();
  }

  /** Everything the webview needs to paint the conversation in `_activeId`. Also re-sent after a folder switch. */
  private _postInitialState() {
    const settings = this.settingsManager.getSettings();
    const active = this._activeId ? this._store.getMetadata(this._activeId) : undefined;
    const features = this.featureStore.get();
    const session = this._resolve(this._activeId, true);
    this._view?.webview.postMessage({
      type: "initialState",
      mode: session.mode,
      selectedModel: session.model || settings.model,
      approvalPolicy: this._approvalPolicy(this._activeId ?? null),
      activeId: this._activeId,
      turns: this._turnsFor(this._activeId),
      usedTokens: active?.usedTokens,
      allowModelOutputEdits: active?.allowModelOutputEdits === true,
      workspaceRoot: active?.workspaceRoot,
      personas: visiblePersonas(features.customPersonas, features.hiddenPersonaIds, [session.personaId]).map((p) => ({ id: p.id, name: p.name, description: p.description, ...(p.icon ? { icon: p.icon } : {}) })),
      activePersonaId: session.personaId,
      hasProviders: this._enabledProviders().length > 0 || OAUTH_KINDS.some(kind => oauth.isConnected(kind)),
      teams: this._teamSummaries(features),
      activeTeamIds: session.teamIds,
      runningConvIds: [...this._sessions.keys()],
      workspaceState: this._store.getWorkspaceState(),
      uiPrefs: {
        chatTextSize: features.chatTextSize ?? "default",
        motion: features.motion ?? "full",
        appearance: features.appearance === "light" || features.appearance === "dark" ? features.appearance : "system",
        hardwareAcceleration: features.hardwareAcceleration !== false,
        checkForUpdates: features.checkForUpdates !== false,
        accentColor: /^#[0-9a-fA-F]{6}$/.test(features.accentColor ?? "") ? features.accentColor : "",
        submitWithCtrlEnter: features.submitWithCtrlEnter === true,
        maxTabCount: features.maxTabCount ?? 0,
        completionSound: features.completionSound === true,
        perTabDrafts: features.perTabDrafts === true,
      },
      ...this._folderFields(),
    });
    this._sendSessionState();
    this._sendConversations();
    this._sendWorkflowState();
    this._sendPendingChanges();
    // Re-surface any approvals still waiting (webview may have been reloaded).
    for (const [, session] of this._everySession()) {
      for (const { info } of session.pendingApprovals.values()) {
        this._view?.webview.postMessage({ type: "approvalRequest", convId: info.convId, request: info });
      }
    }
  }

  /** Folder table beside the list (desktop only; the VS Code extension never sends it). */
  private _folderFields(): { folderId?: string; folders?: SessionFolder[] } {
    return this._store.foldersEnabled ? { folderId: this._store.currentFolderId(), folders: this._store.folders() } : {};
  }

  /** Save both representations together so a reload can resume the visible work. */
  private _persistTurnsNow(convId: string, session: RunSession) {
    if (session.released) return;
    if (session.persistTimer) { clearTimeout(session.persistTimer); session.persistTimer = undefined; }
    const started = Date.now();
    void this._store.update(convId, { turns: turnsForStorage(session.turns), steps: session.history, contextState: session.contextState })
      // A big transcript takes long to write; saving it again sooner than a few write times only queues more writes behind it.
      .then(() => { session.persistDelay = Math.min(MAX_PERSIST_DELAY_MS, Math.max(PERSIST_DELAY_MS, (Date.now() - started) * 3)); })
      .catch((error) => logError("conversation.persist", error, { conversationId: convId }));
  }

  /** Throttle persistence of live turns (~1/sec) during a run. */
  private _schedulePersistTurns(convId: string, session: RunSession) {
    if (session.persistTimer || session.released) return;
    session.persistTimer = setTimeout(() => {
      session.persistTimer = undefined;
      this._persistTurnsNow(convId, session);
    }, session.persistDelay ?? PERSIST_DELAY_MS);
  }

  /** Authoritative turns for a conversation: live session turns if running, else stored. */
  private _turnsFor(convId?: string): Turn[] {
    if (!convId) return [];
    const live = this._sessions.get(convId);
    if (live) return live.turns;
    return this._store.peek(convId)?.turns ?? [];
  }

  /**
   * Drop turns (and the matching model-history steps) at/after `turnIndex` so an
   * edited message can be re-sent as if the later conversation never happened.
   * Turn `turnIndex` (the edited user turn) is removed too — it is re-appended by
   * the caller with the new text/model. Steps align by counting user steps: keep
   * everything before the Nth user step, where N = user turns before `turnIndex`.
   */
  private async _truncateConversation(convId: string, turnIndex: number) {
    const conv = this._store.peek(convId);
    if (!conv) return;
    const turns = conv.turns.slice(0, turnIndex);
    // Count user turns kept — that's how many user steps to keep.
    // A /compact turn has no user step (the loop compacts instead of asking), so it is not counted.
    const keepUserSteps = turns.filter((t) => t.role === "user" && !(typeof (t as { text?: unknown }).text === "string" && parseSlashInvocation((t as { text: string }).text)?.name === "compact")).length;
    let seen = 0;
    let cut = conv.steps.length;
    for (let i = 0; i < conv.steps.length; i++) {
      const step = conv.steps[i];
      // Steering steps belong to the request they refined (not a user turn).
      if (step.kind === "user" && !step.synthetic && !step.steering) {
        if (seen === keepUserSteps) { cut = i; break; }
        seen++;
      }
    }
    const steps = conv.steps.slice(0, cut);
    this._stopDetached(convId);
    await this._store.update(convId, { turns, steps, contextState: undefined });
  }

  private _hasBackgroundWork(convId: string): boolean {
    return (this._detached.get(convId)?.agents.size ?? 0) > 0 || detachedShells(convId).some(sh => !sh.done);
  }

  /** Clears what the webview shows as follow-ups for a conversation and stops one still being worked out. */
  private _dropFollowUps(convId: string): void {
    const pending = this._followUpAborts.get(convId);
    if (pending) { pending.abort(); this._followUpAborts.delete(convId); }
    this._view?.webview.postMessage({ type: "followUps", convId, question: null, suggestedPrompt: null });
  }

  /**
   * After a run, one small structured call decides whether to ask the user a two-option question about the result and whether to
   * suggest a next prompt. It never blocks or fails the run: a miss is logged and nothing is shown.
   */
  private _suggestFollowUps(convId: string, userText: string, turns: readonly Turn[]): void {
    const last = turns[turns.length - 1];
    const block = last && last.role === "assistant" ? [...last.blocks].reverse().find((item) => item.kind === "text" && item.text.trim()) : undefined;
    if (!block || block.kind !== "text") return;
    const answer = block.text;
    this._followUpAborts.get(convId)?.abort();
    const abort = new AbortController();
    this._followUpAborts.set(convId, abort);
    void generateFollowUps(this.settingsManager, this.featureStore, userText, answer, abort.signal)
      .then((offer) => {
        if (abort.signal.aborted || this._followUpAborts.get(convId) !== abort) return;
        if (!offer.question && !offer.suggestedPrompt) return;
        this._view?.webview.postMessage({ type: "followUps", convId, question: offer.question ?? null, suggestedPrompt: offer.suggestedPrompt ?? null });
      })
      .catch((error) => { if (!abort.signal.aborted) logError("followups.generate", error, { conversationId: convId }); })
      .finally(() => { if (this._followUpAborts.get(convId) === abort) this._followUpAborts.delete(convId); });
  }

  private _sendConversations() {
    this._view?.webview.postMessage({
      type: "conversations",
      list: this._store.list({ archived: false }),
      activeId: this._activeId,
      runningConvIds: [...this._sessions.keys()],
      ...(this._store.foldersEnabled ? { folders: this._store.folders(), currentFolderId: this._store.currentFolderId(), groupOrder: this._groupOrder.get() } : {}),
    });
  }

  /**
   * Rename a session of any folder (metadata only, so a running session can be renamed too). An empty title resets to the
   * automatic one; `titleSource: "user"` keeps the first-message and AI title writers from overwriting a typed title.
   */
  private async _renameConversation(id: unknown, raw: unknown): Promise<void> {
    const title = normalizeSessionTitle(raw);
    if (typeof id !== "string" || !id || title === undefined) { logError("session.rename", new Error("invalid rename request")); return; }
    await this._sessionEdit(async () => {
      if (!(await this._store.ensure(id))) return;
      if (title) await this._store.update(id, { title, titleSource: "user" });
      else {
        const first = (this._store.peek(id)?.turns ?? []).find((turn) => turn.role === "user") as { text?: string } | undefined;
        const automatic = first?.text?.trim() ? titleFromText(renderMentionTokens(first.text)) : "New Chat";
        await this._store.update(id, { title: automatic, titleSource: undefined });
      }
      this._sendConversations();
    });
  }

  /** Persist the visible order of the pinned sessions (ids of unpinned sessions are ignored). */
  private async _reorderPinned(raw: unknown): Promise<void> {
    const ids: string[] = [];
    for (const id of Array.isArray(raw) ? raw : []) if (typeof id === "string" && id && !ids.includes(id) && ids.length < 500) ids.push(id);
    await this._sessionEdit(async () => {
      let position = 0;
      // Pinned sessions missing from the payload (a race with another window's pin) follow the received ones, in their old order.
      const missing = this._store.listMetadata()
        .filter((meta) => meta.pinnedAt && !ids.includes(meta.id))
        .sort((x, y) => (x.pinOrder ?? Infinity) - (y.pinOrder ?? Infinity) || (x.pinnedAt ?? 0) - (y.pinnedAt ?? 0))
        .map((meta) => meta.id);
      for (const id of [...ids, ...missing]) {
        if (!this._store.getMetadata(id)?.pinnedAt) continue;
        try { await this._store.update(id, { pinOrder: position++ }); } catch (error) { logError("session.reorderPinned", error, { conversationId: id }); }
      }
      this._sendConversations();
    });
  }

  private async _newConversation(personaId?: string) {
    this._pendingNewConversation = undefined;
    this._transient = undefined;
    this._confirmedFull.delete("");
    // Only create a fresh record when the active one already has messages.
    const active = this._activeId ? this._store.peek(this._activeId) : undefined;
    if (active && isEmptyUnstarted(active, this._sessions.has(active.id))) {
      // Active conversation is already empty: reuse it. An unsent session shows the new-session defaults (persona included).
      if (personaId) await this._applySessionSetting(undefined, { personaId });
      this._view?.webview.postMessage({ type: "loadConversation", activeId: this._activeId, turns: [], personaId: this._resolve(this._activeId).personaId });
      this._sendSessionState();
      return;
    }
    this._activeId = undefined;
    await this._store.setActiveId(undefined);
    if (personaId) await this._applySessionSetting(undefined, { personaId });
    this._view?.webview.postMessage({ type: "loadConversation", activeId: undefined, turns: [], personaId: this._resolve(undefined).personaId });
    this._sendSessionState();
    this._sendConversations();
    this._sendWorkflowState();
    this._sendPendingChanges();
  }

  /** Legacy setPersona message: the same user edit as every other composer setting (new-session default while unsent, locked after the first step). */
  private async _setPersona(personaId: string) {
    await this._applySessionSetting(this._activeId, { personaId });
  }

  private async _selectConversation(id: string) {
    if (!(await this._store.ensureLoaded(id))) return;
    if (this._store.foldersEnabled && !this._store.isInCurrentFolder(id)) {
      // Another folder's session: open its folder live, then show it. A folder that is gone leaves the session read-only.
      const folder = this._store.folderOf(id);
      const target = folder?.kind === "none" ? null : folder?.path;
      const reachable = !!this._controller && target !== undefined && (target === null || await this._controller.exists(target).catch(() => false));
      if (reachable) {
        try { await this._controller!.switchTo(target!, { selectConversationId: id }); }
        catch (error) { void vscode.window.showErrorMessage(`OpenCursor: ${error instanceof Error ? error.message : String(error)}`); }
        return;
      }
      if (folder?.kind === "folder") this._store.setExists(folder.id, false);
      void vscode.window.showWarningMessage(`OpenCursor: ${this._store.unrunnableReason(id) ?? "this session's folder is not available."} You can still read this session.`);
    }
    const conv = this._store.peek(id);
    if (!conv) {
      return;
    }
    this._activeId = id;
    this._transient = undefined;
    this._confirmedFull.delete("");
    await this._store.setActiveId(id);
    const features = this.featureStore.get();
    this._view?.webview.postMessage({ type: "loadConversation", activeId: id, turns: this._turnsFor(id), personaId: this._resolve(id).personaId, usedTokens: conv.usedTokens, running: this._sessions.has(id), workspaceRoot: conv.workspaceRoot, allowModelOutputEdits: conv.allowModelOutputEdits === true, ...this._folderFields() });
    this._sendSessionState();
    this._sendConversations();
    this._sendWorkflowState();
    this._sendPendingChanges();
  }

  private async _deleteConversation(id: string) {
    this._deleting.add(id);
    this._queuePaused.add(id);
    try {
      const session = this._sessions.get(id);
      this._cancelSession(id);
      if (session) await session.done;
      await this._queueWorkers.get(id);
      // The conversation's own folder store holds its run journal, whichever folder is open now.
      await this._store.ensure(id);
      const storeDir = this._store.storageDirFor(id);
      this._stopDetached(id);
      await stopDetachedShells(id).catch((error) => logError("background.stop", error, { conversationId: id }));
      await this._store.delete(id);
      await pendingChanges.discardScope(id).catch((error) => logError("pending.discard", error, { conversationId: id }));
      forgetComputerRun(id);
      this._side.delete(id); this._conversationSends.delete(id); this._notificationStreak.delete(id);
      await this._deleteRunJournal(id, storeDir);
      if (this._activeId === id) {
        this._activeId = undefined;
        this._view?.webview.postMessage({ type: "loadConversation", activeId: undefined, turns: [] });
        this._sendSessionState();
      }
      this._sendConversations();
      this._sendWorkflowState();
      this._sendPendingChanges();
    } finally {
      this._deleting.delete(id);
    }
  }

  /** A deleted conversation's durable run evidence goes with it. */
  private async _deleteRunJournal(id: string, storeDir?: string) {
    const storage = workspaceStorageDirectory(this.context, storeDir);
    const journal = this._journals.get(id) ?? (storage ? new RunJournal(path.join(storage, "runs"), id) : undefined);
    this._journals.delete(id);
    await journal?.delete().catch((error) => logError("conversation.delete-journal", error, { conversationId: id }));
  }

  /** Team list for the composer's Project-mode picker (member names resolved). */
  private _teamSummaries(features: ReturnType<FeatureStore["get"]>) {
    return (features.teams ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      members: t.subagentIds
        .map((sid) => features.subagents.find((s) => s.id === sid)?.name)
        .filter((n): n is string => !!n),
    }));
  }

  /** Push live persona list + provider availability to the webview. */
  private _sendConfigState() {
    const features = this.featureStore.get();
    const active = this._activeId ? this._store.getMetadata(this._activeId) : undefined;
    this._view?.webview.postMessage({
      type: "configState",
      approvalPolicy: this._approvalPolicy(this._activeId ?? null),
      personas: visiblePersonas(features.customPersonas, features.hiddenPersonaIds, [this._resolve(this._activeId).personaId]).map((p) => ({ id: p.id, name: p.name, description: p.description, ...(p.icon ? { icon: p.icon } : {}) })),
      activePersonaId: this._resolve(this._activeId).personaId,
      hasProviders: this._enabledProviders().length > 0 || OAUTH_KINDS.some(kind => oauth.isConnected(kind)),
      teams: this._teamSummaries(features),
      activeTeamIds: this._resolve(this._activeId).teamIds,
      uiPrefs: {
        chatTextSize: features.chatTextSize ?? "default",
        motion: features.motion ?? "full",
        appearance: features.appearance === "light" || features.appearance === "dark" ? features.appearance : "system",
        hardwareAcceleration: features.hardwareAcceleration !== false,
        checkForUpdates: features.checkForUpdates !== false,
        accentColor: /^#[0-9a-fA-F]{6}$/.test(features.accentColor ?? "") ? features.accentColor : "",
        submitWithCtrlEnter: features.submitWithCtrlEnter === true,
        maxTabCount: features.maxTabCount ?? 0,
        completionSound: features.completionSound === true,
        perTabDrafts: features.perTabDrafts === true,
      },
    });
  }

  /** Resolve the system prompt for the active conversation's persona. */
  private _personaPromptFor(convId: string | undefined, features: ReturnType<FeatureStore["get"]>): string {
    const personas = allPersonas(features.customPersonas);
    return getPersona(personas, this._resolve(convId).personaId).prompt;
  }

  private _answerQuestion(callId: string, answers: Record<string, string[]>) {
    for (const [convId, session] of this._everySession()) {
      const resolve = session.pendingQuestions.get(callId);
      if (!resolve) continue;
      session.pendingQuestions.delete(callId);
      const live = this._sessions.get(convId);
      if (live === session) {
        session.turns = setQuestionAnswers(session.turns, callId, answers);
        this._persistTurnsNow(convId, session);
      } else if (live) {
        // Asked by a subagent that outlived its run: the transcript belongs to the run working now, not to the ended one
        // (saving the ended run's copy would put an old transcript over the current one).
        live.turns = setQuestionAnswers(live.turns, callId, answers);
        this._schedulePersistTurns(convId, live);
      } else {
        const stored = this._store.peek(convId);
        if (stored) void this._store.update(convId, { turns: setQuestionAnswers(stored.turns, callId, answers) }).catch((error) => logError("conversation.persist", error, { conversationId: convId }));
      }
      this._view?.webview.postMessage({ type: "questionAnswered", convId, callId, answers });
      resolve(answers);
      return;
    }
  }

  /** Await the user's answers to an ask_question wizard (resolved by the webview). */
  private _askUser(session: RunSession, callId: string, signal?: AbortSignal): Promise<Record<string, string[]>> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error("cancelled");
        err.name = "AbortError";
        reject(err);
        return;
      }
      const onAbort = () => {
        if (session.pendingQuestions.has(callId)) {
          session.pendingQuestions.delete(callId);
          const err = new Error("cancelled");
          err.name = "AbortError";
          reject(err);
        }
      };
      session.pendingQuestions.set(callId, (answers) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(answers);
      });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Ask for approval in the chat UI; resolves when the user decides (or the run aborts). */
  private async _approveTool(convId: string, session: RunSession, toolName: string, input: any, callId?: string): Promise<boolean | { approved: false; blockedSubject: string }> {
    if (currentRemote()) await primeRemotePaths(toolName, input, getWorkspaceRoot()); // host symlinks (remote runs only; local runs keep this path synchronous)
    const decision = this._evaluatePolicy(toolName, input, undefined, convId);
    if (decision === "allow") return true;
    const policy = this._approvalPolicy(convId);
    const applicable = actionTypesForCall(toolName, input, getWorkspaceRoot());
    const permissive = Object.fromEntries(Object.keys(DEFAULT_APPROVAL).map((key) => [key, { mode: "allow", allowlist: [], denylist: [] }])) as unknown as ApprovalPolicy;
    // Where this conversation's shell sessions are after their `cd`s: review mode judges a Shell command from there.
    const where = { shellCwds: shellSessionCwds(convId) };
    const type = applicable.find((key) => evaluateApproval({ ...permissive, [key]: policy[key] }, toolName, input, getWorkspaceRoot(), where) === "ask")
      ?? actionTypeForCall(toolName, input, getWorkspaceRoot())!;
    if (decision === "deny") {
      // Report the chained command that actually tripped the rule, not the first
      // one on the line (`git add -A; git commit` must name `git commit`).
      const blocked = deniedSubject(this._approvalPolicy(convId), toolName, input, getWorkspaceRoot(), where);
      return type === "shell" ? { approved: false, blockedSubject: blocked || subjectFor(type, toolName, input) || toolName } : false;
    }

    const subject = subjectFor(type, toolName, input);
    const detail =
      type === "computer"
        ? await this._computerApprovalDetail(convId, input)
        : type === "outside"
        ? `access outside workspace: ${subject}`
        : toolName === "Shell"
          ? `$ ${subject}`
          : toolName === "Delete"
            ? `delete ${subject}`
            : toolName === "StrReplace" || toolName === "Write" || toolName === "EditNotebook"
              ? `edit ${subject}`
              : toolName === "WebSearch"
                ? `search: ${subject}`
                : toolName === "WebFetch"
                  ? `fetch ${subject}`
                  : toolName;
    const info: PendingApproval = {
      requestId: `apr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      convId,
      callId,
      toolName,
      actionType: type,
      subject,
      detail: type !== "outside" && applicable.includes("outside") ? `${detail} (outside workspace: ${subjectFor("outside", toolName, input)})` : detail,
      suggestion: suggestPattern(type, toolName, subject),
      input,
    };
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onAbort = () => settle(false);
      const settle = (ok: boolean) => {
        if (settled) return;
        settled = true;
        session.abort.signal.removeEventListener("abort", onAbort);
        session.pendingApprovals.delete(info.requestId);
        this._view?.webview.postMessage({ type: "approvalResolved", convId, requestId: info.requestId, approved: ok });
        resolve(ok);
      };
      session.pendingApprovals.set(info.requestId, { info, resolve: settle });
      this._view?.webview.postMessage({ type: "approvalRequest", convId, request: info });
      // Cancelling the run denies anything still pending.
      if (session.abort.signal.aborted) settle(false);
      else session.abort.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** "Click (412, 300) in Notepad - Untitled": the card says which window the action would land in. */
  private async _computerApprovalDetail(convId: string, input: any): Promise<string> {
    const base = describeComputerAction(input);
    const host = getComputerHost();
    if (!host) return base;
    try {
      const run = peekComputerRun(convId);
      const point = Array.isArray(input?.coordinate) && input.coordinate.length === 2 ? { x: Number(input.coordinate[0]), y: Number(input.coordinate[1]) } : undefined;
      const lookup = point && run?.view
        ? host.targetAt(run.view.viewId, point)
        : ["type", "key", "hold_key"].includes(String(input?.action)) ? host.foreground() : undefined;
      if (!lookup) return base;
      const target = await Promise.race([lookup, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500))]);
      return target ? `${base} in ${target.app}${target.title ? ` - ${target.title.slice(0, 60)}` : ""}` : base;
    } catch {
      return base;
    }
  }

  /** Computer-use consent card: same approval UI, marked with `consent`. Resolves once / always / deny. */
  private _requestComputerConsent(convId: string, session: RunSession, request: ComputerConsentRequest, signal: AbortSignal): Promise<ComputerConsent> {
    const info: PendingApproval = {
      requestId: `apr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      convId,
      toolName: "Computer",
      actionType: "computer",
      subject: request.app,
      detail: request.detail,
      consent: { kind: request.kind, app: request.app, title: request.title },
      input: {},
    };
    return new Promise<ComputerConsent>((resolve) => {
      let settled = false;
      const onAbort = () => finish("deny");
      const finish = (value: ComputerConsent) => {
        if (settled) return;
        settled = true;
        session.abort.signal.removeEventListener("abort", onAbort);
        signal.removeEventListener("abort", onAbort);
        session.pendingApprovals.delete(info.requestId);
        this._consentAlways.delete(info.requestId);
        this._view?.webview.postMessage({ type: "approvalResolved", convId, requestId: info.requestId, approved: value !== "deny" });
        resolve(value);
      };
      session.pendingApprovals.set(info.requestId, {
        info,
        resolve: (ok) => finish(!ok ? "deny" : this._consentAlways.has(info.requestId) ? "always" : "once"),
      });
      this._view?.webview.postMessage({ type: "approvalRequest", convId, request: info });
      if (session.abort.signal.aborted || signal.aborted) finish("deny");
      else {
        session.abort.signal.addEventListener("abort", onAbort, { once: true });
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  /** Per-run wiring of the Computer tool; undefined (tool not offered) outside the desktop app or when disabled. */
  private _computerOptions(convId: string, session: RunSession, modelId: string): ComputerRunOptions | undefined {
    if (!isDesktopHost()) return undefined;
    if (!getComputerHost() || !this.featureStore.get().computerUse?.enabled) return undefined;
    // The session's own switch: off means no Computer tool and no computer prompt text for this run.
    if (this._resolve(convId).computer?.enabled === false) return undefined;
    // A switch INTO Full access while this run is controlling the computer (the agent could drive OpenCursor's own window) is ignored for the run.
    const startApproval = this._sessionComputerConfig(convId).approval;
    return {
      runKey: convId,
      optIn: this._resolve(convId).computer?.enabled === true,
      customRules: () => this._resolve(convId).computer?.approval === "custom",
      getSettings: () => {
        const current = this._sessionComputerConfig(convId);
        return current.approval === "full" && startApproval !== "full" ? { ...current, approval: startApproval, fullAccessAcknowledged: false } : current;
      },
      vision: modelVision(stripModelScope(modelId)),
      requestConsent: (request, signal) => this._requestComputerConsent(convId, session, request, signal),
      stopRun: () => this._cancelSession(convId),
    };
  }

  /**
   * A policy change from the Settings panel (e.g. switching to "Allow") must
   * settle prompts that were already raised, not just future ones.
   */
  private _reevaluatePendingApprovals() {
    for (const [, session] of this._everySession()) {
      for (const p of [...session.pendingApprovals.values()]) {
        if (p.info.consent) continue;
        const decision = this._evaluatePolicy(p.info.toolName, p.info.input, this._policyRoot(p.info.convId), p.info.convId);
        if (decision !== "ask") p.resolve(decision === "allow");
      }
    }
  }

  // ---------------------------------------------------------------- per-session composer settings (SPEC5.md)

  private _globals(): SessionGlobals {
    const features = this.featureStore.get();
    return {
      model: this.settingsManager.getSettings().model,
      approvalPolicy: { ...DEFAULT_APPROVAL, ...(features.approvalPolicy ?? {}) },
      computerUse: features.computerUse ?? DEFAULT_COMPUTER_USE,
      activeTeamIds: features.activeTeamIds ?? [],
      activePersonaId: features.activePersonaId || "default",
      defaultMode: features.newChat?.mode ?? "agent",
      newChatComputerEnabled: features.newChat?.computerEnabled,
    };
  }

  /** Picker model id -> the FeatureConfig.modelOptions key and current options (Settings > Models owns the record). */
  private _newChatHelpers(): NewChatHelpers {
    return {
      optionsKeyFor: (modelId) => this._optionsKeyFor(modelId),
      optionsFor: (modelId) => {
        const sep = modelId.indexOf("::");
        const real = sep >= 0 ? modelId.slice(sep + 2) : modelId;
        const providerId = sep >= 0 ? modelId.slice(0, sep) : undefined;
        const kind = providerId ? (providerId.startsWith("__oauth__:") ? providerId.slice("__oauth__:".length) : this.featureStore.get().providers.find((p) => p.id === providerId)?.kind) : undefined;
        return this.featureStore.optionsFor(real, kind);
      },
    };
  }

  /** Apply what an unsent-composer edit changes in Settings (the defaults for new chats). */
  private async _writeNewChatDefaults(write: import("../stores/newChatDefaults").NewChatWrite): Promise<void> {
    const out = toSettingsWrite(this.featureStore.get(), write, this._newChatHelpers());
    if (Object.keys(out.features).length) await this.featureStore.set(out.features);
    // settingsManager keeps the default model (titles, subagents and other readers use it).
    if (out.model && out.model !== this.settingsManager.getSettings().model) await this.settingsManager.saveSettings({ model: out.model });
  }

  /** Once per profile: the former hidden defaults record becomes real Settings values. Failures are logged and never block start. */
  private async _migrateLegacyDefaults(): Promise<void> {
    // One attempt only: a retry on a later start would re-apply the stale record over Settings the user changed meanwhile.
    let legacy: unknown;
    try {
      legacy = readLegacySessionDefaults(this.context.globalState);
      if (legacy !== undefined) {
        const out = migrateLegacyDefaults(legacy, this.featureStore.get(), this._newChatHelpers());
        if (Object.keys(out.features).length) await this.featureStore.set(out.features);
        if (out.model) await this.settingsManager.saveSettings({ model: out.model });
      }
    } catch (error) { logError("session.defaults.migrate", error); }
    try {
      // Keep a copy of the record (never re-applied) before it is cleared.
      if (legacy !== undefined) await this.context.globalState.update("ocursor.sessionDefaults.legacyBackup", legacy);
      if (this.context.globalState.get("ocursor.sessionDefaults.v1") !== undefined || legacy !== undefined) await clearLegacySessionDefaults(this.context.globalState);
    } catch (error) { logError("session.defaults.migrate.clear", error); }
  }

  /** Model still selectable? Unknown until the first model list arrived, so nothing is rejected before that. */
  private _modelValid = (id: string): boolean => {
    if (!this._fetchedCache) return true;
    // The picker also offers fetched ids that are not enabled yet (raw ids), and those keep working for a session.
    return this._buildModelList(this._fetchedCache).some((model) => model.id === id) || this._fetchedCache.some((entry) => entry.ids.includes(id));
  };

  /** What a session shows and runs with. `convId` undefined = the new, unsent session (its values are the defaults). */
  private _resolve(convId: string | undefined, validate = false, forceUnstarted = false): ResolvedSession {
    const conv = convId ? this._store.peek(convId) : undefined;
    const composer = conv?.composer ? normalizeSessionComposer(conv.composer) : undefined;
    const resolved = resolveSession({
      conv: conv ? { ...conv, composer } : undefined,
      live: !!convId && this._sessions.has(convId),
      globals: this._globals(),
      transient: this._transient,
      modelValid: validate ? this._modelValid : undefined,
      fallbackModel: () => this._fetchedCache ? this._buildModelList(this._fetchedCache).find((model) => model.id !== "auto")?.id : undefined,
      forceUnstarted,
      reconfirm: this.featureStore.get().computerUse?.reconfirmFullAccess === true,
      confirmedThisRun: this._confirmedFull.has(convId ?? ""),
    });
    // A deleted custom persona must not stay selected: fall back to the global one, then the built-in default.
    const personas = allPersonas(this.featureStore.get().customPersonas ?? []);
    if (!personas.some((persona) => persona.id === resolved.personaId)) {
      const global = this._globals().activePersonaId;
      return { ...resolved, personaId: personas.some((persona) => persona.id === global) ? global : "default" };
    }
    return resolved;
  }

  private _modeFor(convId: string | undefined): Mode { return this._resolve(convId).mode; }

  /** Whether the desktop host can control this computer at all, and why not. */
  private _computerHostInfo(): ViewHost {
    if (!isDesktopHost()) return { available: false, reason: "not-desktop" };
    if (!getComputerHost()) return { available: false, reason: "host-unavailable" };
    // SPEC8b §4: running as administrator no longer makes computer use unavailable. The host drives only non-elevated windows
    // (enforced in policy.ts) and answers UAC prompts per the UAC prompts setting.
    try { if (configuredExecutionProfile().kind === "container") return { available: false, reason: "container" }; } catch { /* no workspace configuration: local */ }
    return { available: true };
  }

  private _sessionView(convId: string | undefined): SessionStateView {
    return viewFor(this._resolve(convId, true), this._globals(), this._computerHostInfo(), convId);
  }

  /** Tell the webview what the session on screen shows. Defaults to the active session. */
  private _sendSessionState(convId: string | undefined = this._activeId): void {
    if (!this._view) return;
    this._view.webview.postMessage({ type: "sessionState", convId, state: this._sessionView(convId) });
  }

  /** The Computer settings one session runs with (undefined settings = legacy, follows the globals). */
  private _sessionComputerConfig(convId: string): ComputerUseConfig {
    return effectiveComputerUse(this._globals().computerUse, this._resolve(convId).computer);
  }

  /** Composer edits are applied one after another, so two quick clicks cannot interleave their read-modify-write. */
  private _sessionEdit<T>(work: () => Promise<T>): Promise<T> {
    const run = this._sessionEdits.catch(() => {}).then(work);
    this._sessionEdits = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * One user edit of the composer. In an unsent session it becomes the default for new sessions; in a started one it only
   * changes that session. Returns whether the patch was accepted.
   */
  private async _applySessionSetting(target: string | null | undefined, rawPatch: SessionSettingPatch): Promise<boolean> {
    const convId = target ?? this._activeId;
    return this._sessionEdit(async () => {
      if (convId && !(await this._store.ensure(convId))) return false;
      // Unvalidated base: a model that is only temporarily missing from the list must not be rewritten by an unrelated edit.
      const resolved = this._resolve(convId, false);
      const features = this.featureStore.get();
      const result = applyPatch(
        {
          resolved, globals: this._globals(), hostAvailable: this._computerHostInfo().available, now: Date.now(), startedAt: convId ? this._store.getMetadata(convId)?.composer?.startedAt : undefined, transient: this._transient,
          personaLocked: !!convId && (() => { const c = this._store.peek(convId); return !!c && (c.steps.length > 0 || !!c.composer?.startedAt || (c.turns?.length ?? 0) > 0 || !!this._sessions.get(convId)); })(),
          knownPersona: (id) => allPersonas(features.customPersonas).some((persona) => persona.id === id),
        },
        rawPatch,
        { reconfirm: features.computerUse?.reconfirmFullAccess === true, master: features.computerUse?.enabled === true },
      );
      if (!result.ok) {
        if (/Settings/.test(result.reason)) void vscode.window.showWarningMessage(`OpenCursor: ${result.reason}`);
        this._sendSessionState(convId);
        return false;
      }
      // Turning Computer use on for a session: warm the input helper now so the first action is not a cold start.
      if (rawPatch?.computerEnabled === true) void getComputerHost()?.prewarm?.()?.catch?.(() => undefined);
      if (result.masterEnable) {
        const current = this.featureStore.get().computerUse ?? DEFAULT_COMPUTER_USE;
        if (!current.enabled) await this.featureStore.set({ computerUse: { ...current, enabled: true } });
      }
      if (result.target === "settings") {
        this._transient = result.transient && Object.keys(result.transient).length ? result.transient : undefined;
        if (result.confirmedFull) this._confirmedFull.add("");
        await this._writeNewChatDefaults(result.write);
      } else {
        await this._store.update(convId!, { composer: result.composer, ...(result.composer.personaId ? { personaId: result.composer.personaId } : {}) });
        if (result.confirmedFull) this._confirmedFull.add(convId!);
      }
      this._reevaluatePendingApprovals();
      this._sendSessionState(convId);
      return true;
    });
  }

  private async _noteModeChanged(convId: string, mode: Mode): Promise<void> {
    const composer = this._store.getMetadata(convId)?.composer;
    if (!composer || composer.mode === mode || !SESSION_MODES.includes(mode)) return;
    try { await this._store.update(convId, { composer: { ...composer, mode } }); if (convId === this._activeId) this._sendSessionState(); }
    catch (error) { logError("session.mode", error, { conversationId: convId }); }
  }

  /** The first message freezes the session's settings: from here on it no longer follows the defaults. */
  private async _snapshotComposer(convId: string, sent: { model?: string; mode?: Mode } = {}): Promise<void> {
    const conv = this._store.peek(convId);
    if (!conv || !isUnsnapshotted(conv)) return;
    const resolved = this._resolve(convId, true, true);
    // The model sent with the message is the session's choice from now on, even if the stored one comes back later.
    const composer = materialize({ ...resolved, model: sent.model ?? resolved.model, ...(sent.model ? { modelUnavailable: undefined } : {}), mode: sent.mode ?? resolved.mode }, this._globals(), Date.now());
    const confirmed = this._transient?.computerApproval === "full" || this._confirmedFull.has("");
    this._transient = undefined;
    this._confirmedFull.delete("");
    if (confirmed && composer.computer?.approval === "full") this._confirmedFull.add(convId);
    await this._store.update(convId, { composer, personaId: composer.personaId });
    // The session just left the defaults: tell the composer so it shows the session as started.
    if (convId === this._activeId) this._sendSessionState(convId);
  }

  /**
   * The effective approval policy of a session: the global policy (modes, allow/deny patterns), with the session's composer preset
   * applied over the modes. undefined = the global policy alone (legacy callers); null = the new, unsent session.
   * Allow/deny patterns stay global and authoritative for every preset; the computer rule only ever follows the computer approval.
   */
  private _approvalPolicy(convId?: string | null): ApprovalPolicy {
    const globals = this._globals();
    if (convId === undefined) return buildApprovalPolicy(globals.approvalPolicy, undefined, globals.computerUse.approval ?? "ask");
    const resolved = this._resolve(convId ?? undefined);
    return buildApprovalPolicy(globals.approvalPolicy, resolved.agentApproval, effectiveComputerUse(globals.computerUse, resolved.computer).approval, resolved.agentRules);
  }

  /** The composer's approval preset applies to the session on screen (or to the new-session defaults). Global modes are Settings' business. */
  private async _setApprovalPreset(preset: unknown, convId: string | null | undefined = this._activeId) {
    if (preset !== "ask" && preset !== "review" && preset !== "allow" && preset !== "custom") return;
    await this._applySessionSetting(convId, { agentApproval: preset as AgentApprovalPreset });
  }

  /** Drop one model's option overlay of a session (or of the defaults for an unsent one). */
  private async _resetSessionModelOptions(convId: string | undefined, modelId: string): Promise<void> {
    if (!modelId) return;
    await this._sessionEdit(async () => {
      if (convId && !(await this._store.ensure(convId))) return;
      const resolved = this._resolve(convId);
      // An unsent session shows the global options: the global reset (resetModelOptions case) already cleared them.
      if (resolved.started && convId) {
        const composer = this._store.getMetadata(convId)?.composer;
        if (composer?.modelOptions?.[modelId]) {
          const { [modelId]: _removed, ...rest } = composer.modelOptions;
          await this._store.update(convId, { composer: { ...composer, modelOptions: Object.keys(rest).length ? rest : undefined } });
        }
      }
      this._sendSessionState(convId);
    });
  }

  /** Evaluate the approval policy of a session (global when no session is given) for a tool call. */
  private _evaluatePolicy(toolName: string, input: any, root = getWorkspaceRoot(), convId?: string | null): "allow" | "ask" | "deny" {
    // The directory each shell session of the conversation remembers (after `cd`): a Shell command is judged from there.
    return evaluateApproval(this._approvalPolicy(convId), toolName, input, root, { shellCwds: shellSessionCwds(convId) });
  }

  /** Handle the webview's decision on a pending approval (optionally updating global policy). */
  private async _resolveApproval(data: { requestId: string; approve?: boolean; pattern?: string; addPattern?: "allow" | "deny"; setMode?: ApprovalMode; setComputerApproval?: ComputerApprovalMode }) {
    for (const [, session] of this._everySession()) {
      const p = session.pendingApprovals.get(data.requestId);
      if (!p) continue;
      const { info } = p;

      // Computer use has its own settings; the generic allow/deny lists and modes do not apply to it.
      if (info.consent || info.actionType === "computer") {
        const current = this.featureStore.get().computerUse;
        if (!current) return;
        if (info.consent) {
          if (data.approve === undefined) return;
          // "Always allow <app>": persist the trusted app name from the card (never a renderer-supplied pattern).
          if (data.approve === true && data.addPattern === "allow" && info.consent.kind === "app" && info.consent.app) {
            const own = this._resolve(info.convId).computer;
            if (own?.approval === "custom") {
              // A Custom session keeps its own app lists: the trusted app joins this session's allowed apps, not the global list.
              const custom = own.custom ?? customFromGlobal(current);
              await this._applySessionSetting(info.convId, { computerCustom: { ...custom, allowedApps: normalizeAppList([...custom.allowedApps, info.consent.app]) } });
            } else {
              await this.featureStore.set({ computerUse: { ...current, allowedApps: normalizeAppList([...current.allowedApps, info.consent.app]) } });
            }
            this._consentAlways.add(info.requestId);
          }
        } else if ((data.setComputerApproval === "new-apps" || data.setComputerApproval === "auto" || data.setComputerApproval === "ask") && data.setComputerApproval !== this._sessionComputerConfig(info.convId).approval) {
          // The card's menu changes this session's approval only (the Settings default stays as it is).
          await this._applySessionSetting(info.convId, { computerApproval: data.setComputerApproval });
        }
        if (data.approve !== undefined) p.resolve(!!data.approve);
        return;
      }

      // Persist policy changes first (pattern additions / mode change → Behavior tab).
      const features = this.featureStore.get();
      const ownSession = this._resolve(info.convId);
      // A session with its own Custom rules edits those (the card is that session's business); every other session edits the global rules.
      const ownRules = ownSession.agentApproval === "custom" && ownSession.agentRules && (AGENT_RULE_TYPES as readonly string[]).includes(info.actionType) ? ownSession.agentRules : undefined;
      const policy: ApprovalPolicy = { ...DEFAULT_APPROVAL, ...(features.approvalPolicy ?? {}), ...(ownRules ?? {}) };
      const rule = { ...(policy[info.actionType] ?? DEFAULT_APPROVAL[info.actionType]) };
      let changed = false;
      if (data.setMode && rule.mode !== data.setMode) {
        rule.mode = data.setMode;
        changed = true;
      }
      if (data.pattern?.trim()) {
        const key = data.addPattern === "deny" ? "denylist" : "allowlist";
        if (!rule[key].includes(data.pattern.trim())) {
          rule[key] = [...rule[key], data.pattern.trim()];
          changed = true;
        }
      }
      if (changed && ownRules) {
        await this._applySessionSetting(info.convId, { agentRules: { ...ownRules, [info.actionType as AgentRuleType]: rule } as AgentRules });
      } else if (changed) {
        await this.featureStore.set({ approvalPolicy: { ...policy, [info.actionType]: rule } });
        // The card edits the per-action rules, so the session follows them (Custom) instead of a uniform preset.
        if (data.setMode) await this._applySessionSetting(info.convId, { agentApproval: "custom" });
      }

      if (data.approve !== undefined) {
        p.resolve(!!data.approve);
      } else {
        // Only the policy changed — re-evaluate; keep asking if still "ask".
        const decision = this._evaluatePolicy(info.toolName, info.input, this._policyRoot(info.convId), info.convId);
        if (decision !== "ask") p.resolve(decision === "allow");
      }
      return;
    }
  }

  /**
   * Resolve the active provider (Providers tab) into the connection details a
   * request needs. Falls back to the legacy General-tab settings when no
   * provider is configured/active.
   */
  /** Kind-scoped modelOptions key ("<kind>:<id>") for a scoped picker id, so the
   *  same model id keeps separate option state per provider (anthropic vs claude-code). */
  private _optionsKeyFor(scopedId: string): string {
    const sep = scopedId.indexOf("::");
    const realId = sep >= 0 ? scopedId.slice(sep + 2) : scopedId;
    const providerId = sep >= 0 ? scopedId.slice(0, sep) : undefined;
    if (!providerId) return realId;
    const kind = providerId.startsWith("__oauth__:")
      ? providerId.slice("__oauth__:".length)
      : this.featureStore.get().providers.find((p) => p.id === providerId)?.kind;
    return kind ? `${kind}:${realId}` : realId;
  }

  /** Current selectable providers; explicit empty/disabled key pools cannot serve chat. */
  private _enabledProviders(): ProviderConfig[] {
    const features = this.featureStore.get();
    return features.providers.filter(provider => {
      if (!providerEnabled(provider)) return false;
      const preset = PROVIDER_PRESETS[provider.kind];
      if (preset?.noAuth && provider.id === `popular:${provider.kind}`
        && provider.baseUrl.replace(/\/+$/, "") === preset.baseUrl.replace(/\/+$/, "")) return true;
      // Absent metadata is the original single-secret/custom anonymous contract.
      if (provider.apiKeys === undefined) return provider.hasKey !== false || !provider.id.startsWith("popular:");
      return provider.apiKeys.some(key => key.enabled !== false && key.hasKey !== false
        && (key.id === provider.id || key.id.startsWith(`${provider.id}:key:`)));
    });
  }

  /** Whether a model id maps to a managed local llama.cpp model. */
  private _localModel(modelId: string) {
    const scope = modelId.includes("::") ? modelId.slice(0, modelId.indexOf("::")) : undefined;
    if (scope && scope !== "llamacpp") return undefined;
    const bare = stripModelScope(modelId);
    return this.featureStore.get().llamacppModels.find((m) => m.id === modelId || m.id === bare);
  }

  /**
   * Resolve the provider that serves a given model id into connection details.
   * For local models, pass `{ load: true }` to spawn the server if not already
   * running; otherwise the URL is returned without starting it.
   */
  private async _resolveProviderForModel(modelId: string, opts?: { load?: boolean }): Promise<{ baseUrl: string; apiKey: string; apiKeyPool?: ApiKeyPool; model: string; anthropic: boolean; providerId?: string; oauthKind?: oauth.OAuthKind }> {
    const settings = this.settingsManager.getSettings();
    const features = this.featureStore.get();
    const enabled = this._enabledProviders();
    // Picker ids are provider-scoped composites ("<providerId>::<modelId>") so the
    // same model from different providers stays distinct. Split → route exactly.
    const sep = modelId.indexOf("::");
    const scopedProvider = sep >= 0 ? modelId.slice(0, sep) : undefined;
    modelId = stripModelScope(modelId);
    // OAuth account model: route by the exact scoped account kind when present,
    // else fall back to the model→kind map (legacy / bare ids).
    const oauthKind = (scopedProvider?.startsWith("__oauth__:")
      ? (scopedProvider.slice("__oauth__:".length) as oauth.OAuthKind)
      : scopedProvider && isOAuthProviderKind(scopedProvider)
        ? (scopedProvider as oauth.OAuthKind)
        : undefined) ?? (!scopedProvider ? this._oauthModelKind.get(modelId) : undefined);
    if (oauthKind) {
      if (!isOAuthProviderKind(oauthKind) || !oauth.isConnected(oauthKind)) throw new Error("Selected account provider is unavailable or disabled. Connect an enabled account.");
      return { baseUrl: "", apiKey: "", model: modelId, anthropic: false, providerId: oauthKind, oauthKind };
    }
    // Local llama.cpp model: served by the extension's own server, no provider
    // entry required. Ensure it's loaded, then point at its local /v1 endpoint.
    const local = features.llamacppModels.find((m) => m.id === modelId);
    if (local && (!scopedProvider || scopedProvider === "llamacpp")) {
      if (opts?.load) await ensureLoaded(local, features.llamacppConfig);
      // llama-server's /v1 serves the loaded model regardless of the id sent,
      // but pass the gguf basename so logs/aliases line up.
      return { baseUrl: serverUrlFor(local, features.llamacppConfig), apiKey: "", model: local.file || modelId, anthropic: false, providerId: "llamacpp" };
    }
    // Locally-pulled Ollama model: served by the daemon's /v1, no provider entry.
    if ((!scopedProvider || scopedProvider === "ollama") && this._ollamaModelIds.has(modelId)) {
      return { baseUrl: ollama.ollamaOpenAIBase(), apiKey: "", model: modelId, anthropic: false, providerId: "ollama" };
    }
    // 0) Provider-scoped composite id → route to that exact provider.
    let prov: ProviderConfig | undefined;
    if (scopedProvider) {
      prov = enabled.find((p) => p.id === scopedProvider);
      if (!prov) throw new Error(`Selected provider "${scopedProvider}" is unavailable or disabled. Select an enabled provider.`);
    }
    // 1) Catalog/custom model → its tagged provider, else first of matching kind.
    const def = this.featureStore.allModels().find((m) => m.id === modelId);
    if (!prov && def) {
      if (def.providerId) {
        prov = enabled.find((p) => p.id === def.providerId);
        if (!prov) throw new Error(`Selected provider "${def.providerId}" is unavailable or disabled. Select an enabled provider.`);
      }
      // Catalog models only route to popular (built-in) providers by kind.
      if (!prov) prov = enabled.find((p) => p.id.startsWith("popular:") && kindMatches(def.kind, p.kind));
    }
    // 1b) A fetched ID also works on the exact provider that advertised it.
    if (!prov) {
      const pid = this._modelProvider.get(modelId);
      if (pid) prov = enabled.find((p) => p.id === pid);
    }
    if (!prov && def) {
      throw new Error(`No enabled provider serves "${modelId}". Connect its provider or select a model advertised by your configured endpoint.`);
    }
    // 2) Otherwise first enabled provider.
    if (!prov) prov = enabled[0];
    if (prov) {
      const apiKey = prov.apiKeys === undefined ? (await this.settingsManager.getProviderKey(prov.id)) || "" : "";
      return { baseUrl: prov.baseUrl, apiKey, apiKeyPool: providerApiKeyPool(prov, this.featureStore, this.settingsManager), model: modelId, anthropic: prov.kind === "anthropic", providerId: prov.id };
    }
    // No provider configured at all — surface a clear error downstream.
    return { baseUrl: "", apiKey: "", model: modelId, anthropic: false };
  }

  /** Context window for a model: llama.cpp ctx length, else the model's
   *  max_context option ("200k"/"1m"…), else a safe 200k default. */
  private _contextTokensFor(modelId: string, oauthKind?: string, chosen?: Parameters<typeof overlayModelOptions>[1]): number {
    const f = this.featureStore.get();
    const bare = stripModelScope(modelId);
    const m = this._localModel(modelId);
    if (m) return effectiveContextLength(m, f.llamacppContextLength);
    // The option picked for this chat (e.g. 1m in the model menu) wins over the saved default.
    const opt = overlayModelOptions(this.featureStore.optionsFor(bare, oauthKind), chosen).find((o) => o.key === "max_context")?.value;
    return parseContextLabel(opt) || 128_000;
  }

  /** Build the picker model list from ALL enabled providers. */
  private _buildModelList(fetched: { providerId: string; ids: string[] }[]): ModelDef[] {
    const features = this.featureStore.get();
    const enabled = this._enabledProviders();
    // Saved choices include explicitly enabled models. Newly shipped catalog
    // defaults also appear; any explicit disabledModels entry takes precedence.
    // Empty set = legacy/fresh config → fall back to "all catalog enabled".
    const enabledSet = new Set(features.enabledModels?.length ? features.enabledModels : this.featureStore.allModels().filter((m) => m.enabled !== false).map((m) => m.id));
    // Only catalog models enabled by default count as auto-on for fetched/OAuth ids.
    const catalogIds = new Set(MODEL_CATALOG.filter((m) => m.enabled !== false).map((m) => m.id));
    // Explicit user opt-outs always win (Models page toggle-off of a catalog default).
    const disabledSet = new Set(features.disabledModels ?? []);
    // Entries may be scoped (`<provider>::<id>`, one provider) or bare (legacy, every provider). A scoped entry
    // decides for its provider; only without one does the bare entry apply.
    const shown = (scoped: string, id: string): boolean => {
      if (disabledSet.has(scoped)) return false;
      if (enabledSet.has(scoped)) return true;
      if (disabledSet.has(id)) return false;
      return enabledSet.has(id) || catalogIds.has(id);
    };
    // Local models (llama.cpp / Ollama) are shown unless explicitly disabled.
    const disabledLocal = new Set(features.disabledLocalModels ?? []);
    const out: ModelDef[] = [];
    const llamacppModels = features.llamacppModels ?? [];
    const seen = new Set<string>();
    // Catalog/default models served by an enabled provider of matching kind.
    for (const m of this.featureStore.allModels()) {
      // Catalog models default-on; only filter when explicitly disabled.
      // Custom models tagged to a specific provider route there; else by kind.
      // Catalog models only match popular (built-in) providers — a custom
      // "OpenAI-compatible" endpoint serves its own fetched models, not the catalog.
      const prov = m.providerId ? enabled.find((p) => p.id === m.providerId)
        : enabled.find((p) => p.id.startsWith("popular:") && kindMatches(m.kind, p.kind));
      if (!prov || !shown(`${prov.id}::${m.id}`, m.id)) continue;
      out.push({ ...m, id: `${prov.id}::${m.id}`, modelId: m.id, options: this.featureStore.optionsFor(m.id, prov.kind), group: "default", providerId: prov.id, providerName: prov.name });
      seen.add(`${prov.id}::${m.id}`);
    }
    // Most OAuth catalogs supplement discovery. Antigravity's advertised IDs
    // are authoritative because model availability varies by account project.
    for (const { providerId, ids } of fetched) {
      if (!providerId.startsWith("__oauth__:")) continue;
      const kind = providerId.slice("__oauth__:".length) as oauth.OAuthKind;
      if (!isOAuthProviderKind(kind) || !oauth.isConnected(kind)) continue;
      const label = oauth.OAUTH_LABEL[kind];
      const base = kind;
      const available = kind === "antigravity" ? new Set(ids) : undefined;
      for (const m of this.featureStore.allModels()) {
        if (m.providerId ? m.providerId !== `oauth:${kind}` : !kindMatches(m.kind, kind)) continue;
        if (available && !available.has(m.id)) continue;
        const pid = `${providerId}::${m.id}`;
        if (seen.has(pid) || !shown(pid, m.id)) continue;
        out.push({ ...m, id: pid, modelId: m.id, options: this.featureStore.optionsFor(m.id, kind), group: "other", providerId, providerName: label, kind: base as ModelDef["kind"] });
        seen.add(pid);
      }
    }
    // Fetched curated models per provider. Ollama models are surfaced as local
    // models in their own group (shown unless disabled), not the allowlist.
    for (const { providerId, ids } of fetched) {
      // OAuth account models (Claude Code / Codex): own group, toggle via disabledLocal.
      if (providerId.startsWith("__oauth__:")) {
        const kind = providerId.slice("__oauth__:".length) as oauth.OAuthKind;
        if (!isOAuthProviderKind(kind) || !oauth.isConnected(kind)) continue;
        const label = oauth.OAUTH_LABEL[kind];
        const base = kind;
        for (const id of ids) {
          const pid = `${providerId}::${id}`;
          if (seen.has(pid)) continue;
          // Account models are disabled by default unless explicitly enabled,
          // except for curated catalog entries that are default-on.
          if (!shown(pid, id)) continue;
          // Kind-scoped lookup: prefer a def declared for this OAuth kind, then
          // the base API kind — so the same id can have per-provider names/options.
          out.push({ id: pid, modelId: id, name: this.featureStore.nameFor(id, kind), kind: base as ModelDef["kind"], options: this.featureStore.optionsFor(id, kind), group: "other", providerId, providerName: label });
          seen.add(pid);
        }
        continue;
      }
      // Synthetic Ollama entry (or an explicit ollama-kind provider): local group.
      const ollamaProv = enabled.find((p) => p.kind === "ollama");
      const isOllama = providerId === "__ollama__" || ollamaProv?.id === providerId;
      if (isOllama) {
        for (const id of ids) {
          const pid = `ollama::${id}`;
          if (seen.has(pid) || disabledLocal.has(id)) continue;
          out.push({ id: pid, modelId: id, name: id, kind: "ollama", options: this.featureStore.optionsFor(id, "ollama"), group: "default", providerId: "ollama", providerName: "Local (Ollama)" });
          seen.add(pid);
        }
        continue;
      }
      const prov = enabled.find((p) => p.id === providerId);
      if (!prov) continue;
      for (const id of ids) {
        const pid = `${prov.id}::${id}`;
        if (seen.has(pid)) continue;
        // Fetched provider models are disabled by default unless explicitly enabled
        // (or already in the curated catalog).
        if (!shown(pid, id)) continue;
        out.push({ id: pid, modelId: id, name: this.featureStore.nameFor(id, prov.kind), kind: prov.kind, options: this.featureStore.optionsFor(id, prov.kind), group: "other", providerId: prov.id, providerName: prov.name });
        seen.add(pid);
      }
    }
    // Local llama.cpp models are selectable unless disabled — no provider entry
    // needed. Selecting one auto-loads its server and routes to local /v1.
    for (const m of llamacppModels) {
      const pid = `llamacpp::${m.id}`;
      if (seen.has(pid)) continue;
      if (disabledLocal.has(m.id)) continue;
      // Expose the effective ctx so the composer ring's total matches what the trimmer uses.
      const ctx = effectiveContextLength(m, features.llamacppContextLength);
      const ctxLabel = ctx >= 1_000_000 ? `${ctx / 1_000_000}m` : `${Math.round(ctx / 1000)}k`;
      out.push({ id: pid, modelId: m.id, name: m.name, kind: "llamacpp", options: [{ key: "max_context", label: "Context", type: "select", values: [ctxLabel], value: ctxLabel }], group: "default", providerId: "llamacpp", providerName: "Local (llama.cpp)" });
      seen.add(pid);
    }
    return out;
  }

  /**
   * Bare model ids the given provider/OAuth account can actually serve. Used to
   * reject subagent model slugs the agent invented or borrowed from another provider.
   */
  private _modelsForProvider(providerId?: string, oauthKind?: oauth.OAuthKind): string[] {
    const list = this._buildModelList(this._fetchedCache ?? []);
    const wanted = oauthKind ? `__oauth__:${oauthKind}` : providerId;
    if (!wanted) return [];
    return [...new Set(list.filter((m) => m.providerId === wanted).map((m) => m.modelId || stripModelScope(m.id)))];
  }

  /** Auto mode: ask the judge model to choose an enabled model for the task. */
  private async _resolveAutoModel(task: string): Promise<string> {
    const features = this.featureStore.get();
    const candidates = this._buildModelList(this._fetchedCache ?? []).map((m) => m.id).filter((id) => id !== "auto");
    if (candidates.length === 0) return this.settingsManager.getSettings().model || "";
    if (candidates.length === 1) return candidates[0];
    const judge = features.autoJudgeModel || candidates[0];
    try {
      const jprov = await this._resolveProviderForModel(judge);
      // Local judge whose server isn't running would need a full model load just
      // to route — not worth it; fall back to the first candidate instead.
      const judgeIsLocal = !!this._localModel(judge);
      if (judgeIsLocal && !isRunning(stripModelScope(judge))) return candidates[0];
      if (!jprov.oauthKind && !jprov.baseUrl) return candidates[0]; // unroutable judge
      const picked = await pickModel(jprov.baseUrl, jprov.apiKey, jprov.model, candidates, task, jprov.anthropic, jprov.oauthKind, {
        apiKeyPool: jprov.apiKeyPool,
        onUsage: (event) => {
          if (this.featureStore.get().trackUsage !== false) void recordUsage(event.model ?? jprov.model, event.promptTokens ?? 0, event.completionTokens ?? 0, event);
        },
      });
      if (picked && candidates.includes(picked)) return picked;
      // Judge may reply with a bare model id (no provider scope) — match it.
      const scoped = candidates.find((c) => stripModelScope(c) === stripModelScope(picked));
      if (scoped) return scoped;
    } catch {
      // fall through to default
    }
    return candidates[0];
  }

  /**
   * Publish a fetched id map to the webview + routing tables.
   * Rebuilds ModelDef options from featureStore (cheap, no network).
   */
  private _publishFetched(fetched: { providerId: string; ids: string[] }[]) {
    this._ollamaModelIds = new Set(fetched.find((f) => f.providerId === "__ollama__")?.ids ?? []);
    this._oauthModelKind = new Map();
    for (const { providerId, ids } of fetched) {
      if (!providerId.startsWith("__oauth__:")) continue;
      const kind = providerId.slice("__oauth__:".length) as oauth.OAuthKind;
      if (!isOAuthProviderKind(kind) || !oauth.isConnected(kind)) continue;
      for (const id of ids) if (!this._oauthModelKind.has(id)) this._oauthModelKind.set(id, kind);
    }
    this._modelProvider = new Map();
    for (const { providerId, ids } of fetched) {
      if (providerId === "__ollama__" || providerId.startsWith("__oauth__:")) continue;
      for (const id of ids) if (!this._modelProvider.has(id)) this._modelProvider.set(id, providerId);
    }
    const allIds = [...new Set(fetched.flatMap((f) => f.ids))];
    const modelList = this._buildModelList(fetched);
    // Only the retired "auto" choice is migrated. A default that is missing from the current list is never
    // overwritten: an unreachable provider, an account still loading or a stale cache would replace it for good.
    // The session view shows the fallback (and says so) until the model is back or the user picks another.
    const settings = this.settingsManager.getSettings();
    if (settings.model === "auto" && modelList.length) {
      settings.model = modelList[0].id;
      void this.settingsManager.saveSettings(settings).then(() => {
        this._view?.webview.postMessage({ type: "modelSelected", model: settings.model });
      });
    }
    const message = { type: "modelsFetched", models: allIds, modelList, ...(this._modelStatus ? { status: this._modelStatus } : {}) };
    const payload = JSON.stringify(message);
    if (payload === this._lastModelsPayload) return;
    this._lastModelsPayload = payload;
    this._view?.webview.postMessage(message);
    // A stored model that is no longer listed shows the default until the user picks another one.
    this._sendSessionState();
  }

  /**
   * Paint what the registry has now, then refresh: always on an explicit request (force),
   * otherwise only when the data is older than the registry's staleness window.
   */
  private async _handleFetchModels(force = false) {
    this._lastModelsPayload = "";
    this._publishFetched(this._fetchedCache || []);
    await refreshAllModels({ force }).catch(() => undefined);
  }

  private async _browseAttachments() {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: "Attach",
      filters: { Attachments: ["png", "jpg", "jpeg", "gif", "webp", "txt", "md", "json", "ts", "tsx", "js", "jsx", "py", "css", "html", "pdf"] },
    });
    if (!uris || uris.length === 0) {
      return;
    }
    const attachments: Attachment[] = [];
    for (const uri of uris) {
      try {
        const name = uri.path.split("/").pop() || "file";
        const ext = name.split(".").pop()?.toLowerCase() || "";
        if (ext === "pdf") {
          // The Read tool parses PDFs: attach a reference to the path instead of the bytes.
          attachments.push({ id: `a_${Date.now()}_${attachments.length}`, name, mime: "application/pdf", data: `PDF document at ${uri.fsPath}. Use the Read tool on this path to read its text.`, kind: "text" });
          continue;
        }
        const bytes = await vscode.workspace.fs.readFile(uri);
        const imageExt: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
        if (imageExt[ext]) {
          const b64 = Buffer.from(bytes).toString("base64");
          attachments.push({ id: `a_${Date.now()}_${attachments.length}`, name, mime: imageExt[ext], data: `data:${imageExt[ext]};base64,${b64}`, kind: "image" });
        } else {
          const text = Buffer.from(bytes).toString("utf8");
          attachments.push({ id: `a_${Date.now()}_${attachments.length}`, name, mime: "text/plain", data: text, kind: "text" });
        }
      } catch {
        // skip unreadable file
      }
    }
    if (attachments.length) {
      this._view?.webview.postMessage({ type: "attachmentsPicked", attachments });
    }
  }

  private _handleMessage(
    text: string,
    attachments?: Attachment[],
    edit?: { convId?: string | null; fromIndex?: number; model?: string; mode?: string; revertFiles?: boolean; runId?: string; notification?: string },
  ) {
    const id = edit?.convId === undefined ? this._activeId : edit.convId;
    return withWorkspaceRoot(this._scopeFor(id), () => this._handleMessageInWorkspace(text, attachments, edit));
  }

  private async _handleMessageInWorkspace(
    text: string,
    attachments?: Attachment[],
    edit?: { convId?: string | null; fromIndex?: number; model?: string; mode?: string; revertFiles?: boolean; runId?: string; notification?: string },
  ) {
    if (!text.trim() && (!attachments || attachments.length === 0)) {
      vscode.window.showWarningMessage("OpenCursor: Message cannot be empty");
      return;
    }

    // Capture routing before any asynchronous work; switching tabs cannot retarget a send.
    let convId = edit?.convId !== undefined ? edit.convId ?? undefined : this._activeId;
    const selectedAtSubmit = this._activeId;
    const preResolved = this._resolve(convId, true);
    const submittedMode = (edit?.mode ?? preResolved.mode) as Mode;
    const submittedModel = edit?.model ?? (preResolved.model || this.settingsManager.getSettings().model);
    const queueRunStopped = () => !!edit?.runId && !!convId && (this._disposed || this._queuePaused.has(convId)
      || !this._store.getMetadata(convId)?.queue?.some(item => item.id === edit.runId && item.status === "running"));
    if (convId && (this._deleting.has(convId) || !this._store.has(convId))) return;
    if (queueRunStopped()) return "cancelled";
    const blocked = convId ? this._store.unrunnableReason(convId) : undefined;
    if (blocked) {
      this._view?.webview.postMessage({ type: "error", convId, message: blocked });
      return;
    }
    // Resolved before anything running is touched: a typo or a failing prompt server must not stop the current run.
    // "/compact [focus]" summarizes the stored context and ends without a model reply; "/name args" of a custom command
    // sends its expanded template. The transcript keeps what the user typed.
    const typed = edit?.notification || !text.startsWith("/") ? null : parseSlashInvocation(text);
    const forceCompact = typed?.name === "compact" ? { instructions: typed.args || undefined } : undefined;
    const resolvedCommand = typed && !forceCompact ? await resolveSlashCommandAsync(text, await this._slashCommands()) : null;
    if (resolvedCommand?.error !== undefined) {
      // A command whose arguments are wrong or whose server failed never reaches the model.
      void vscode.window.showWarningMessage(`OpenCursor: ${resolvedCommand.error}`);
      // A queued request records the reason on its item instead of failing with a generic message.
      if (edit?.runId) throw new Error(resolvedCommand.error);
      return;
    }
    const existing = convId ? this._sessions.get(convId) : undefined;
    if (existing) {
      if (!existing.settled) this._cancelSession(convId!);
      await existing.done;
      if (this._deleting.has(convId!)) return;
    }

    // Mentions live IN the text as self-contained tokens "@[kind:name](path)",
    // so they survive edits/reloads. Parse them out and resolve into context
    // blocks appended to the prompt. Best-effort; failures are skipped.
    const docSources = this.featureStore.get().docSources ?? [];
    // A notification is machine text (command output, another agent's words): nothing in it is a mention.
    const mentions = edit?.notification ? [] : parseMentionTokens(text) as HostMentionItem[];
    const customCommand = resolvedCommand && resolvedCommand.prompt !== undefined ? { command: resolvedCommand.command, prompt: resolvedCommand.prompt } : null;
    if (convId) this._notificationStreak.set(convId, edit?.notification ? (this._notificationStreak.get(convId) ?? 0) + 1 : 0);

    // Editing an earlier message: truncate persisted turns + model history to
    // that point, and optionally revert still-pending file edits made after it.
    if (edit?.fromIndex != null && convId && this._store.has(convId)) {
      // Children first: a live one could still write files after the revert, and its buffered events would restore the old transcript.
      await Promise.race([Promise.allSettled(this._stopDetached(convId)), new Promise(resolve => setTimeout(resolve, 3000))]);
      if (edit.revertFiles) this._warnUnreverted(await pendingChanges.rejectAllSettled({ conversationId: convId, fromTurnIndex: edit.fromIndex }));
      await this._truncateConversation(convId, edit.fromIndex);
    }
    const settings = this.settingsManager.getSettings();
    let modelId = submittedModel;
    // Auto mode is hidden for now; a lingering "auto" selection (or empty)
    // resolves to the first enabled model. (Judge-based routing kept in
    // _resolveAutoModel for when Auto returns.)
    if (modelId === "auto" || !modelId) {
      modelId = this._buildModelList(this._fetchedCache ?? []).find((m) => m.id !== "auto")?.id || modelId;
    }
    // A command's "model:" applies to its own turn when that model is offered; an unknown one is ignored.
    if (customCommand?.command.model) {
      const wanted = customCommand.command.model.toLowerCase();
      const offered = this._buildModelList(this._fetchedCache ?? []).find((m) => m.id.toLowerCase() === wanted || m.id.toLowerCase().endsWith("::" + wanted));
      if (offered) modelId = offered.id;
    }
    // Resolve connection details without starting a local server yet — we want
    // the chat UI to show a "loading model" state while it boots (below).
    const prov = await this._resolveProviderForModel(modelId, { load: false });
    if (queueRunStopped()) return "cancelled";
    const apiKey = prov.apiKey;

    // Only Anthropic's own API requires a key; a custom Claude-compatible endpoint may accept requests without one.
    if (!apiKey && !prov.apiKeyPool && prov.anthropic && /anthropic\.com/i.test(prov.baseUrl)) {
      vscode.window.showErrorMessage("OpenCursor: Missing API key. Please open settings to add one.");
      this._view?.webview.postMessage({
        type: "error",
        convId,
        message: "Missing API Key. Provide it in Settings.",
      });
      return;
    }

    // Expand the mentions now that the provider is known (a chat-only model cannot call the MCP tools a mention points at).
    let mentionContext = "";
    if (mentions.length) {
      mentionContext = await resolveMentions(mentions, text, docSources, {
        summarize: (convId) => {
          const conv = this._store.peek(convId);
          if (!conv) return undefined;
          return turnsToTranscript(conv.turns, 6000);
        },
      }, { ...this._mentionEnv(), chatOnly: !!prov.oauthKind && !supportsOAuthTools(prov.oauthKind), mcpCallable: (submittedMode === "agent" || submittedMode === "debug") && configuredExecutionProfile().kind !== "container" }).catch(() => "");
    }

    // A new chat gets its record once; existing/background sends retain their target.
    const created = !convId;
    if (!convId) {
      const conv = await this._store.create(this._resolve(undefined).personaId);
      convId = conv.id;
      if (this._activeId === selectedAtSubmit) this._activeId = conv.id;
    }
    // The first message freezes the session's composer settings (no-op for a session that already started).
    await this._snapshotComposer(convId, { model: submittedModel, mode: submittedMode });
    await this._flushSide(convId);
    const storedConversation = this._store.peek(convId);
    const isFirstMessage = (storedConversation?.steps.length ?? 0) === 0;
    this._dropFollowUps(convId);
    if (isFirstMessage) {
      const fallback = text.trim() ? titleFromText(renderMentionTokens(text)) : attachments?.length ? `${attachments.length} attachment(s)` : "New chat";
      // A title the user typed survives (nobody can rename an unsent chat, but a queued/forked record may carry one).
      if (storedConversation?.titleSource !== "user") await this._store.update(convId, { title: fallback });
    }
    if (queueRunStopped()) return "cancelled";
    // The loop appends to its own array; the steps themselves are shared with the store (they are replaced, never edited).
    let history = storedConversation ? [...storedConversation.steps] : [];
    // Subagents still working from an earlier run keep updating their own state: a later run must share it, not a stored copy.
    const contextState = this._detached.get(convId)?.state ?? snapshotContextState(storedConversation?.contextState) ?? {};

    // Host owns the authoritative UI turns: seed from persisted turns + this
    // user message, then accumulate streamed events below. The webview is just a
    // renderer, so closing/moving/reopening it never loses or breaks the run.
    const seededTurns: Turn[] = [
      ...(storedConversation?.turns ?? []),
      { role: "user" as const, text, attachments: attachments?.length ? (attachments as any) : undefined, model: modelId, mode: submittedMode, ...(edit?.notification ? { notification: edit.notification } : {}) },
    ];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const session: RunSession = {
      done, resolveDone,
      abort: new AbortController(),
      subagentAborts: new Map(),
      pendingQuestions: new Map(),
      pendingApprovals: new Map(),
      turns: applyEvent(seededTurns, { type: "run-status", status: "running" }),
      history,
      contextState,
      inbox: [],
      wakers: new Set(),
    };
    this._sessions.set(convId, session);

    const features = this.featureStore.get();
    const mode = submittedMode;
    // beforeSubmit hooks may veto the prompt entirely.
    {
      const veto = edit?.notification ? undefined : await runBlockingHooks(features.hooks, "beforeSubmit", { prompt: text }, undefined, session.abort.signal);
      if (veto || session.abort.signal.aborted) {
        this._sessions.delete(convId);
        session.resolveDone();
        this._view?.webview.postMessage({ type: "agentEvent", convId, event: { type: "run-status", status: "cancelled" } });
        if (!session.abort.signal.aborted) vscode.window.showWarningMessage(`OpenCursor: prompt blocked by hook — ${veto}`);
        return;
      }
    }

    // Only deliver events to the webview when this conversation is on screen.
    // High-frequency stream events are coalesced so postMessage + applyEvent
    // cannot stall the extension host (looks like stuck tools/subagents).
    type PendingUi = { event: AgentEvent; apply: boolean };
    const uiPending = new Map<string, PendingUi>();
    let uiTimer: ReturnType<typeof setTimeout> | undefined;
    const flushUi = () => {
      uiTimer = undefined;
      if (!uiPending.size) return;
      const batch = [...uiPending.values()];
      uiPending.clear();
      for (const { event, apply } of batch) {
        if (apply && !session.released) {
          session.turns = applyEvent(session.turns, event as unknown as SharedAgentEvent);
          this._schedulePersistTurns(convId, session);
        }
        this._postAgentEvent(convId, event);
      }
    };
    // runAgent already coalesces deltas per stream policy before they get here,
    // so this layer only needs to absorb bursts (retries, parallel subagents)
    // without adding a second full interval of latency to every token.
    const scheduleUi = () => {
      if (!uiTimer) uiTimer = setTimeout(flushUi, 16);
    };
    let finalStatus: "finished" | "cancelled" | "error" = "finished";
    let reachedLimit = false;
    const emit = (event: AgentEvent) => {
      // A subagent that outlived this run still reports into the conversation, which another run may own by now.
      if (session.settled && (event.type === "subagent-event" || event.type === "tool-call-progress" || ((event.type === "tool-call-started" || event.type === "tool-call-completed") && /\.w\d+$/.test(event.callId)))) { this._sideEvent(convId, event); return; }
      if (event.type === "error") {
        SidebarProvider.log.appendLine(`[${new Date().toISOString()}] [agent] ${event.message}`);
      } else if (event.type === "retry") {
        SidebarProvider.log.appendLine(`[${new Date().toISOString()}] [retry ${event.attempt}/${event.max}] ${event.error}`);
      }
      // Maintain authoritative host turns from the same reducer the UI uses, then
      // persist (throttled) so any webview reload restores the live state exactly.
      const ev = event as unknown as SharedAgentEvent;
      if (ev.type === "max-steps") reachedLimit = true;

      // Coalesce stream deltas before applying / posting.
      if (ev.type === "text-delta") {
        const prev = uiPending.get("text");
        if (prev && (prev.event as SharedAgentEvent).type === "text-delta") {
          const p = prev.event as Extract<AgentEvent, { type: "text-delta" }>;
          uiPending.set("text", {
            event: { type: "text-delta", text: p.text + ev.text },
            apply: true,
          });
        } else {
          uiPending.set("text", { event, apply: true });
        }
        scheduleUi();
        return;
      }
      if (ev.type === "thinking-delta") {
        const prev = uiPending.get("think");
        if (prev && (prev.event as SharedAgentEvent).type === "thinking-delta") {
          const p = prev.event as Extract<AgentEvent, { type: "thinking-delta" }>;
          uiPending.set("think", {
            event: { type: "thinking-delta", text: p.text + ev.text },
            apply: true,
          });
        } else {
          uiPending.set("think", { event, apply: true });
        }
        scheduleUi();
        return;
      }
      if (ev.type === "tool-call-args") {
        uiPending.set(`args:${ev.callId}`, { event, apply: true });
        scheduleUi();
        return;
      }
      if (ev.type === "tool-call-progress") {
        uiPending.set(`prog:${ev.callId}`, { event, apply: true });
        scheduleUi();
        return;
      }
      if (ev.type === "subagent-event") {
        const child = ev.event as SharedAgentEvent;
        if (child.type === "text-delta" || child.type === "thinking-delta" || child.type === "tool-call-args") {
          const key =
            child.type === "tool-call-args"
              ? `sub:${ev.callId}:args:${(child as { callId: string }).callId}`
              : `sub:${ev.callId}:${child.type}`;
          if (child.type === "text-delta" || child.type === "thinking-delta") {
            const prev = uiPending.get(key);
            if (prev && (prev.event as SharedAgentEvent).type === "subagent-event") {
              const pe = (prev.event as Extract<AgentEvent, { type: "subagent-event" }>).event;
              if (pe.type === child.type) {
                uiPending.set(key, {
                  event: {
                    type: "subagent-event",
                    callId: ev.callId,
                    event: { type: child.type, text: (pe as { text: string }).text + child.text },
                  },
                  apply: true,
                });
                scheduleUi();
                return;
              }
            }
          }
          uiPending.set(key, { event, apply: true });
          scheduleUi();
          return;
        }
      }

      // Discrete events: flush coalesced stream first (ordering).
      if (uiPending.size) {
        if (uiTimer) { clearTimeout(uiTimer); uiTimer = undefined; }
        flushUi();
      }

      // The agent switched mode (for example plan to agent): the session remembers it. Never a user edit, so never a default.
      if (ev.type === "mode-changed") void this._noteModeChanged(convId, ev.mode);
      if (ev.type === "run-status") {
        session.turns = applyEvent(session.turns, ev);
        if (ev.status === "background" || ev.status === "running") {
          const parked = ev.status === "background";
          if (!!session.parked !== parked) {
            session.parked = parked;
            if (parked) { this._persistTurnsNow(convId, session); this._steerIntoParkedRun(convId); }
            this._sendWorkflowState();
            this._sendConversations();
          }
        }
        if (ev.status === "finished" || ev.status === "cancelled" || ev.status === "error") {
          session.settled = true;
          finalStatus = ev.status;
          session.turns = forceSettleOpenWork(
            closeTrailingThinking(session.turns),
            ev.status === "error" ? "error" : "cancelled",
          );
          this._persistTurnsNow(convId, session);
        }
        // Background work (workflows, subagents, commands) will report back and continue: no "what next" while it runs.
        if (ev.status === "finished" && !edit?.notification && features.followUpSuggestions !== false && !this._hasBackgroundWork(convId)) this._suggestFollowUps(convId, text, session.turns);
        // OS notification when a run completes while the window is unfocused.
        if (ev.status === "finished" && features.notifyOnComplete !== false && !vscode.window.state.focused) {
          vscode.window.showInformationMessage("OpenCursor: Agent finished responding.");
          runHooks(features.hooks, "notification", { message: "Agent finished responding." });
        }
      } else if (ev.type === "usage") {
        // Persist cumulative per-model token usage (Usage & Quota page).
        if (this.featureStore.get().trackUsage !== false) {
          void recordUsage(ev.model ?? stripModelScope(modelId), ev.promptTokens, ev.completionTokens, ev);
        }
        // Persist per-conversation context consumption (composer ring after reload).
        if (!ev.source || ev.source === "parent") void this._store.update(convId, { usedTokens: ev.totalTokens });
      } else if (ev.type === "run-result") {
        session.turns = applyEvent(session.turns, ev);
        this._persistTurnsNow(convId, session);
      } else if (ev.type !== "mode-changed" && ev.type !== "shell-notify") {
        session.turns = applyEvent(session.turns, ev);
        this._schedulePersistTurns(convId, session);
      }
      this._postAgentEvent(convId, event);
    };

    // Surface the (possibly new) conversation in the tab bar immediately.
    if (this._activeId === convId) await this._store.setActiveId(convId);
    this._sendConversations();

    try {
      this._view?.webview.postMessage({ type: "runStarted", convId, prompt: text, created, turns: session.turns });

      // Local model not yet running → boot it now, showing a loading state in the
      // chat (selecting a model never loads it; only sending a message does).
      const local = this._localModel(modelId);
      if (local) {
        if (!isRunning(local.id)) {
          emit({ type: "shell-notify", message: `Loading ${local.name}…` });
          try {
            await ensureLoaded(local, features.llamacppConfig);
          } catch (e: unknown) {
            logError("local-model.load", e, { model: local.id });
            emit({ type: "error", message: `Failed to load ${local.name}: ${e instanceof Error ? e.message : String(e)}` });
            emit({ type: "run-status", status: "error" });
            return; // `finally` clears the session + persists.
          }
        }
        // The server binds a random port each load — resolve the URL only now.
        prov.baseUrl = serverUrlFor(local, features.llamacppConfig);
      }

      // Generate a short AI title once the provider/server is ready (local
      // models aren't reachable until booted above, so this must run here).
      if (isFirstMessage && text.trim() && features.autoGenerateTitles !== false) {
        this._titleAborts.get(convId)?.abort();
    this._dropFollowUps(convId);
        const titleAbort = new AbortController();
        this._titleAborts.set(convId, titleAbort);
        const abortTitle = () => titleAbort.abort();
        if (session.abort.signal.aborted) abortTitle();
        else session.abort.signal.addEventListener("abort", abortTitle, { once: true });
        generateTitle(prov.baseUrl, apiKey, prov.model, text, prov.anthropic, prov.oauthKind, {
          apiKeyPool: prov.apiKeyPool,
          signal: titleAbort.signal,
          onUsage: (event) => {
            if (this.featureStore.get().trackUsage !== false) void recordUsage(event.model ?? prov.model, event.promptTokens ?? 0, event.completionTokens ?? 0, event);
          },
        })
          .then(async (title) => {
            if (title && this._store.has(convId) && this._store.getMetadata(convId)?.titleSource !== "user") {
              await this._store.update(convId, { title });
              this._sendConversations();
            }
          })
          .catch((error) => logError("title.generate", error, { conversationId: convId }))
          .finally(() => {
            session.abort.signal.removeEventListener("abort", abortTitle);
            if (this._titleAborts.get(convId) === titleAbort) this._titleAborts.delete(convId);
          });
      }

      const activeRunId = edit?.runId ?? randomUUID();
      // Synthetic local providers have no configured provider entry to supply their kind.
      const modelKind = prov.oauthKind ?? (prov.providerId === "ollama" || prov.providerId === "llamacpp"
        ? prov.providerId : features.providers.find((p) => p.id === prov.providerId)?.kind);
      let steeringBatch: QueuedMessage[] = [];
      const computer = this._computerOptions(convId, session, modelId);
      const sessionRun = this._resolve(convId);
      // Inside the conversation scope: a worktree conversation has a root even when the app has no folder.
      // Only a host that registered a neutral no-folder directory (the desktop app) withholds the file tools; VS Code keeps its tools.
      const hasFolder = findWorkspaceRoot() !== undefined || !hasFallbackWorkspaceRoot();
      await runAgent({
        workspaceRoot: remoteScopeRef() ?? findWorkspaceRoot(),
        runId: activeRunId,
        goal: this._store.getMetadata(convId)?.goal?.status === "active" ? this._store.getMetadata(convId)?.goal : undefined,
        onGoalUsage: (deltaTokens) => {
          const goal = this._store.getMetadata(convId)?.goal;
          if (goal) void this._store.update(convId, { goal: { ...goal, tokensUsed: goal.tokensUsed + deltaTokens, updatedAt: Date.now() } }).then(() => this._sendWorkflowState());
        },
        onGoalStatus: (status) => {
          const goal = this._store.getMetadata(convId)?.goal;
          if (goal) void this._store.update(convId, { goal: { ...goal, status, updatedAt: Date.now() } }).then(() => this._sendWorkflowState());
        },
        promptNotification: edit?.notification,
        drainNotifications: () => session.inbox.splice(0),
        waitForWake: (wakeSignal) => new Promise<void>((resolve) => {
          const pending = () => session.inbox.length > 0 || !!this._store.getMetadata(convId)?.steeringQueue?.length;
          if (wakeSignal.aborted || pending()) { resolve(); return; }
          const wake = () => {
            if (!wakeSignal.aborted && !pending()) return;
            session.wakers.delete(wake);
            wakeSignal.removeEventListener("abort", wake);
            resolve();
          };
          session.wakers.add(wake);
          wakeSignal.addEventListener("abort", wake, { once: true });
        }),
        conversations: (request) => this._conversationControl(convId, request),
        detached: this._detachHost(convId, session, contextState),
        drainSteering: async () => {
          const messages = this._store.getMetadata(convId)?.steeringQueue ?? [];
          if (!messages.length) return [];
          // Delivery cannot outrun persistence. The mailbox remains recoverable
          // until onRunEvent saves it together with the updated model history.
          await this._store.flush();
          if (session.abort.signal.aborted || session.settled) return [];
          const pending = new Set(this._store.getMetadata(convId)?.steeringQueue?.map(item => item.id));
          steeringBatch = messages.filter(item => pending.has(item.id));
          return steeringBatch.map(item => item.text);
        },
        onRunEvent: async (event) => {
          const data = event.data as { runId?: string; text?: string } | undefined;
          if (event.type === "steering" && data?.runId === activeRunId) {
            const applied = steeringBatch.shift();
            if (applied) {
              // Commit consumption before journal I/O can yield to another
              // history save and leave already-applied guidance pending.
              emit({ type: "user-steering", text: applied.text, requestId: applied.id });
              await this._store.update(convId, {
                turns: turnsForStorage(session.turns), steps: history, contextState,
                steeringQueue: (this._store.getMetadata(convId)?.steeringQueue ?? []).filter(item => item.id !== applied.id),
              });
              this._sendWorkflowState();
            }
          }
          const storage = workspaceStorageDirectory(this.context, this._store.storageDirFor(convId));
          if (storage) {
            let journal = this._journals.get(convId);
            if (!journal) { journal = new RunJournal(path.join(storage, "runs"), convId); this._journals.set(convId, journal); }
            // Batched: one write and fsync per ~250 ms instead of one per event. Decisions and run boundaries are durable at once.
            await journal.appendBatched(event);
          }
          // In-memory only until the next regular save (see ConversationStore.appendRunEvent): the journal is the durable record.
          await this._store.appendRunEvent(convId, { ...event, runId: edit?.runId ?? convId });
        },
        apiBaseUrl: prov.baseUrl,
        apiKey: apiKey,
        apiKeyPool: prov.apiKeyPool,
        model: prov.model,
        anthropic: prov.anthropic,
        oauthKind: prov.oauthKind,
        mode,
        // The AI receives the text as-is, <attached /> tags included; the
        // resolved context blocks for those tags are appended after it.
        prompt: edit?.notification ? notificationPrompt(edit.notification, text) : mentionContext ? `${customCommand?.prompt ?? text}\n\n${mentionContext}` : customCommand?.prompt ?? text,
        forceCompact,
        attachments,
        history,
        contextState,
        changeOwner: { conversationId: convId, runId: `run_${Date.now()}_${Math.random().toString(36).slice(2)}`, turnIndex: seededTurns.length - 1 },
        promptCacheKey: convId,
        maxTokens: settings.maxResponseLength > 0 ? settings.maxResponseLength : undefined,
        maxSteps: features.maxAgentSteps > 0 ? features.maxAgentSteps : undefined,
        autoContinue: features.autoContinue === true,
        isAutoContinue: () => this.featureStore.get().autoContinue === true,
        // The session's Ultracode switch, read from its record at every run start (queue and auto-continue runs included). The loop gates the mode.
        ...(sessionRun.ultracode ? { ultracode: true } : {}),
        isUltracode: () => this._resolve(convId).ultracode === true,
        // Note: modelId (not prov.model — that's the gguf basename for llama.cpp).
        contextTokens: this._contextTokensFor(modelId, modelKind, sessionRun.modelOptions[modelId]),
        modelParams: optionsToParams(overlayModelOptions(this.featureStore.optionsFor(prov.model, modelKind), sessionRun.modelOptions[modelId])),
        systemPromptOverride: this._personaPromptFor(convId, features),
        unavailableTools: withNoFolderTools([
          ...(isDesktopHost() ? ["GoToDefinition", "FindReferences", "WorkspaceSymbols", "RenamePreview", "ReadLints"] : []),
          ...(computer ? [] : ["Computer"]),
        ], hasFolder),
        extraInstructions: (hasFolder ? "" : `${NO_FOLDER_INSTRUCTIONS}\n\n`) + (isDesktopHost()
          ? `${settings.systemPrompt}\n\nYou are operating in OpenCursor Desktop on the user's actual computer. ${process.env.OPENCURSOR_DESKTOP_ELEVATED === "1"
            ? "The user manually launched this application with administrator/root privileges. Child shells inherit those privileges; do not request elevation again."
            : "The application runs as a normal user. Never attempt automatic elevation or bypass access controls. If a task requires administrator privileges, ask the user to close the app and manually Run as administrator."} Editor language-service tools are unavailable. Explain consequential system changes and respect the configured approval policy.`
          : settings.systemPrompt),
        enableFileReading: settings.enableFileReading,
        enableTerminalSuggestions: settings.enableTerminalSuggestions,
        enableWorkspaceContext: settings.enableWorkspaceContext,
        enableWebSearch: features.webSearchEnabled !== false,
        enableWebFetch: features.webFetchEnabled !== false,
        approve: (toolName, input, callId) => this._approveTool(convId, session, toolName, input, callId),
        computer,
        customSubagents: features.subagents,
        teams: features.teams,
        activeTeamIds: sessionRun.teamIds,
        subagentModel: features.subagentModel,
        availableModels: this._modelsForProvider(prov.providerId, prov.oauthKind),
        resolveModelOptions: (childModel) => {
          return {
            contextTokens: this._contextTokensFor(childModel, modelKind),
            modelParams: optionsToParams(this.featureStore.optionsFor(childModel, modelKind)),
            maxTokens: settings.maxResponseLength > 0 ? settings.maxResponseLength : undefined,
          };
        },
        registerSubagentAbort: (callId, abort) => {
          // Chain aborts (tool kill + nested Task child) so timeout fires both.
          const prev = session.subagentAborts.get(callId);
          session.subagentAborts.set(callId, () => {
            try { prev?.(); } catch { /* ignore */ }
            try { abort(); } catch { /* ignore */ }
          });
        },
        askUser: (callId, _header, _questions, sig) => this._askUser(session, callId, sig),
        onAfterRun: () => runHooks(features.hooks, "afterRun", { prompt: text }),
        onBeforeShell: (command, hookSignal) => runBlockingHooks(features.hooks, "beforeShell", { command }, undefined, hookSignal ?? session.abort.signal),
        onAfterEdit: (path) => runHooks(features.hooks, "afterEdit", { path }),
        onHook: (event, context, tool, hookSignal) => runBlockingHooks(features.hooks, event, context, tool, hookSignal ?? session.abort.signal),
        signal: session.abort.signal,
        emit,
      });
    } catch (err: unknown) {
      logError("agent.run", err, { conversationId: convId });
      try {
        if (session.abort.signal.aborted) {
          emit({ type: "run-status", status: "cancelled" });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`OpenCursor: Agent failed: ${message}`);
          emit({ type: "error", message } as AgentEvent);
          emit({ type: "run-status", status: "error" });
        }
      } catch { /* emit must never throw out of run */ }
    } finally {
      try {
        // Always settle open tools/subagents and clear hangable waiters.
        // Subagents handed to the host keep their abort handles: their cards stay stoppable.
        const kept = this._detached.get(convId)?.agents;
        for (const [id, abort] of [...session.subagentAborts]) {
          // A handed-over workflow keeps its agents (their ids derive from the workflow's call id).
          if (kept?.has(id) || kept?.has(workflowAgentParentId(id) ?? "")) continue;
          try { abort(); } catch { /* ignore */ }
          session.subagentAborts.delete(id);
        }
        // A handed-over subagent may still be waiting for an answer through this session: keep those prompts reachable.
        if (!kept?.size) this._denyWaiting(session);
        // Only force-close still-open work; leave completed tools alone.
        session.turns = forceSettleOpenWork(closeTrailingThinking(session.turns), "cancelled");
        if (session.persistTimer) { clearTimeout(session.persistTimer); session.persistTimer = undefined; }
        await this._store.update(convId, { turns: turnsForStorage(session.turns), steps: history, contextState });
        if (reachedLimit || this._store.getMetadata(convId)?.goal?.status === "budgetLimited") this._queuePaused.add(convId);
        await this._restorePendingSteering(convId);
      } catch (e: unknown) {
        logError("agent.cleanup", e, { conversationId: convId });
      } finally {
        this._sessions.delete(convId);
        if (session.persistTimer) {
          clearTimeout(session.persistTimer);
          session.persistTimer = undefined;
          if (!this._sessions.has(convId) && this._store.has(convId)) await this._store.update(convId, { turns: turnsForStorage(session.turns) }).catch((error) => logError("agent.cleanup", error, { conversationId: convId }));
        }
        session.parked = false;
        session.resolveDone();
        // A subagent that outlives this run keeps this session reachable (its Stop handles and waiting prompts), and through
        // the closures above everything the run held. The transcript is saved: from here on it is read from the store, and
        // this copy is dropped so each ended run does not keep a whole conversation in memory.
        session.released = true;
        session.turns = [];
        session.history = [];
        history = [];
        // Events that arrived too late for this run start the next one.
        for (const note of session.inbox.splice(0)) void this._notifyConversation(convId, note).catch((error) => logError("background.notify", error, { conversationId: convId }));
        this._noteIdle();
        this._sendConversations();
        // Guarantee webview leaves "Working" even if run-status was lost (IDE reopen, stuck subagent).
        this._view?.webview.postMessage({
          type: "agentEvent",
          convId,
          event: { type: "run-status", status: session.abort.signal.aborted ? "cancelled" : finalStatus },
        });
        // A run that ended without its run-end event (error, abort) still leaves its batched events on disk.
        await this._journals.get(convId)?.flush().catch((error) => logError("journal.flush", error, { conversationId: convId }));
      }
    }
    return session.abort.signal.aborted ? "cancelled" : finalStatus;
  }

  /**
   * Hard-stop a conversation run: parent abort + every subagent, pending
   * approvals/questions, and force-settled UI. Safe to call repeatedly.
   */
  private _cancelSession(convId: string): void {
    this._titleAborts.get(convId)?.abort();
    const session = this._sessions.get(convId);
    if (!session) {
      // Stale UI "Working" with no live session (e.g. after IDE reopen mid-run).
      this._view?.webview.postMessage({
        type: "agentEvent",
        convId,
        event: { type: "run-status", status: "cancelled" },
      });
      return;
    }
    // A run that already answered and only hands its subagents over is not "Stop": those keep working and keep their prompts.
    const keptAgents = this._detached.get(convId)?.agents;
    for (const [childId, abort] of session.subagentAborts) {
      if (keptAgents?.has(childId) || keptAgents?.has(workflowAgentParentId(childId) ?? "")) continue;
      try { abort(); } catch { /* ignore */ }
    }
    if (!(session.settled && keptAgents?.size)) this._denyWaiting(session);
    session.turns = forceSettleOpenWork(closeTrailingThinking(session.turns), "cancelled");
    this._persistTurnsNow(convId, session);
    try {
      if (!session.abort.signal.aborted) session.abort.abort();
    } catch { /* ignore */ }
    // Immediate UI settle so Stop never feels dead while the loop unwinds.
    this._view?.webview.postMessage({
      type: "agentEvent",
      convId,
      event: { type: "run-status", status: "cancelled" },
    });
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    return renderWebviewHtml(webview, this.context.extensionUri, "sidebar", "OpenCursor Chat", this.featureStore.get().accentColor);
  }
}
