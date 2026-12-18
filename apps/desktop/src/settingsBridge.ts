/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Main-process stand-in for the settings webview panel. The core SettingsPanel talks to it exactly like
// a VS Code WebviewPanel; the bytes travel over the dedicated desktop:settings:* channels to the
// in-window settings dialog, never over the chat's acquireVsCodeApi channel. Electron-free for tests.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { HOST_PROMPT_LIMITS, checkAnswer, sanitizeQuestion, type HostAnswer, type HostQuestion } from "@opencursor/ui/shared/hostPrompt";

export const SETTINGS_VIEW_TYPE = "ocursor.settingsPanel";
export const SETTINGS_CHANNELS = {
  message: "desktop:settings:message",
  event: "desktop:settings:event",
} as const;
const MAX_TYPE = 64;
const MAX_QUEUED_PENDING = 1;

export interface SettingsBridgeOptions {
  send(channel: string, payload: unknown): void;
  /** Largest accepted message (serialised JSON, bytes). */
  maxBytes: number;
  log?(message: string, detail?: unknown): void;
}
/**
 * A question the core asks through vscode.window.show* while the settings dialog is open. It is answered by an in-window dialog
 * inside the settings page (a native box would open behind or beside the modal). The viewer is always shown by the main window.
 */
export type SettingsPrompt = Exclude<HostQuestion, { kind: "view" }>;
/** The settings page's reply: the typed text, the chosen item indexes, the pressed button, or undefined when it was dismissed. */
export type SettingsPromptAnswer = HostAnswer;
export const PROMPT_MESSAGE = "hostPrompt";
export const PROMPT_RESULT = "hostPromptResult";

/**
 * Settings messages a browser signed in remotely may not send: they start or configure programs, change what leaves this PC, or
 * change the way into the data folder.
 *
 * What this does and does not protect: a signed-in browser is the app. It can run commands on this computer through the agent and
 * through the terminal panel (desktop:terminal:* is open to it on purpose, see web/auth.ts), for as long as its session lasts, so a
 * stolen access token already means code execution as this user. This list is not a sandbox around that. It keeps a remote session
 * from changing the app's own configuration: what is launched or contacted later without anyone signed in (hooks, MCP servers,
 * plugins, providers and their keys, SSH hosts), what is exposed (remote access itself is refused in remoteAccess.ts and
 * desktopIpc.ts), and the way into the data folder (a lock-out). It is a list of refused messages, so a new settings message that
 * belongs here has to be added by hand.
 */
export const REMOTE_REFUSED_SETTINGS = new Set([
  "saveFeatures", "saveSettings", "saveProviderKey", "providerKeyAction", "saveExternalHook", "deleteExternalHook",
  "mcpProjectSave", "mcpProjectDelete", "mcpProjectTrust", "mcpTestStart", "mcpTestCall", "syncMcp", "managePlugins",
  "portableKeysRpc", "browserSettings", "browserRpc", "computerTest", "computerAuditClear", "computerPickFolder",
  "sshSaveHost", "sshDeleteHost", "sshImportConfigHost", "sshSetSettings", "sshConnect", "sshTest", "sshPickBinary", "sshPickKey", "sshForgetHostKey",
  "llamacppInstall", "llamacppDownload", "llamacppImport", "llamacppSetConfig", "llamacppSetModelConfig", "llamacppLoad", "llamacppSetAutoLoad",
  "ollamaInstall", "ollamaSetEndpoint", "ollamaPull",
  "skillInstall", "skillImportExternal", "ruleImportExternal", "createInstruction", "setEmbedAccelerator", "setEmbedModel",
  "openExternal", "openEditorSettings", "openVsCodeSettings", "openWorkspaceFile", "openCursorignore", "oauthLogin", "oauthManualCallback", "oauthOpenLogin",
]);
export const checkPromptAnswer = checkAnswer;

export interface SettingsBridge {
  createPanel(viewType?: string): unknown;
  /** True while the settings page is mounted and can show a prompt. */
  canPrompt(): boolean;
  /**
   * True while running code that a message from the settings page started (including what it awaits). Only those questions belong
   * inside the Settings dialog; anything else (the chat, an agent) is asked in the main window, above Settings.
   */
  causedBySettings(): boolean;
  /** Runs `work` as if a settings message had started it (for tests and the smoke check). */
  runAsSettings<T>(work: () => T): T;
  /** Asks the settings page; resolves undefined when it is dismissed, closed, or sends something that does not fit the question. */
  prompt(request: SettingsPrompt): Promise<SettingsPromptAnswer>;
  /** `remote`: the message came from a signed-in browser, not the desktop window. */
  receive(message: unknown, remote?: boolean): void;
  /** True while running code started by a settings message that a browser (not the desktop window) sent. */
  fromRemote(): boolean;
  closed(): void;
  dispose(): void;
  /** True while the dialog is shown (for tests and the smoke check). */
  isOpen(): boolean;
}

interface Subscription { dispose(): void }
class Emitter<T> {
  private readonly listeners = new Set<(value: T) => unknown>();
  readonly event = (listener: (value: T) => unknown, thisArg?: unknown, disposables?: Subscription[]): Subscription => {
    const bound = thisArg ? listener.bind(thisArg) : listener;
    this.listeners.add(bound);
    const subscription = { dispose: () => { this.listeners.delete(bound); } };
    disposables?.push(subscription);
    return subscription;
  };
  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      try { const result = listener(value); if (result instanceof Promise) void result.catch(error => console.error("Settings bridge handler failed", error)); }
      catch (error) { console.error("Settings bridge handler failed", error); }
    }
  }
  clear(): void { this.listeners.clear(); }
}

