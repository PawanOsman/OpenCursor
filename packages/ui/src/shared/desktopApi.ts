/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Single source of truth for the desktop app's renderer <-> main contract
// (window.desktop). apps/desktop/src/protocol.ts re-exports these types, the
// preload implements `DesktopApi`, and the main process validates every call.
//
// Conventions
//  * Paths inside a folder are workspace-relative, "/"-separated, "" = the folder
//    itself. `root` is an absolute folder; it defaults to the app's working
//    folder and may only be that folder or one of its git worktrees (the main
//    process checks the real path, so symlinks cannot widen it).
//  * Every call is validated in the main process; a failure rejects with an Error
//    whose message starts with "[CODE] " (see DesktopErrorCode, errorCode()).
//  * Event subscriptions return an unsubscribe function. Streams are bounded
//    (DESKTOP_LIMITS) and flow-controlled.
//  * This module is pure types + constants + tiny helpers: it is imported by the
//    renderer, the preload and the main process, so it must stay free of
//    React/Electron/Node imports.

import type { DesktopWorkspaceEvents } from "./desktopFolders";

export type Unsubscribe = () => void;

/** Hard limits shared by both sides, so the UI can explain truncation. */
export const DESKTOP_LIMITS = {
  fsListEntries: 2000,
  fsReadBytes: 256 * 1024,
  /** Largest image, video, audio or PDF file the viewer loads (sent whole as a data URL). */
  fsPreviewBytes: 32 * 1024 * 1024,
  fsFindResults: 200,
  fsFindFiles: 20_000,
  fsFindTimeoutMs: 8000,
  gitTimeoutMs: 8000,
  gitDiffBytes: 512 * 1024,
  gitFiles: 1000,
  gitLogMax: 100,
  terminalMax: 8,
  terminalWriteChars: 65_536,
  /** Output kept per terminal in the main process so a pane can re-attach. */
  terminalBufferChars: 256 * 1024,
  /** One `terminal.onData` event never carries more than this. */
  terminalChunkChars: 64 * 1024,
  /** The pty is paused while more than HIGH characters are unacknowledged, and resumed below LOW. */
  terminalHighWater: 200_000,
  terminalLowWater: 50_000,
  terminalCols: [20, 500],
  terminalRows: [5, 200],
  browserViewsMax: 16,
  /** Page elements picked for the chat: outerHTML and computed style caps (characters). */
  elementHtmlChars: 20000,
  elementCssChars: 6144,
  browserUrlChars: 8192,
  faviconBytes: 32 * 1024,
  clipboardChars: 1_000_000,
  /** Largest message the settings modal may post to the host (serialised JSON, bytes). */
  settingsMessageBytes: 4 * 1024 * 1024,
  /** Entries shown by the remote folder browser. */
  sshListEntries: 5000,
} as const;

// ---------------------------------------------------------------- errors

export type DesktopErrorCode =
  | "BAD_ARGUMENT" | "BAD_ROOT" | "BAD_PATH" | "NOT_FOUND" | "NOT_A_FILE" | "NOT_A_DIRECTORY"
  | "UNREADABLE" | "TOO_LARGE" | "NOT_A_REPO" | "GIT_FAILED" | "TIMEOUT" | "LIMIT"
  | "RUNTIME_UNAVAILABLE" | "BLOCKED_URL" | "NO_SUCH_ID" | "BUSY" | "INTERNAL"
  | "SSH_UNREACHABLE" | "SSH_AUTH" | "SSH_HOSTKEY" | "SSH_TIMEOUT" | "SSH_UNSUPPORTED";

