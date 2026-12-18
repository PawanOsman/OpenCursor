/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Must stay the first import: when ssh starts this executable as its askpass helper (--opencursor-askpass), this module answers and
// exits before any other module of the bundle runs (no data folder, no single-instance lock, no window). See askpassBoot.ts.
import "./askpassBoot";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, protocol } from "electron";
import { Attention, dotBitmap } from "./attention";
import { watchAppearance, windowColors } from "./appearance";
import { hardwareAccelerationEnabled } from "./startupPrefs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import { rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { frameUrlMatchesFile } from "./senderCheck";
import type * as Host from "@opencursor/host";
import { configureHost, setWorkspace, commands, EventEmitter, window as desktopWindow, workspace as desktopWorkspace, Uri } from "./host";
import { createDesktopContext } from "./context";
import { SettingsManager } from "@opencursor/core/stores/settingsManager";
import { FeatureStore } from "@opencursor/core/stores/featureStore";
import { SidebarProvider } from "@opencursor/core/ui/sidebarProvider";
import { SettingsPanel } from "@opencursor/core/ui/settingsPanel";
import { configureFileMutationStorage } from "@opencursor/core/stores/fileMutations";
import { pendingChanges } from "@opencursor/core/stores/pendingChanges";
import { initRuntimeDeps } from "@opencursor/core/runtimeDeps";
import { initOAuth } from "@opencursor/core/agent/oauth";
import { initUsage, flushUsage } from "@opencursor/core/stores/usageStore";
import { initModelRegistry, applyEmbedModel } from "@opencursor/core/stores/modelRegistry";
import { initIndexWatch } from "@opencursor/core/agent/indexWatch";
import { listEmbedAccelerators } from "@opencursor/core/agent/embedAccelerators";
import { registerPluginManagement } from "@opencursor/core/ui/pluginCommands";
import { registerRemoteJobs } from "@opencursor/core/ui/remoteCommands";
import { initLog, logError } from "@opencursor/core/logging";
import { initLlamacpp, disposeLlamacpp } from "@opencursor/core/agent/llamacpp";
import { setOllamaHost } from "@opencursor/core/agent/ollama";
import { setIndexStorageDir, setEmbedAccelerator } from "@opencursor/core/agent/semanticIndex";
import { setDocsStorageDir, setDocSourcesProvider } from "@opencursor/core/agent/docsIndex";
import { configureMcpAuthentication } from "@opencursor/core/integrations/mcpHost";
import { initHookConsent } from "@opencursor/core/integrations/hookConsent";
import { mcpManager } from "@opencursor/core/integrations/mcpClient";
import { setToolTimeoutOverrides } from "@opencursor/core/agent/tools/shared";
import { setFallbackWorkspaceRoot } from "@opencursor/core/context/workspaceUtils";
import { CLOSE_FOLDER_SWITCH, noFolderDir, persistWorkspace, savedWorkspacePath } from "./noFolder";
import type { DesktopState } from "./protocol";
import type { WorkspaceController } from "@opencursor/core/shared/sessionFolders";
import { WORKSPACE_CHANGED_CHANNEL } from "@opencursor/ui/shared/desktopFolders";
import { createWorkspaceSwitcher } from "./workspaceSwitch";
import { registerNavButtons } from "./navButtons";
import { registerContextMenu } from "./contextMenu";
import { cancelSearches } from "./fsApi";
import { isPlainLocalPath } from "./guard";
import { registerDesktopIpc } from "./desktopIpc";
import { UiPrefsStore, registerPrefsApi } from "./uiPrefs";
import { assertKnownRemoteRef, connectRemoteWorkspace } from "./ssh/remoteRoots";
import { startSsh } from "./ssh/sshApi";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { FolderStore } from "./folderStore";
import { detectElevation } from "./elevation";
import { fail, handle, listen, type IpcHost } from "./ipcCommon";
import { DESKTOP_LIMITS } from "@opencursor/ui/shared/desktopApi";
import { createSettingsBridge, sanitizeSection } from "./settingsBridge";
import { createPromptHost, routePrompts } from "./promptHost";
import { confirmQuit, QUIT_PROMPT } from "./quitPolicy";
import { registerComputer } from "./computer/register";
import { registerBrowser } from "./browser/host";
import { runBrowserSmoke } from "./browserSmoke";
import { applyBrowserStartupSwitches } from "./browser/startup";
import { allowFrameNavigation, registerSettingsProtocol, SETTINGS_SCHEME } from "./settingsProtocol";
import { runSessionsSmoke } from "./sessionsSmoke";
import { runSshSmoke } from "./sshSmoke";
import { runExtensibilitySmoke } from "./extensibilitySmoke";
import { runMenusSmoke } from "./menusSmoke";
import { forbiddenDebugSwitch, setPackaged, smokeEnabled } from "./smokeMode";
import { initTrustedExecutables, trustedExe } from "./trustedExe";
import { readGitBranch } from "./gitBranch";
import { describeError, installProcessGuards } from "./processGuards";
import { LAYOUT_EXPRESSION, runComputerSmoke, runDesktopSmoke, runFoldersSmoke, runNoFolderSmoke, runPromptSmoke, runSettingsSmoke, startMockProvider } from "./smoke";
import { applyDataRoot, resolveDataRoot, currentDataRoot, relaunchOptions } from "./dataRoot";
import { PortableController } from "./portable/portableController";
import { showUnlockWindow } from "./portable/unlockWindow";
import { setPortableKeysHost } from "@opencursor/core/shared/portableKeysHost";
import { remoteViewOf, TAKEOVER_CHANNEL, VIEW_STATE_CHANNEL, ViewRouter } from "./web/viewRouter";
import { READY_CHANNEL } from "./startupChannels";
import { watchLoopStalls } from "./loopStall";
import { RemoteAccess } from "./web/remoteAccess";
import { browseFolders } from "./web/folderBrowser";
import { setRemoteAccessHost } from "@opencursor/core/shared/remoteAccessHost";
import { configureNativeDialogs, nativeDialogAllowed } from "./web/nativeDialogs";
import { loadServerConfig, serverRequested, type ServerConfig } from "./serverConfig";
import { startServerMode } from "./serverMode";
import { fileCipher } from "./secretCipher";