/** A settings UI message: plain object with a bounded string type. */
export function isSettingsMessage(value: unknown, maxBytes: number): value is { type: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string" || type.length < 1 || type.length > MAX_TYPE) return false;
  try { return JSON.stringify(value).length <= maxBytes; } catch { return false; }
}

/** Section ids are short lowercase words; anything else is ignored. */
export function sanitizeSection(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z]{1,24}$/.test(value) ? value : undefined;
}

export function createSettingsBridge(options: SettingsBridgeOptions): SettingsBridge {
  const { send, maxBytes } = options;
  const log = options.log ?? ((message, detail) => console.warn(message, detail ?? ""));
  let open = false;
  let clientReady = false;
  let pendingNavigate: unknown[] = [];
  let current: ReturnType<typeof makePanel> | undefined;
  let promptCounter = 0;
  const origin = new AsyncLocalStorage<{ remote: boolean }>();
  const prompts = new Map<string, { request: SettingsPrompt; resolve(answer: SettingsPromptAnswer): void }>();
  /** The page went away (closed or replaced): nobody is left to answer. */
  const cancelPrompts = () => { const waiting = [...prompts.values()]; prompts.clear(); for (const item of waiting) item.resolve(undefined); };

  function makePanel() {
    const received = new Emitter<unknown>();
    const disposed = new Emitter<void>();
    const viewState = new Emitter<unknown>();
    let alive = true;
    const panel = {
      received, alive: () => alive,
      webview: {
        options: {}, html: "", cspSource: "'self'",
        asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: received.event,
        postMessage: async (message: unknown): Promise<boolean> => {
          if (!alive || !open) return false;
          if (!isSettingsMessage(message, maxBytes)) { log("Dropped an invalid or oversized settings message", (message as { type?: unknown })?.type); return false; }
          if (clientReady) { send(SETTINGS_CHANNELS.message, message); return true; }
          // Not mounted yet: the UI asks for all of its state when it mounts, only the section request must survive.
          if ((message as { type: string }).type === "navigate") pendingNavigate = [message].slice(-MAX_QUEUED_PENDING);
          return false;
        },
      },
      get visible() { return open; },
      viewColumn: 1, title: "OpenCursor Settings", iconPath: undefined as unknown,
      onDidDispose: disposed.event, onDidChangeViewState: viewState.event, onDidChangeVisibility: viewState.event,
      reveal: () => { if (!alive) return; open = true; send(SETTINGS_CHANNELS.event, { type: "open" }); },
      show: () => { panel.reveal(); },
      dispose: () => {
        if (!alive) return;
        alive = false;
        const wasOpen = open;
        open = false; clientReady = false; pendingNavigate = [];
        cancelPrompts();
        if (current === panel) current = undefined;
        if (wasOpen) send(SETTINGS_CHANNELS.event, { type: "close" });
        disposed.fire(); disposed.clear(); received.clear(); viewState.clear();
      },
      fireViewState: () => viewState.fire({ webviewPanel: panel }),
    };
    return panel;
  }

  return {
    createPanel(viewType = SETTINGS_VIEW_TYPE) {
      if (viewType !== SETTINGS_VIEW_TYPE) throw new Error(`Unsupported desktop panel: ${String(viewType).slice(0, 64)}`);
      open = true; clientReady = false; pendingNavigate = [];
      cancelPrompts();
      current = makePanel();
      send(SETTINGS_CHANNELS.event, { type: "open" });
      return current;
    },
    canPrompt: () => open && clientReady,
    causedBySettings: () => origin.getStore() !== undefined,
    fromRemote: () => origin.getStore()?.remote === true,
    runAsSettings: work => origin.run({ remote: false }, work),
    prompt(request) {
      if (!open || !clientReady || prompts.size >= HOST_PROMPT_LIMITS.pending) return Promise.resolve(undefined);
      // Unguessable ids: only the real page can answer a question.
      const id = `p${++promptCounter}-${randomBytes(6).toString("hex")}`;
      if ((request as { kind: string }).kind === "view") return Promise.resolve(undefined);
      const clean = sanitizeQuestion(request) as SettingsPrompt;
      return new Promise<SettingsPromptAnswer>(resolve => {
        prompts.set(id, { request: clean, resolve });
        send(SETTINGS_CHANNELS.message, { type: PROMPT_MESSAGE, id, ...clean });
      });
    },
    receive(message, remote = false) {
      if (!open || !current) return;
      if (!isSettingsMessage(message, maxBytes)) { log("Rejected an invalid or oversized settings message"); return; }
      if (message.type === PROMPT_RESULT) {
        // Answers go to the waiting question only, never to the core's message handlers.
        // A browser signed in remotely may not confirm a program launch or a trust prompt: those belong to the desktop window.
        if (remote) { log("Ignored a prompt answer from a remote browser"); return; }
        const id = (message as { id?: unknown }).id;
        const waiting = typeof id === "string" ? prompts.get(id) : undefined;
        if (waiting && typeof id === "string") { prompts.delete(id); waiting.resolve(checkPromptAnswer(waiting.request, (message as { value?: unknown }).value)); }
        return;
      }
      if (remote && REMOTE_REFUSED_SETTINGS.has(String((message as { type?: unknown }).type))) { log(`Refused a settings change from a remote browser: ${String((message as { type?: unknown }).type)}`); return; }
      const first = !clientReady;
      clientReady = true;
      origin.run({ remote }, () => current!.received.fire(message));
      if (first && pendingNavigate.length) {
        const queued = pendingNavigate; pendingNavigate = [];
        for (const item of queued) send(SETTINGS_CHANNELS.message, item);
      }
    },
    closed() {
      if (!open) return;
      open = false; clientReady = false; pendingNavigate = [];
      cancelPrompts();
      current?.fireViewState();
    },
    dispose() { current?.dispose(); },
    isOpen: () => open,
  };
}