/** "[BAD_PATH] ..." -> "BAD_PATH" (undefined for errors that did not come from the main process). */
export function errorCode(error: unknown): DesktopErrorCode | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /\[([A-Z_]+)\]/.exec(message);
  return match ? match[1] as DesktopErrorCode : undefined;
}
/** Human text of a desktop error without the "[CODE] " prefix. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^(?:Error invoking remote method '[^']*': )?(?:Error: )?(?:\[[A-Z_]+\]\s*)?/, "");
}

// ---------------------------------------------------------------- app state / folders

export interface DesktopState {
  workspace?: string;
  branch?: string;
  elevated: boolean;
  platform: string;
}

export interface RecentFolder {
  path: string;
  name: string;
  lastOpenedAt: number;
  exists: boolean;
}

export interface DesktopFoldersApi {
  /** Folders the user opened before, most recent first (max 12), kept in the app's data folder. */
  recent(): Promise<RecentFolder[]>;
  forget(path: string): Promise<RecentFolder[]>;
  /** Sub-folders of `path` on the computer running the app (its home folder when omitted). For the in-app folder picker. */
  browse?(path?: string): Promise<FolderBrowseResult>;
  /** Switches to a folder chosen in the in-app picker (any existing local folder, not only a recent one). */
  open?(path: string): Promise<DesktopState>;
  /** The app asks this view to pick a folder (it cannot show an OS dialog to a browser); answer with answerPick. */
  onPickRequest?(listener: (request: FolderPickRequest) => void): Unsubscribe;
  answerPick?(id: string, path: string | null): void;
}

export interface FolderBrowseEntry { name: string; path: string }
export interface FolderBrowseResult {
  /** Absolute path that was listed. */
  path: string;
  /** Parent folder, undefined at a root. */
  parent?: string;
  /** Sub-folders, sorted by name (hidden and system folders left out). */
  entries: FolderBrowseEntry[];
  /** True when the listing was cut at the size limit. */
  truncated: boolean;
  /** Starting points: the home folder and, on Windows, the drives. */
  roots: FolderBrowseEntry[];
  /** Path separator of the host ("\\" on Windows). */
  sep: string;
}
export interface FolderPickRequest { id: string; title: string }

// ---------------------------------------------------------------- views (desktop window or a browser)

/** Only one view drives the app at a time: the desktop window or one signed-in browser. */
export interface DesktopViewState {
  /** This view is the one in use. */
  active: boolean;
  /** Where the app is in use when this view is not: "desktop" or "browser". */
  activeKind?: "desktop" | "browser";
  /** A short description of the other view ("Chrome on Windows, 203.0.113.4"). */
  activeLabel?: string;
}
export interface DesktopViewApi {
  onActive(listener: (state: DesktopViewState) => void): Unsubscribe;
  /** Where the app is in use right now, as seen from this view. */
  state(): Promise<DesktopViewState>;
  /** Makes this view the one in use; the other one shows a notice. */
  takeOver(): Promise<void>;
}

// ---------------------------------------------------------------- files

export interface FsEntry {
  name: string;
  /** Folder-relative path of the entry. */
  path: string;
  dir: boolean;
  size: number;
  /** A symbolic link. */
  link?: boolean;
  /** A link that leaves the folder: shown but never opened. */
  outside?: boolean;
}
/** MIME types the file viewer can display directly, by lower-case extension (with the dot). */
const PREVIEW_MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".bmp": "image/bmp", ".avif": "image/avif",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg", ".mov": "video/mp4",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".aac": "audio/aac", ".opus": "audio/ogg",
  ".pdf": "application/pdf",
};
export function previewMimeFor(path: string): string | undefined {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? undefined : PREVIEW_MIME[path.slice(dot).toLowerCase()];
}

export interface FsListResult { root: string; path: string; entries: FsEntry[]; truncated: boolean }
export interface FsReadResult {
  path: string;
  size: number;
  binary: boolean;
  /** UTF-8 text, at most DESKTOP_LIMITS.fsReadBytes; empty for binary files. */
  text: string;
  truncated: boolean;
  /** Image, video, audio and PDF files up to DESKTOP_LIMITS.fsPreviewBytes are returned as a data URL for the viewer. */
  preview?: { mime: string; dataUrl: string };
}
export interface FsStat { path: string; dir: boolean; size: number; mtimeMs: number }
export interface FsFindHit { path: string; line?: number; text?: string }
export interface FsFindResult { results: FsFindHit[]; truncated: boolean }