const exec = promisify(execFile);
// Smoke-test paths exist for unpackaged runs only; a packaged app ignores --smoke-test (see smokeMode.ts).
setPackaged(app.isPackaged);
const smoke = smokeEnabled();
/**
 * Server mode (`opencursor --server`): no visible window; the web server (and tunnel) start by themselves from the command line,
 * environment or ~/.opencursor/server.json, and the app is used from a browser. See serverConfig.ts.
 */
const serverMode = !smoke && serverRequested(process.argv, process.env);
let serverConfig: ServerConfig | undefined;
if (serverMode) {
  try {
    serverConfig = loadServerConfig({ argv: process.argv, env: process.env });
    // The data folder is chosen before Electron starts using it (see applyDataRoot below).
    if (serverConfig.dataDir && !process.env.OPENCURSOR_DATA_DIR) process.env.OPENCURSOR_DATA_DIR = serverConfig.dataDir;
  } catch (error) { console.error((error as Error).message); app.exit(1); process.exit(1); }
}
/** Errors go to the log in server mode (an OS dialog has no screen to appear on). */
const showFatal = (title: string, message: string) => { if (serverMode) console.error(`${title}: ${message}`); else dialog.showErrorBox(title, message); };
// A packaged app never runs with a debugger or inspector attached from the command line.
const debugSwitch = app.isPackaged ? forbiddenDebugSwitch(process.argv) : undefined;
if (debugSwitch) { console.error(`OpenCursor Desktop does not start with ${debugSwitch.split("=")[0]}.`); app.exit(1); process.exit(1); }
let starting = true;
installProcessGuards(process, { log: message => { console.error(message); try { logError("desktop.process", message); } catch { /* log not ready */ } }, starting: () => starting, showError: showFatal, exit: code => app.exit(code) });
// Every stall of this thread over 200 ms is logged, and a smoke run prints them, so "the window froze" has a number behind it.
const stalls = watchLoopStalls({ intervalMs: process.env.OPENCURSOR_STALL_METER === "0" ? 3_600_000 : 50, onStall: ms => { if (smoke || process.env.OPENCURSOR_STALL_LOG) console.log("DESKTOP_STALL", ms); try { logError("desktop.stall", `main thread blocked for ${ms} ms`); } catch { /* log not ready */ } } });
if (smoke) process.once("exit", () => console.log("DESKTOP_STALLS", JSON.stringify({ count: stalls.count(), maxMs: stalls.max(), totalMs: stalls.total() })));
// Development aid: OPENCURSOR_MAIN_PROFILE=<file> records a CPU profile of this process and writes it on exit (open it in DevTools,
// or read the "DESKTOP_STALL" lines beside it). Never in a packaged app.
if (!app.isPackaged && process.env.OPENCURSOR_MAIN_PROFILE) {
  const target = process.env.OPENCURSOR_MAIN_PROFILE;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const inspector = require("node:inspector") as typeof import("node:inspector");
  const session = new inspector.Session();
  session.connect();
  session.post("Profiler.enable");
  session.post("Profiler.setSamplingInterval", { interval: 1000 });
  session.post("Profiler.start");
  process.once("exit", () => session.post("Profiler.stop", (_error, result) => { try { writeFileSync(target, JSON.stringify(result.profile)); } catch { /* best effort */ } }));
}
// A smoke run must render even when another window covers it (or the screen is off): Chromium otherwise stops painting occluded windows and
// freezes CSS animations, which made screenshots show half-faded dialogs.
if (smoke) { app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion"); app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); }
let mainWindow: BrowserWindow;
let sidebar: SidebarProvider;
let context: Host.ExtensionContext;
let relaunchCalls = 0;
// Smoke proof that switching folders never restarts the app: count (and swallow) any relaunch request.
if (smoke) app.relaunch = () => { relaunchCalls++; };
let desktopContext: Awaited<ReturnType<typeof createDesktopContext>>;
let folders: FolderStore;
let folderFile: string;
/** Smoke only: folders the next "Open folder" picker returns instead of showing the OS dialog. */
const smokePicks: string[] = [];
let settings: SettingsManager;
let features: FeatureStore;
let workspace: string | undefined;
let elevated = false;
let quitting = false;
let closeRequested = false;
/** The last close attempt found the window unresponsive and kept the app open; a second attempt then closes. */
let quitUnresponsive = false;
/** Closes browser views, searches and terminals (awaiting the shells); set once the desktop IPC is registered. */
let disposeDesktop: (() => Promise<void>) | undefined;
/** Tears down computer use (driver, indicator, global shortcut); set by initializeServices. */
let disposeComputer: (() => Promise<void>) | undefined;
let disposeBrowser: (() => Promise<void>) | undefined;
/** The trusted-sender view of the main window shared by every desktop IPC module. */
let ipcHost: IpcHost;
const bridges = new Map<number, ReturnType<typeof createBridge>>();
/** Settings are an in-window dialog: the core SettingsPanel talks to this virtual panel over desktop:settings:*. */
const settingsBridge = createSettingsBridge({ send: (channel, payload) => ipcHost?.send(channel, payload), maxBytes: DESKTOP_LIMITS.settingsMessageBytes,
  log: (message, detail) => console.warn(message, detail ?? "") });
/** Questions for the user (input boxes, pick lists, confirmations, the text viewer, the quit confirmation) are dialogs inside the main window; there are no OS message boxes or extra windows. */
const mainPrompts = createPromptHost({ send: (channel, payload) => ipcHost?.send(channel, payload), available: () => !!mainWindow && !mainWindow.isDestroyed() && !quitting });
// The settings dialog frame is served from its own scheme (a different origin than the privileged chat page); see settingsProtocol.ts.
protocol.registerSchemesAsPrivileged([{ scheme: SETTINGS_SCHEME, privileges: { standard: true, secure: true } }]);
/** Folder picks asked of the browser in use (it has no OS dialog); answered over desktop:folders:picked. */
const browserPicks = new Map<string, (folder: string | undefined) => void>();
let nextPick = 0;
/**
 * Web access: the app can also be used from a browser (Settings > Remote access). One view is in use at a time; the router
 * sends the desktop window's IPC traffic to it. Installed before any ipcMain registration so every channel goes through it.
 */
const viewRouter = new ViewRouter({
  remoteEvent: () => ({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame }),
  onSwitch: next => {
    // Questions and the settings dialog belonged to the view that was in use; the new view announces itself again.
    mainPrompts.reset();
    settingsBridge.closed();
    for (const answer of browserPicks.values()) answer(undefined);
    browserPicks.clear();
    // The desktop window kept a stale screen while a browser had the app: load it fresh.
    if (next === "desktop" && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  },
  log: message => console.log(message),
});
viewRouter.install(ipcMain);
let remoteAccess: RemoteAccess | undefined;
// OS dialogs open on this computer's screen; while a browser has the app nobody may be there to answer them.
configureNativeDialogs(() => !viewRouter.browserActive(), what => {
  void desktopWindow.showWarningMessage(`${what} uses this computer's own dialog, which is not available from a browser. Use the desktop window for this.`);
});
let branch: string | undefined;
const state = (): DesktopState => ({ workspace, branch, elevated, platform: process.platform });

/** Current branch of the working folder; undefined outside a Git checkout. */
function detectBranch(root: string | undefined): Promise<string | undefined> {
  return readGitBranch(root);
}

function windowTitle(): string {
  return `${workspace ? `${path.basename(workspace) || workspace} — ` : ""}OpenCursor${elevated ? " — Administrator" : ""}`;
}
async function pickFolder(): Promise<string | undefined> {
  if (smoke && smokePicks.length) return smokePicks.shift();
  if (viewRouter.browserActive()) {
    // The browser shows its own folder picker; the answer is checked like any other folder.
    const id = `pick-${++nextPick}`;
    const chosen = await new Promise<string | undefined>(resolve => {
      browserPicks.set(id, resolve);
      ipcHost.send("desktop:folders:pick", { id, title: "Choose a working folder" });
    });
    browserPicks.delete(id);
    return chosen ? resolveFolder(chosen) : undefined;
  }
  const selected = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"], title: "Choose a working folder" });
  return selected.canceled ? undefined : selected.filePaths[0];
}
/** A folder the user may switch to: a plain local path that still exists as a directory (canonical path returned). */
async function resolveFolder(target: string): Promise<string> {
  if (!target || target.length > 4096 || target.includes("\0") || !isPlainLocalPath(target)) fail("BAD_ARGUMENT", "Choose a folder from the recent list or use Open folder");
  const real = await fs.realpath(target).catch(() => fail("NOT_FOUND", "That folder is no longer available"));
  if (!(await fs.stat(real).catch(() => undefined))?.isDirectory()) fail("NOT_A_DIRECTORY", "That folder is no longer available");
  return real;
}
/** The one live folder switch: nothing restarts, and running agents keep the folder they started in. */
const switcher = createWorkspaceSwitcher({
  current: () => workspace,
  resolve: resolveFolder,
  cancelWork: () => cancelSearches(),
  bind: next => {
    workspace = next;
    setWorkspace(next);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(windowTitle());
  },
  useFolder: next => desktopContext.useFolder(next),
  connectRemote: connectRemoteWorkspace,
  activate: (next, options) => sidebar.activateFolder(next, options),
  rebind: next => mcpManager.rebindRoot(next, () => sidebar.hasActiveRuns()),
  detectBranch,
  setBranch: value => { branch = value; },
  persist: async next => {
    if (next) await folders.record(next).catch(error => console.warn("Could not remember the working folder", error));
    await persistWorkspace(folderFile, next ?? null).catch(error => console.warn("Could not save the working folder", error));
  },
  publish: () => ipcHost?.send(WORKSPACE_CHANGED_CHANNEL, state()),
});
const existsCache = new Map<string, { at: number; value: boolean }>();
const workspaceController: WorkspaceController = {
  current: () => workspace,
  switchTo: (folder, options) => switcher.switchTo(folder, options),
  async exists(folder) {
    if (isRemoteRef(folder)) return true; // reachability is checked when the workspace opens
    const cached = existsCache.get(folder);
    if (cached && Date.now() - cached.at < 5000) return cached.value;
    const value = !!(await fs.stat(folder).catch(() => undefined))?.isDirectory();
    existsCache.set(folder, { at: Date.now(), value });
    return value;
  },
  pickFolder,
};
/** True when the chat window still runs scripts (it can show the quit confirmation). */
async function rendererResponds(timeoutMs: number): Promise<boolean> {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return Promise.race([
    mainWindow.webContents.executeJavaScript("true").then(() => true, () => false),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs).unref()),
  ]);
}
function createWindow() {
  const browser = new BrowserWindow({ width: 1280, height: 850, minWidth: 600, minHeight: 500, show: false,
    title: windowTitle(), backgroundColor: windowColors(nativeTheme.shouldUseDarkColors).background,
    // The chat window draws its own title bar; the OS keeps native window controls (recoloured by appearance.ts).
    titleBarStyle: "hidden", titleBarOverlay: { color: windowColors(nativeTheme.shouldUseDarkColors).background, symbolColor: windowColors(nativeTheme.shouldUseDarkColors).symbol, height: 45 },
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  browser.setMenuBarVisibility(false);
  registerContextMenu(browser.webContents);
  browser.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  browser.webContents.on("will-navigate", event => event.preventDefault());
  // Iframes are not covered by will-navigate: the only frame is the settings dialog, pinned to its own page (main-frame loads stay with will-navigate).
  browser.webContents.on("will-frame-navigate", event => {
    if (!allowFrameNavigation(event.url, event.isMainFrame)) event.preventDefault();
  });
  // The app window itself may write to the clipboard (annotate "Copy" uses navigator.clipboard.write); every other permission is refused.
  browser.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  return browser;
}
/** Taskbar flash + dot while the window is not focused (a run finished, an approval or a question is waiting). */
const attention = new Attention(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined), {
  overlay: () => process.platform === "win32" ? nativeImage.createFromBitmap(dotBitmap(16, { r: 232, g: 62, b: 62 }), { width: 16, height: 16 }) : undefined,
  badge: count => { if (process.platform !== "win32") { try { app.setBadgeCount(count); } catch { /* unsupported desktop */ } } },
});
/** Looks at what the core posts to the chat page and flags the ones that wait for the user. */
function attentionFor(message: unknown): void {
  if (smoke || !message || typeof message !== "object") return;
  const m = message as { type?: unknown; event?: { type?: unknown; call?: { name?: unknown } } };
  if (m.type === "approvalRequest") attention.signal("approval");
  else if (m.type === "agentEvent" && m.event?.type === "tool-call" && m.event.call?.name === "ask_question") attention.signal("question");
}
function createBridge(browser: BrowserWindow) {
  const received = new EventEmitter<unknown>();
  const disposed = new EventEmitter<void>();
  const visibility = new EventEmitter<unknown>();
  const file = path.join(__dirname, "index.html");
  const webview = {
    options: {}, html: "", cspSource: "'self'",
    asWebviewUri: (uri: Host.Uri) => uri,
    onDidReceiveMessage: received.event,
    postMessage: async (message: unknown) => {
      if (browser.isDestroyed()) return false;
      attentionFor(message);
      browser.webContents.send("webview:message", message); return true;
    },
  };
  const panel = {
    webview, visible: true, viewColumn: 1, title: "OpenCursor", iconPath: undefined,
    onDidDispose: disposed.event, onDidChangeVisibility: visibility.event, onDidChangeViewState: visibility.event,
    show: () => browser.show(), reveal: () => { browser.show(); browser.focus(); },
    dispose: () => { if (!browser.isDestroyed()) browser.close(); },
  };
  const bridge = { panel, received, file };
  const contentsId = browser.webContents.id;
  bridges.set(contentsId, bridge);
  browser.on("closed", () => { bridges.delete(contentsId); disposed.fire(); disposed.dispose(); received.dispose(); visibility.dispose(); });
  return bridge;
}
function validSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  const bridge = bridges.get(event.sender.id);
  if (!bridge || event.senderFrame !== event.sender.mainFrame || !frameUrlMatchesFile(event.senderFrame?.url, bridge.file)) throw new Error("Untrusted desktop IPC sender.");
  return bridge;
}
async function initializeServices() {
  const storage = app.getPath("userData");
  // With no folder open, path-based helpers use this empty directory instead of the process cwd (the install or package folder).
  const emptyFolder = noFolderDir(storage);
  setFallbackWorkspaceRoot(emptyFolder);
  const emptyFolderReady = fs.mkdir(emptyFolder, { recursive: true });
  emptyFolderReady.catch(() => undefined);
  // Server mode has no desktop session, so no OS credential store: credentials are encrypted with a key file in the data folder.
  desktopContext = await createDesktopContext(storage, path.dirname(__dirname), workspace ?? null, serverMode ? fileCipher(path.join(storage, "secret.key")) : undefined);
  await emptyFolderReady;
  context = desktopContext as unknown as Host.ExtensionContext;
  configureHost({ window: mainWindow, workspace, noFolderDir: emptyFolder, storageDir: storage, extensionPath: path.dirname(__dirname), createPanel: viewType => settingsBridge.createPanel(viewType), prompts: routePrompts(settingsBridge, mainPrompts), attention: () => { if (!smoke) attention.signal("finished"); } });
  initLog(context);
  initRuntimeDeps(storage);
  // Independent start-up work overlaps: the SSH layer and the mutation journal share nothing.
  const mutations = path.join(storage, "mutations");
  await Promise.all([
    startSsh(storage).catch(error => console.warn("SSH support did not start", error)),
    (async () => { await configureFileMutationStorage(mutations); await pendingChanges.initialize(mutations); })(),
  ]);
  settings = new SettingsManager(context);
  features = new FeatureStore(context);
  initHookConsent(context);
  initOAuth(context); initUsage(context); initLlamacpp(context);
  configureMcpAuthentication(context);
  setOllamaHost(context.globalState.get<string>("ocursor.ollamaEndpoint", "http://localhost:11434"));
  setIndexStorageDir(storage); setDocsStorageDir(storage);
  setDocSourcesProvider(() => features.get().docSources ?? []);
  const syncAccelerator = () => {
    const id = features.get().embedAccelerator || "cpu";
    if (id === "cpu") { setEmbedAccelerator("cpu"); return; }
    void listEmbedAccelerators().then(list => setEmbedAccelerator(id, list.find(item => item.id === id)?.name)).catch(error => logError("desktop.accelerator", error));
  };
  syncAccelerator(); context.subscriptions.push(features.onDidChange(syncAccelerator));
  if (!smoke) void applyEmbedModel(features.get().embedModel || "minilm").catch(error => logError("desktop.embed", error)).finally(() => initIndexWatch(context, features));
  registerRemoteJobs(context);
  const syncTimeouts = () => setToolTimeoutOverrides(features.get().toolTimeoutsSec);
  syncTimeouts(); context.subscriptions.push(features.onDidChange(syncTimeouts));
  initModelRegistry(features, settings, context.globalState);
  sidebar = new SidebarProvider(context, settings, features, { backend: desktopContext.backend, initialFolder: workspace, controller: workspaceController });
  commands.registerCommand("ocursor.openSettings", (section?: string) => SettingsPanel.createOrShow(context, settings, features, section));
  commands.registerCommand("ocursor.newChat", () => sidebar.newChat());
  commands.registerCommand("ocursor.reviewChanges", () => sidebar.startReview());
  commands.registerCommand("ocursor.chatView.focus", () => mainWindow.focus());
  const diffPreviews = new Map<string, string>();
  context.subscriptions.push(desktopWorkspace.registerTextDocumentContentProvider("opencursor-diff", {
    provideTextDocumentContent: uri => diffPreviews.get(uri.toString()) ?? "This change preview is no longer available.",
  }));
  commands.registerCommand("ocursor.viewDiff", async (file: string, scope?: Parameters<typeof pendingChanges.get>[1]) => {
    const change = pendingChanges.get(file, scope);
    if (!change) throw new Error("No pending change is available for this file.");
    const uri = Uri.parse(`opencursor-diff:///change-${Date.now()}.txt`);
    diffPreviews.clear();
    diffPreviews.set(uri.toString(), `${change.path}\n\n--- BEFORE ---\n${change.before}\n\n--- AFTER ---\n${change.after}`);
    await desktopWindow.showTextDocument(await desktopWorkspace.openTextDocument(uri));
  });
  disposeBrowser = registerBrowser({ userData: storage, pickFolder: async () => { if (!nativeDialogAllowed("Choosing a downloads folder")) return undefined; const r = await dialog.showOpenDialog(mainWindow!, { title: "Choose downloads folder", properties: ["openDirectory", "createDirectory"] }); return r.canceled ? undefined : r.filePaths[0]; } });
  disposeComputer = registerComputer({ host: ipcHost, features, storageDir: storage, window: () => mainWindow, isElevated: () => elevated, smoke });
  void registerPluginManagement(context, features).then(() => mcpManager.sync(features.get().mcpServers)).catch(error => logError("desktop.plugins", error));
  // Web access (Settings > Remote access). Never during smoke runs: they must not open a port.
  if (!smoke) {
    remoteAccess = new RemoteAccess({ storageDir: storage, distDir: __dirname, secrets: desktopContext.secrets, router: viewRouter, callerIsRemote: () => settingsBridge.fromRemote(), log: message => console.log(message) });
    setRemoteAccessHost(remoteAccess);
    const access = remoteAccess;
    void access.initialize()
      .then(async () => {
        if (!serverConfig) return;
        const started = await startServerMode(access, serverConfig, { log: message => console.log(message), error: message => console.error(message) });
        if (!started) { quitting = true; app.exit(1); }
      })
      .catch(error => { logError("desktop.remoteAccess", error); if (serverMode) { console.error(describeError(error)); quitting = true; app.exit(1); } });
  }
}
let shutdownPromise: Promise<void> | undefined;
function shutdown(): Promise<void> {
  return shutdownPromise ??= (async () => {
    setRemoteAccessHost(undefined);
    setPortableKeysHost(undefined);
    portable?.stop();
    await remoteAccess?.dispose().catch(error => console.warn("Web access did not stop cleanly", error));
    await disposeComputer?.();
    await disposeBrowser?.();
    await disposeDesktop?.();
    await sidebar?.dispose();
    SettingsPanel.currentPanel?.dispose();
    settingsBridge.dispose();
    mcpManager.disposeAll();
    await disposeLlamacpp();
    await pendingChanges.flush();
    await flushUsage();
    for (const subscription of context?.subscriptions ?? []) subscription.dispose();
  })();
}
async function main() {
  await app.whenReady();
  // A passphrase-protected portable folder on a new PC: ask before anything reads a key. Unlocking restarts the app.
  let disposeUnlock: (() => void) | undefined;
  if (portable?.locked && portable.keys && !smoke && !serverMode) {
    const unlock = await showUnlockWindow(portable.keys, __dirname);
    if (unlock.result === "unlocked") { app.relaunch(relaunchOptions()); app.exit(0); return; }
    disposeUnlock = unlock.dispose;
  }
  portable?.watchForNewKey();
  setPortableKeysHost(portable);
  registerSettingsProtocol(protocol, __dirname);
  // The probe is a child process: it runs while the profile folder and saved workspace are read, and is awaited only where its answer is needed.
  const elevationProbe = detectElevation((file, args, options) => exec(file, args, options)); elevationProbe.catch(() => undefined);
  await fs.mkdir(app.getPath("userData"), { recursive: true });
  folderFile = path.join(app.getPath("userData"), "workspace.json");
  try {
    const saved = JSON.parse(await fs.readFile(folderFile, "utf8"));
    const savedPath = savedWorkspacePath(saved);
    if (savedPath && (await fs.stat(savedPath)).isDirectory()) workspace = await fs.realpath(savedPath);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Previous working folder unavailable", error); }
  // Server mode: the configured folder wins over the one the last run had open.
  if (serverConfig?.workspace) {
    try {
      const real = await fs.realpath(serverConfig.workspace);
      if (!(await fs.stat(real)).isDirectory()) throw new Error("not a folder");
      workspace = real;
    } catch { console.error(`The configured workspace folder is not available: ${serverConfig.workspace}`); }
  }
  elevated = await elevationProbe.catch((error) => { console.warn("Elevation check failed; assuming a standard token", error); return false; });
  // Elevated: resolve bare program names once, against PATH only (never the working folder).
  initTrustedExecutables(elevated, ["git", "powershell.exe", "cmd.exe", "wsl.exe"]);
  process.env.OPENCURSOR_DESKTOP_ELEVATED = elevated ? "1" : "0";
  folders = new FolderStore(path.join(app.getPath("userData"), "recent-folders.json"));
  if (workspace) await folders.record(workspace).catch(error => console.warn("Could not remember the working folder", error));
  // The smoke run starts from an empty profile; give the file and git panes a real folder to work in.
  if (smoke && !workspace && process.env.OPENCURSOR_SMOKE_NO_FOLDER !== "1") workspace = await fs.realpath(path.dirname(__dirname));
  // The default menu would keep accelerators such as Ctrl+W (closes the window and kills terminals) alive; the app handles its own keys.
  Menu.setApplicationMenu(null);
  mainWindow = createWindow();
  disposeUnlock?.();
  registerNavButtons(mainWindow);
  const stopAppearance = watchAppearance(() => mainWindow ?? undefined);
  mainWindow.on("closed", () => { stopAppearance(); mainPrompts.cancel(); void disposeDesktop?.().catch(error => console.warn("Desktop cleanup failed", describeError(error))); });
  attention.attach();
  const bridge = createBridge(mainWindow);
  // Every push to the window goes to the view in use (this window or a signed-in browser).
  viewRouter.attachDesktop(mainWindow.webContents);
  // Which view is in use, and "Use here". A browser's takeover is handled inside the router.
  ipcMain.handle(VIEW_STATE_CHANNEL, event => { validSender(event); return viewRouter.stateFor(viewRouter.viewOf(event)); });
  ipcMain.handle(TAKEOVER_CHANNEL, event => { validSender(event); viewRouter.activate("desktop"); });
  // The web view's folder picker: lists sub-folders, then opens the chosen one like a folder from the recent list.
  ipcMain.handle("desktop:folders:browse", async (event, target?: unknown) => { validSender(event); return browseFolders(target, workspace); });
  ipcMain.handle("desktop:folders:open", async (event, target: unknown) => {
    validSender(event);
    if (typeof target !== "string") fail("BAD_ARGUMENT", "Choose a folder");
    await switcher.switchTo(await resolveFolder(target));
    return state();
  });
  ipcMain.on("desktop:folders:picked", (event, id: unknown, folder: unknown) => {
    try { validSender(event); } catch { return; }
    if (typeof id !== "string") return;
    browserPicks.get(id)?.(typeof folder === "string" && folder ? folder : undefined);
  });
  ipcMain.on("webview:message", (event, message: unknown) => {
    try {
      const target = validSender(event);
      if (!message || typeof message !== "object" || typeof (message as { type?: unknown }).type !== "string") throw new Error("Invalid webview message.");
      target.received.fire(message);
    } catch (error) { console.error(error); }
  });
  ipcMain.handle("desktop:state", async event => { validSender(event); branch = await detectBranch(workspace); return state(); });
  // Opening a folder rebinds the running app (no restart): running agents keep the folder they started in.
  ipcMain.handle("desktop:workspace", async (event, requested?: unknown) => {
    validSender(event);
    // With a path: switch to a remembered folder. Without: today's OS folder picker.
    let chosen: string | undefined;
    if (requested === undefined || requested === null) chosen = await pickFolder();
    else if (isRemoteRef(requested)) {
      // SSH workspace: opens a new chat there; the host stays bound to the last local folder.
      await switcher.switchTo(assertKnownRemoteRef(requested), { newChat: true });
      return state();
    } else {
      try { chosen = await folders.resolve(requested); }
      catch (error) { throw error instanceof Error && error.message.startsWith("[") ? error : fail("INTERNAL", "Could not switch folders"); }
    }
    // Picked from a new chat: that chat moves to the folder, it does not open an older chat of it.
    if (chosen) await switcher.switchTo(chosen, { newChatIfBlank: true });
    return state();
  });
  // Back to chatting with no folder.
  ipcMain.handle("desktop:workspace:close", async event => {
    validSender(event);
    await switcher.switchTo(null, CLOSE_FOLDER_SWITCH);
    return state();
  });
  ipcHost = {
    window: () => mainWindow, workspace: () => workspace, isElevated: () => elevated,
    validSender: event => { validSender(event); },
    fromRemote: event => remoteViewOf(event) !== undefined,
    send: (channel, payload) => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); },
  };
  // Sorting, grouping, pane layout and the like are kept here, not in a page's localStorage, so the window and the browser view agree.
  const uiPrefs = new UiPrefsStore(path.join(app.getPath("userData"), "ui-prefs.json"));
  await uiPrefs.load();
  registerPrefsApi(ipcHost, uiPrefs);
  const disposeIpc = registerDesktopIpc(ipcHost, folders, mainPrompts);
  disposeDesktop = async () => { await disposeIpc(); await uiPrefs.flush(); };
  // Settings dialog channel pair, separate from the chat's webview:message channel.
  handle(ipcHost, "desktop:settings:open", (_event, section) => commands.executeCommand("ocursor.openSettings", sanitizeSection(section)));
  listen(ipcHost, "desktop:settings:close", () => settingsBridge.closed());
  listen(ipcHost, "desktop:settings:post", (event, message) => settingsBridge.receive(message, remoteViewOf(event) !== undefined));
  // Main-window prompt channel pair: the chat window announces its prompt host, then answers questions by id.
  listen(ipcHost, "desktop:prompt:ready", () => mainPrompts.ready());
  listen(ipcHost, "desktop:prompt:result", (event, id, value) => mainPrompts.receive(id, value, remoteViewOf(event) !== undefined));
  mainWindow.webContents.on("did-start-navigation", details => { if (details.isMainFrame && !details.isSameDocument) mainPrompts.reset(); });
  // A crashed renderer has no prompt host until it reloads and announces itself again; questions stay queued for it.
  mainWindow.webContents.on("render-process-gone", () => mainPrompts.reset());
  mainWindow.on("close", event => {
    if (!quitting) { event.preventDefault(); app.quit(); }
  });
  // The page loads and paints while the services start: its script is large, and the window used to stay hidden for both.
  // What the page sends waits in the preload until the services are up (desktop:ready), apart from the few channels above
  // that are already registered and need none of them.
  let servicesUp!: () => void;
  const servicesReady = new Promise<void>(resolve => { servicesUp = resolve; });
  ipcMain.handle(READY_CHANNEL, event => { validSender(event); return servicesReady; });
  const loaded = mainWindow.loadFile(bridge.file);
  loaded.catch(() => undefined);
  // Server mode keeps the window hidden: it only stands in for the desktop view while no browser is signed in.
  if (!smoke && !serverMode) void loaded.then(() => { if (!mainWindow.isDestroyed()) mainWindow.show(); }, () => undefined);
  await initializeServices();
  // The no-folder smoke talks to a local mock provider so a real message can go through the agent loop.
  const foldersSmoke = smoke && process.env.OPENCURSOR_SMOKE_FOLDERS === "1";
  const sessionsSmoke = smoke ? process.env.OPENCURSOR_SMOKE_SESSIONS : undefined;
  const extensibilitySmoke = smoke && process.env.OPENCURSOR_SMOKE_EXTENSIBILITY === "1";
  const browserSmoke = smoke && process.env.OPENCURSOR_SMOKE_BROWSER === "1";
  const mockProvider = smoke && (foldersSmoke || sessionsSmoke || extensibilitySmoke || browserSmoke || process.env.OPENCURSOR_SMOKE_NO_FOLDER === "1") ? await startMockProvider(sessionsSmoke ? ["mock-model", "mock-model-b"] : undefined) : undefined;
  if (mockProvider) {
    await settings.setProviderKey("smoke-mock", "test-key");
    await features.set({ providers: [{ id: "smoke-mock", name: "Smoke mock", kind: "openai", baseUrl: mockProvider.baseUrl, hasKey: true, enabled: true }], ...(sessionsSmoke ? { enabledModels: ["mock-model", "mock-model-b"] } : {}) });
  }
  // The folders smoke reads what the provider posts (session lists, search results) instead of scraping the DOM.
  const smokeMessages: unknown[] = [];
  if (smoke && (process.env.OPENCURSOR_SMOKE_FOLDERS === "1" || sessionsSmoke || extensibilitySmoke)) {
    const deliver = bridge.panel.webview.postMessage;
    bridge.panel.webview.postMessage = async (message: unknown) => { smokeMessages.push(message); if (smokeMessages.length > 2000) smokeMessages.shift(); return deliver(message); };
  }
  sidebar.resolveWebviewView(bridge.panel as unknown as Host.WebviewView, {} as Host.WebviewViewResolveContext, { isCancellationRequested: false } as Host.CancellationToken);
  servicesUp();
  await loaded;
  if (smoke) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const result = await mainWindow.webContents.executeJavaScript(`(async () => ({ state: await window.desktop.state(), composer: !!document.querySelector('textarea, [contenteditable="true"]'), layout: ${LAYOUT_EXPRESSION}, text: document.body.innerText, isolated: typeof require === 'undefined' && typeof process === 'undefined' }))()`);
    if (!result.isolated || !result.composer || !result.layout || !result.text.includes("OpenCursor")) throw new Error("Shared desktop renderer/IPC/layout smoke failed");
    const shots = process.env.OPENCURSOR_DESKTOP_SCREENSHOTS;
    if (shots) { await fs.mkdir(shots, { recursive: true }); await fs.writeFile(path.join(shots, "chat.png"), (await mainWindow.webContents.capturePage()).toPNG()); }
    if (smoke && process.env.OPENCURSOR_SMOKE_SSH === "1") {
      const result = await runSshSmoke(mainWindow, { settings, features, dataRoot: currentDataRoot()!.root, remoteRoot: process.env.OPENCURSOR_SMOKE_SSH_REMOTE!, posixRoot: process.env.OPENCURSOR_SMOKE_SSH_POSIX!, shots: process.env.OPENCURSOR_SMOKE_SHOTS, windows: () => BrowserWindow.getAllWindows().length });
      console.log("DESKTOP_SSH_SMOKE_OK", JSON.stringify(result));
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    if (mockProvider && extensibilitySmoke) {
      const result = await runExtensibilitySmoke(mainWindow, mockProvider, { dataRoot: currentDataRoot()!.root, shots: process.env.OPENCURSOR_SMOKE_SHOTS, windows: () => BrowserWindow.getAllWindows().length, messages: smokeMessages, features: features as never });
      console.log("DESKTOP_EXTENSIBILITY_SMOKE_OK", JSON.stringify(result));
      await mockProvider.close();
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    if (mockProvider && browserSmoke) {
      const result = await runBrowserSmoke(mainWindow, mockProvider, { dataRoot: currentDataRoot()!.root, shots: process.env.OPENCURSOR_SMOKE_SHOTS, windows: () => BrowserWindow.getAllWindows().length });
      console.log("DESKTOP_BROWSER_SMOKE_OK", JSON.stringify(result));
      await mockProvider.close();
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    if (mockProvider && sessionsSmoke) {
      const result = await runSessionsSmoke(mainWindow, mockProvider, { phase: sessionsSmoke === "2" ? 2 : 1, dir: app.getPath("userData"), shots: process.env.OPENCURSOR_SMOKE_SHOTS, post: message => bridge.received.fire(message), messages: smokeMessages });
      console.log("DESKTOP_SESSIONS_SMOKE_OK", JSON.stringify(result));
      await mockProvider.close();
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    if (mockProvider && foldersSmoke) {
      const result = await runFoldersSmoke(mainWindow, mockProvider, {
        manifestPath: process.env.OPENCURSOR_SMOKE_MANIFEST ?? path.join(app.getPath("userData"), "folders-manifest.json"),
        queuePick: folder => { smokePicks.push(folder); },
        windows: () => BrowserWindow.getAllWindows().length, relaunched: () => relaunchCalls,
        post: message => bridge.received.fire(message), messages: smokeMessages,
      });
      console.log("DESKTOP_FOLDERS_SMOKE_OK", JSON.stringify(result));
      await mockProvider.close();
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    if (mockProvider) {
      const noFolder = await runNoFolderSmoke(mainWindow, mockProvider, noFolderDir(app.getPath("userData")));
      console.log("DESKTOP_NO_FOLDER_SMOKE_OK", JSON.stringify(noFolder));
      await mockProvider.close();
      await shutdown();
      console.log("DESKTOP_CLEANUP_OK");
      quitting = true; app.quit(); return;
    }
    const panes = await runDesktopSmoke(mainWindow, shots);
    const modal = await runSettingsSmoke(mainWindow, shots);
    const prompts = await runPromptSmoke(mainWindow, {
      input: () => desktopWindow.showInputBox({ title: "Smoke", prompt: "Rule name" }),
      settingsInput: () => settingsBridge.runAsSettings(() => desktopWindow.showInputBox({ title: "Smoke", prompt: "Rule name" })),
      longConfirm: () => mainPrompts.prompt({ kind: "confirm", level: "warning", message: "Run these hooks? ".repeat(80), detail: Array.from({ length: 60 }, (_, index) => "• PreToolUse [Bash]: node ./scripts/hook-" + index + ".js --flag " + "x".repeat(60)).join(String.fromCharCode(10)), buttons: ["Allow and run"] }),
      pick: () => desktopWindow.showQuickPick([{ label: "first" }, { label: "second", description: "the second one" }], { title: "Smoke pick" }),
      view: async () => { const editor = await desktopWindow.showTextDocument(await desktopWorkspace.openTextDocument({ content: "viewer smoke line 1\nviewer smoke line 2" })); editor.revealRange({ start: { line: 1 } } as never); },
      quitConfirm: () => mainPrompts.prompt({ kind: "confirm", level: "warning", message: QUIT_PROMPT.message, detail: QUIT_PROMPT.detail, buttons: [...QUIT_PROMPT.buttons] }),
    }, shots);
    const menusSmoke = await runMenusSmoke(mainWindow, shots);
    const computerSmoke = await runComputerSmoke(mainWindow);
    console.log("DESKTOP_SMOKE_OK", JSON.stringify({ isolated: result.isolated, composer: result.composer, layout: result.layout, panes: panes.panes, terminal: panes.terminal, settings: modal.settings, settingsModal: modal.modal, prompts, menus: menusSmoke, computer: computerSmoke, windows: BrowserWindow.getAllWindows().length, platform: result.state.platform, elevated: result.state.elevated, gpu: app.getGPUFeatureStatus().gpu_compositing }));
    await shutdown();
    console.log("DESKTOP_CLEANUP_OK");
    quitting = true; app.quit(); return;
  }
  starting = false;
}
/** Chromium still holds profile files while quitting, so a short-lived detached shell command (it exits by itself) retries the delete. */
function removeAfterExit(target: string): void {
  try { rmSync(target, { recursive: true, force: true }); return; } catch { /* files still locked */ }
  // The path is one this app made (temp folder + pid); anything with shell metacharacters is not deleted this way.
  if (/["%&|<>^`$\r\n]/.test(target)) return;
  try {
    if (process.platform === "win32") {
      const cmd = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
      const line = `for /l %i in (1,1,40) do (rmdir /s /q "${target}" 2>nul & if not exist "${target}" exit /b 0 & ping -n 2 127.0.0.1 >nul)`;
      spawn(cmd, ["/d", "/s", "/c", `"${line}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
    } else {
      spawn("/bin/sh", ["-c", 'i=0; while [ $i -lt 40 ]; do rm -rf "$1" 2>/dev/null; [ -e "$1" ] || exit 0; i=$((i+1)); sleep 0.5; done', "sh", target], { detached: true, stdio: "ignore" }).unref();
    }
  } catch { /* best effort */ }
}
// Portable data folder: keys travel with it (see portable/portableKeys.ts). Set up with the data root, before Chromium starts.
let portable: PortableController | undefined;
// Single data root: app data by default, <exe folder>/data when portable. Must run before ready and before the single-instance lock.
try {
  applyDataRoot(app, resolveDataRoot({ env: process.env, argv: process.argv, execPath: process.execPath, appPath: app.getAppPath(), isPackaged: app.isPackaged, defaultUserData: app.getPath("userData"), tempDir: app.getPath("temp"), pid: process.pid, smoke }));
  const dataRoot = currentDataRoot();
  // The smoke profile is throwaway: remove it once the app has quit so test runs do not pile up in %TEMP%.
  if (dataRoot?.mode === "smoke") app.once("quit", () => removeAfterExit(dataRoot.root));
  applyBrowserStartupSwitches(app);
  portable = new PortableController(dataRoot, () => { app.relaunch(relaunchOptions()); app.quit(); });
  if (!smoke && dataRoot) console.log(`OpenCursor Desktop data (${dataRoot.mode}, ${dataRoot.source}): ${dataRoot.root}`);
}
catch (error) {
  showFatal("OpenCursor Desktop", (error as Error).message);
  app.exit(1);
}
// Hardware acceleration is on by default; Settings > Hardware acceleration turns it off (read here because Electron only
// accepts it before ready). OPENCURSOR_GPU=0 or =1 overrides the saved choice for one run. Smoke runs stay on software
// rendering so they behave the same on machines without a GPU.
if (smoke || !hardwareAccelerationEnabled(app.getPath("userData"))) app.disableHardwareAcceleration();
if (!app.requestSingleInstanceLock()) {
  console.log("OpenCursor Desktop is already running; focusing the existing window. If no window is visible, end the 'electron' or 'OpenCursor Desktop' process in Task Manager.");
  app.quit();
}
else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
  });
  app.on("window-all-closed", () => { if (!quitting) app.quit(); });
  app.on("before-quit", event => {
    if (!quitting && sidebar) {
      event.preventDefault();
      if (closeRequested) return;
      closeRequested = true;
      void (async () => {
        // Stopping the service (systemd, Ctrl+C) is not asked about: nobody is at a screen to answer.
        if (sidebar.hasActiveRuns() && !serverMode) {
          // An in-window confirmation; no OS message box. Without a responsive window the policy keeps the app open once (see quitPolicy.ts).
          // The question jumps the queue (a viewer or notice already open must not hide it); a crash or hang while it is up withdraws it.
          const decision = await confirmQuit({
            isReady: () => mainPrompts.isReady(), responds: rendererResponds, previouslyUnresponsive: quitUnresponsive,
            ask: signal => mainPrompts.prompt({ kind: "confirm", level: "warning", message: QUIT_PROMPT.message, detail: QUIT_PROMPT.detail, buttons: [...QUIT_PROMPT.buttons] }, { priority: true, signal }),
            watch: onGone => {
              const contents = mainWindow?.webContents;
              if (!contents || contents.isDestroyed()) { onGone(); return () => undefined; }
              contents.once("render-process-gone", onGone); contents.once("unresponsive", onGone); mainWindow?.once("closed", onGone);
              return () => { if (!contents.isDestroyed()) { contents.off("render-process-gone", onGone); contents.off("unresponsive", onGone); } mainWindow?.off("closed", onGone); };
            },
          });
          quitUnresponsive = decision.rememberUnresponsive;
          if (!decision.close) { closeRequested = false; return; }
        }
        // Hide immediately so closing feels instant, and never let a stuck
        // cleanup step leave a windowless process holding the instance lock.
        for (const browser of BrowserWindow.getAllWindows()) if (!browser.isDestroyed()) browser.hide();
        const timedOut = await Promise.race([
          shutdown().then(() => false),
          new Promise<boolean>(resolve => setTimeout(() => resolve(true), 10_000).unref()),
        ]);
        if (timedOut) console.error("OpenCursor Desktop cleanup exceeded 10s; exiting anyway.");
        quitting = true; app.exit(0);
      })().catch(error => { console.error(error); app.exit(1); });
    }
  });
  // A service is stopped with SIGTERM (systemd, docker stop) or Ctrl+C: shut down cleanly instead of dying mid-write.
  if (serverMode) for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => { console.log(`OpenCursor server stopping (${signal})`); app.quit(); });
  void main().catch(error => { console.error(error); if (!smoke) showFatal("OpenCursor Desktop", String(error)); app.exit(1); });
}