export interface DesktopFsApi {
  list(opts: { root?: string; path?: string }): Promise<FsListResult>;
  read(opts: { root?: string; path: string }): Promise<FsReadResult>;
  stat(opts: { root?: string; path: string }): Promise<FsStat>;
  /** File-name search, or line search when `content` is set. Only one find per `scope` runs; a newer call cancels the older one. */
  find(opts: { root?: string; query: string; content?: boolean; scope?: string }): Promise<FsFindResult>;
}

// ---------------------------------------------------------------- git

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
export interface GitFile { path: string; status: GitFileStatus; added: number; removed: number; binary?: boolean; oldPath?: string }
export interface GitStatus { repo: boolean; branch?: string | null; detached?: boolean; files: GitFile[]; truncated?: boolean; error?: string }
export interface GitDiff { diff: string; truncated: boolean }
export interface GitCommit { sha: string; author: string; when: string; subject: string }
export interface GitLog { commits: GitCommit[]; error?: "no_commits" | "not_a_repository" }

export interface DesktopGitApi {
  status(opts: { root?: string }): Promise<GitStatus>;
  /** Unified diff of the working tree against HEAD (whole folder, or one path; untracked files are shown as additions). */
  diff(opts: { root?: string; path?: string }): Promise<GitDiff>;
  log(opts: { root?: string; count?: number }): Promise<GitLog>;
}

// ---------------------------------------------------------------- terminal

export interface TerminalProfileInfo { id: string; label: string }
export interface TerminalInfo {
  id: string;
  /** Profile label ("PowerShell", "bash", ...). */
  title: string;
  profile: string;
  cwd: string;
  cols: number;
  rows: number;
  alive: boolean;
  exitCode?: number | null;
  createdAt: number;
  /** Set only for a "Host terminal (no folder)": the SSH host it was opened on. A folder terminal never has it. */
  hostId?: string;
}
export interface TerminalDataEvent { id: string; data: string }
export interface TerminalExitEvent { id: string; exitCode: number | null; signal?: number }

export interface DesktopTerminalApi {
  /** Shells that exist on this machine; the first one is the default. */
  profiles(): Promise<TerminalProfileInfo[]>;
  /** Live and exited-but-not-closed terminals of this window, oldest first. */
  list(): Promise<TerminalInfo[]>;
  /** `hostId` (instead of `root`) opens a shell in the home directory of an SSH host: the "Host terminal (no folder)". Starts a real PTY (ConPTY on Windows) in `root`. Rejects with LIMIT after DESKTOP_LIMITS.terminalMax and RUNTIME_UNAVAILABLE when node-pty cannot load. */
  create(opts: { root?: string; profile?: string; cols: number; rows: number; hostId?: string }): Promise<TerminalInfo>;
  /** Replays the retained output (DESKTOP_LIMITS.terminalBufferChars) so a re-mounted pane shows the screen, then streams as usual. */
  attach(opts: { id: string; cols: number; rows: number }): Promise<{ info: TerminalInfo; buffer: string }>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  /** Flow control: tell the main process how many characters of onData the terminal has consumed. */
  ack(id: string, chars: number): void;
  /** Kills the process (if still running) and forgets the terminal. */
  kill(id: string): Promise<void>;
  onData(listener: (event: TerminalDataEvent) => void): Unsubscribe;
  onExit(listener: (event: TerminalExitEvent) => void): Unsubscribe;
}

// ---------------------------------------------------------------- browser pane

/** CSS pixels relative to the renderer's viewport (the main process applies the zoom factor). */
export interface BrowserRect { x: number; y: number; width: number; height: number }
export interface BrowserViewState {
  viewId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Small favicon already converted to a data URL (the renderer's CSP does not allow remote images). */
  favicon?: string;
}
/** A page element chosen with the element picker. All strings are length-capped by the main process. */
/** A page element chosen with the element picker, as stored by the main process. The full payload (HTML, computed CSS...) stays on disk: fetch it with getElement(id). */
export interface BrowserPick { id: string; /** Chip title such as button#save.primary (never contains angle brackets). */ label: string; tag: string; url: string; title: string; /** Native view id of the tab the element is in. */ tabId: string }
/** A browser tab as the pane sees it, including tabs opened by the agent. */
export interface BrowserViewInfo extends BrowserViewState { origin: "user" | "agent" }
/** Full data of a picked element (mirrors core BrowserElementPayload). */
export type BrowserElementData = import("@opencursor/core/agent/browser/types").BrowserElementPayload;
export interface BrowserServer { url: string; port: number }
export interface BrowserGeneralPrefs { searchTemplate: string; startPage: string; newTabPage: "blank" | "startPage" | "servers"; openLinks: "newTab" | "sameTab" }
export type BrowserEvent =
  | ({ type: "state" } & BrowserViewState)
  | { type: "popup"; viewId: string; url: string }
  | { type: "blocked"; viewId: string; url: string; reason: "scheme" | "download" | "permission" | "domain" | "certificate"; detail?: string }
  /** The agent opened, selected or closed a tab: the pane adopts it (it did not create it). */
  | { type: "agent-tab"; action: "open" | "close" | "select"; viewId: string; url: string }
  | { type: "agent-activity"; viewId: string; active: boolean; label?: string }
  /** The agent started using the browser: show the Browser pane. */
  | { type: "reveal" }
  | { type: "download"; viewId: string; file: string; size: number; state: "started" | "completed" | "cancelled" | "failed" }
  | { type: "load-failed"; viewId: string; url: string; code: number; description: string }
  | { type: "focus-address"; viewId: string }
  | { type: "focused"; viewId: string }
  /** An application shortcut pressed while the page had the keyboard; the renderer replays it as a key event. */
  | { type: "shortcut"; viewId: string; key: string; code: string; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
  | { type: "crashed"; viewId: string; reason: string };

export interface DesktopBrowserApi {
  /** Creates a hidden native view. `persist` keeps cookies/storage between runs (named partition); default is an in-memory partition. */
  create(opts: { viewId: string; url?: string; persist?: boolean }): Promise<BrowserViewState>;
  navigate(viewId: string, url: string): Promise<BrowserViewState>;
  back(viewId: string): void;
  forward(viewId: string): void;
  reload(viewId: string, ignoreCache?: boolean): void;
  stop(viewId: string): void;
  /** Fire-and-forget; call on every layout change of the pane body (ResizeObserver, window resize, dock move). */
  setBounds(viewId: string, rect: BrowserRect): void;
  /** Hide/show the native view (it paints above all DOM, so menus, dialogs and drags hide it). */
  setVisible(viewId: string, visible: boolean): void;
  focus(viewId: string): void;
  /** JPEG data URL of the current page (<= 1280px wide) to show while the view is hidden; undefined when blank. */
  snapshot(viewId: string): Promise<string | undefined>;
  /** JPEG snapshot saved through a save dialog; resolves to the path, or undefined when cancelled. */
  saveScreenshot(viewId: string): Promise<string | undefined>;
  /** Starts (true) or cancels (false) the element picker; resolves with the clicked element, or undefined when cancelled with Escape. */
  pickElement(viewId: string, enabled: boolean): Promise<BrowserPick | undefined>;
  /** Local dev servers that accept connections on common ports (3000, 5173, 8080, ...). */
  detectServers(): Promise<BrowserServer[]>;
  openDevTools(viewId: string): Promise<void>;
  /** Every live tab (the pane adopts the agent's tabs on mount). */
  list(): Promise<BrowserViewInfo[]>;
  /** Lossless PNG data URL of the page at device resolution (used by the annotate tools). */
  captureFrame(viewId: string): Promise<{ dataUrl: string; width: number; height: number; scale: number } | undefined>;
  /** Stored payload of a picked element, or undefined when it was pruned. */
  getElement(id: string): Promise<BrowserElementData | undefined>;
  /** Sets (or clears with null) the user agent of one tab. */
  setUserAgent(viewId: string, userAgent: string | null): Promise<void>;
  /** Saves a composed image (data URL) through a save dialog; resolves to the path or undefined when cancelled. */
  saveImage(dataUrl: string, suggestedName?: string): Promise<string | undefined>;
  /** Address-bar behaviour from Settings > Browser > General (search engine template with %s, start page, new tab page, link handling). */
  prefs(): Promise<BrowserGeneralPrefs>;
  /** Takes over a tab the agent is driving: aborts its in-flight action. */
  takeOver(viewId: string): Promise<void>;
  destroy(viewId: string): Promise<void>;
  /** Clears cookies, storage and cache of both browser partitions. */
  clearData(): Promise<void>;
  onEvent(listener: (event: BrowserEvent) => void): Unsubscribe;
}

// ---------------------------------------------------------------- system helpers

export interface DesktopSystemApi {
  /** Shows a file or folder inside `root` in the OS file manager. */
  reveal(opts: { root?: string; path?: string }): Promise<void>;
  /**
   * Acts on one local file the user is looking at: open it with the default app, show it in the file manager, or save a copy
   * (Download, through a save dialog). Resolves to the saved path for "save" (undefined if cancelled) and to a message when the
   * file was refused (programs and scripts are never launched, only shown in the file manager).
   */
  fileAction(opts: { path: string; action: "open" | "reveal" | "save" }): Promise<{ saved?: string; refused?: string }>;
  /** https:// and http:// only. */
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Runs a standard edit command in the focused element (the chrome menu uses it; restore focus first). */
  edit(action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"): Promise<void>;
  /** Returns the new zoom factor. */
  setZoom(action: "in" | "out" | "reset"): Promise<number>;
  toggleFullScreen(): Promise<boolean>;
  /** Window menu: minimize, maximize/restore (toggles) or close the app window. */
  windowAction(action: "minimize" | "maximize" | "close"): Promise<{ maximized: boolean }>;
  /** The Appearance setting; the main process paints native UI and the title bar buttons to match. */
  setAppearance(value: "system" | "light" | "dark"): Promise<void>;
  /** The Hardware acceleration setting, saved for the next start (Electron only reads it before the app is ready). */
  setHardwareAcceleration?(enabled: boolean): Promise<void>;
  /** The Check for updates setting; the main process stops answering update checks while it is off. */
  setUpdateChecks?(enabled: boolean): Promise<void>;
}

// ---------------------------------------------------------------- settings modal

/** Main -> renderer: show or hide the in-window settings dialog. */
export type SettingsModalEvent = { type: "open"; section?: string } | { type: "close" };

/**
 * The settings dialog is a sandboxed iframe (settings.html) inside the main window. It has no preload, so
 * the dialog component relays its postMessage traffic through this API to the core SettingsPanel, which is
 * the same message protocol the VS Code settings tab speaks.
 */
export interface DesktopSettingsApi {
  /** Same as the ocursor.openSettings command: opens (or focuses) the dialog, optionally at a section id. */
  open(section?: string): Promise<void>;
  /** The dialog closed: the host hides the panel and stops forwarding messages until it opens again. */
  close(): void;
  /** Settings UI -> core SettingsPanel (validated, at most DESKTOP_LIMITS.settingsMessageBytes). */
  post(message: unknown): void;
  /** Core SettingsPanel -> settings UI. */
  onMessage(listener: (message: unknown) => void): Unsubscribe;
  onEvent(listener: (event: SettingsModalEvent) => void): Unsubscribe;
}

// ---------------------------------------------------------------- main-window prompts

/**
 * Questions the host asks (input boxes, pick lists, confirmations, the read-only text viewer, the quit confirmation) are shown
 * as dialogs inside the main window; the app never opens an extra window or OS message box for them.
 */
export interface DesktopPromptApi {
  /** The prompt host mounted: main resends any question still waiting. Call once per mount. */
  ready(): void;
  /** Main -> window: show a question. The answer goes back through answer() with the same id. */
  onQuestion(listener: (question: unknown) => void): Unsubscribe;
  /** Main -> window: the question was withdrawn (the host stopped waiting for it). */
  onCancel(listener: (event: { id?: string }) => void): Unsubscribe;
  /** Window -> main: the typed text, chosen indexes or pressed button; undefined (or anything invalid) means dismissed. */
  answer(id: string, value: unknown): void;
}

// ---------------------------------------------------------------- computer use (runtime state only)

export interface ComputerRuntimeState {
  /** An agent run currently controls the computer. */
  controlling: boolean;
  label?: string;
  /** The last run ended with an emergency stop. */
  stopped: boolean;
  /** Full access is active: the agent runs with every restriction bypassed. */
  fullAccess?: boolean;
  /** Registered emergency shortcut, for the banner text. */
  shortcut?: string;
}

/** Computer-use settings and the audit log travel over the settings channel (see ComputerSettingsRequest); this is only the live banner/stop button. */
export interface DesktopComputerApi {
  state(): Promise<ComputerRuntimeState>;
  /** Emergency stop. */
  stop(): Promise<void>;
  onState(listener: (state: ComputerRuntimeState) => void): Unsubscribe;
  /** Connected displays (name, resolution, scale, position) for the per-session Custom rules dialog. */
  displays(): Promise<import("@opencursor/core/agent/computer/types").ComputerDisplayInfo[]>;
  /** Fires when the display layout changes. */
  onDisplays(listener: (displays: import("@opencursor/core/agent/computer/types").ComputerDisplayInfo[]) => void): Unsubscribe;
}

// ---------------------------------------------------------------- Remote / SSH

export interface SshListResult {
  path: string;
  entries: { name: string; dir: boolean; link?: boolean; size?: number }[];
  parent?: string;
  truncated?: boolean;
}

export type SshHostsSnapshot = Omit<Extract<import("@opencursor/core/remote/messages").SshReply, { type: "sshHostsData" }>, "type">;

/**
 * SSH hosts and connections. A remote workspace is the reference `ssh://<hostId>/<path>` (see core/remote/ref):
 * pass it as `root` to fs / git / terminal, or to `selectWorkspace` to open a new chat there.
 */
export interface DesktopSshApi {
  hosts(options?: { refresh?: boolean }): Promise<SshHostsSnapshot>;
  /** Connects (password / passphrase / host-key questions appear as in-window dialogs). Resolves with the final state, `failed` included. */
  connect(hostId: string): Promise<import("@opencursor/core/remote/types").ConnectionState>;
  disconnect(hostId: string): Promise<void>;
  status(): Promise<Record<string, import("@opencursor/core/remote/types").ConnectionState>>;
  onStatus(listener: (event: { hostId: string; state: import("@opencursor/core/remote/types").ConnectionState }) => void): Unsubscribe;
  home(hostId: string): Promise<{ home: string; roots: string[] }>;
  list(options: { hostId: string; path: string; files?: boolean }): Promise<SshListResult>;
  mkdir(options: { hostId: string; path: string }): Promise<void>;
  /** Locate an unknown host: serve `fromHostId` (a host that no longer exists) with `toHostId`, so sessions that used it work again. */
  relink(fromHostId: string, toHostId: string): Promise<Record<string, string>>;
  /** Remove a "Locate host" link; the id is an unknown host again. Resolves with the remaining links. */
  unlink(fromHostId: string): Promise<Record<string, string>>;
}

// ---------------------------------------------------------------- window.desktop

/** Limits for the UI preferences kept by the app, so the desktop window and the browser view share one set. */
export const UI_PREF_LIMITS = { names: 64, nameChars: 48, valueBytes: 256 * 1024, totalBytes: 1024 * 1024 } as const;
export const UI_PREF_NAME = /^[a-z][A-Za-z0-9._-]{0,47}$/;

/**
 * Preferences of the chat UI (sidebar sort and grouping, pane layout, terminal and browser settings...). They live in
 * the app's data folder rather than in a page's localStorage, so the desktop window and the browser view show the same.
 */
export interface DesktopPrefsApi {
  /** Everything stored, by name. */
  all(): Promise<Record<string, unknown>>;
  /** Stores a JSON value; null removes the entry. */
  set(name: string, value: unknown): Promise<void>;
}

/** A newer desktop release than the running one. `url` downloads the file for this machine (or opens the release notes when none exists). */
export interface DesktopUpdateInfo { version: string; current: string; url: string; fileName?: string; notesUrl?: string; releasedAt?: string }
export interface DesktopUpdateApi {
  /** Resolves with the newer release, or undefined when up to date, offline, or checking is turned off. Answers are cached by the main process. */
  check(): Promise<DesktopUpdateInfo | undefined>;
}

/** Web access (the local web server plus its Cloudflare tunnel) as the single switch in the title bar. */
export interface DesktopRemoteState {
  /** The switch position: web access is asked to be on. */
  on: boolean;
  /**
   * off: nothing is served. starting: the server or its tunnel is not up yet. public: reachable through the tunnel.
   * local: served on this computer only (the tunnel failed or was turned off in Settings). error: the server did not start.
   */
  phase: "off" | "starting" | "public" | "local" | "error";
  /** Why it is not fully on (a missing cloudflared, a port in use). */
  error?: string;
}
export interface DesktopRemoteApi {
  state(): Promise<DesktopRemoteState>;
  /** Turns the web server and its tunnel on or off together. */
  set(on: boolean): Promise<DesktopRemoteState>;
  /** Copies the sign-in link to the clipboard (the tunnel address when it is up, else the local one). The access token never reaches the page. */
  copyLink(): Promise<{ kind: "public" | "local" }>;
}

export interface DesktopApi extends DesktopWorkspaceEvents {
  state(): Promise<DesktopState>;
  /** Opens the folder picker; with `path`, switches to a folder from folders.recent(). The app rebinds to it live (no restart) and resolves with the new state. */
  selectWorkspace(path?: string): Promise<DesktopState>;
  /** Returns to chatting without a folder, live (no restart); resolves immediately when no folder is open. */
  closeWorkspace(): Promise<DesktopState>;
  settings: DesktopSettingsApi;
  prompt: DesktopPromptApi;
  computer: DesktopComputerApi;
  folders: DesktopFoldersApi;
  fs: DesktopFsApi;
  git: DesktopGitApi;
  terminal: DesktopTerminalApi;
  browser: DesktopBrowserApi;
  system: DesktopSystemApi;
  /** Remote / SSH (desktop only). Optional so older fixtures keep compiling. */
  ssh?: DesktopSshApi;
  /** UI preferences shared by the desktop window and the browser view. Optional so older fixtures keep compiling. */
  prefs?: DesktopPrefsApi;
  /** Update check (desktop only). Optional so older fixtures keep compiling. */
  update?: DesktopUpdateApi;
  /** Web access switch (desktop window only; a browser view never gets it). Optional so older fixtures keep compiling. */
  remote?: DesktopRemoteApi;
  /** Which view (desktop window or browser) is in use. Optional so older fixtures keep compiling. */
  view?: DesktopViewApi;
  /** True when this page is the browser (web) view of the desktop app rather than its own window. */
  web?: boolean;
}

/** `window.desktop` in the Electron app, undefined in the VS Code webview and in tests. */
export function getDesktopApi(): DesktopApi | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { desktop?: DesktopApi }).desktop;
}

// ---------------------------------------------------------------- shared pure helpers

/**
 * Turns what a user typed in an address field into a navigable URL, or null.
 * http(s) only; bare host names get https:// (http:// for localhost and loopback);
 * "3000" means localhost:3000. The main process runs the same function again.
 */
export function normalizeBrowserUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value || value.length > DESKTOP_LIMITS.browserUrlChars) return null;
  if (/^\d{2,5}$/.test(value)) value = `localhost:${value}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    const local = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|[\w-]+\.localhost|[\w-]+\.test)(:|\/|$)/i.test(value);
    value = (local ? "http://" : "https://") + value;
  }
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
