/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { app, clipboard, dialog, shell, type BrowserWindow } from "electron";
import { nativeDialogAllowed } from "./web/nativeDialogs";
import * as fs from "node:fs/promises";
import { readFileSync, watch, type FSWatcher } from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { smokeEnabled } from "./smokeMode";
import { terminalCwd } from "./noFolder";
import { FolderStore } from "./folderStore";
import { createWatchCoalescer } from "./fsWatchFilter";
import { isPlainLocalPath, sameFolder } from "./guard";
import type { HostAnswer, HostQuestion } from "@opencursor/ui/shared/hostPrompt";
import { DESKTOP_LIMITS, previewMimeFor } from "@opencursor/ui/shared/desktopApi";
import { hasNul } from "./fsApi";

export class Disposable {
  constructor(private readonly callback: () => unknown = () => {}) {}
  dispose(): void { this.callback(); }
  static from(...items: { dispose(): unknown }[]): Disposable { return new Disposable(() => items.forEach(item => item.dispose())); }
}
export class EventEmitter<T> {
  private listeners = new Set<(value: T) => unknown>();
  readonly event = (listener: (value: T) => unknown, thisArg?: unknown, disposables?: Disposable[]) => {
    const bound = thisArg ? listener.bind(thisArg) : listener;
    this.listeners.add(bound);
    const subscription = new Disposable(() => this.listeners.delete(bound));
    disposables?.push(subscription); return subscription;
  };
  fire(value: T): void { for (const listener of this.listeners) { try { const result = listener(value); if (result instanceof Promise) void result.catch(error => console.error("Desktop event handler failed", error)); } catch (error) { console.error("Desktop event handler failed", error); } } }
  dispose(): void { this.listeners.clear(); }
}
export class Uri {
  constructor(readonly scheme: string, readonly authority: string, readonly path: string, readonly query = "", readonly fragment = "") {}
  static file(value: string): Uri { const url = pathToFileURL(path.resolve(value)); return new Uri("file", url.host, decodeURIComponent(url.pathname)); }
  static parse(value: string): Uri { const url = new URL(value); return new Uri(url.protocol.slice(0, -1), url.host, decodeURIComponent(url.pathname), url.search.slice(1), url.hash.slice(1)); }
  static from(value: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri { return new Uri(value.scheme, value.authority ?? "", value.path ?? "", value.query, value.fragment); }
  static joinPath(base: Uri, ...parts: string[]): Uri { return base.scheme === "file" ? Uri.file(path.join(base.fsPath, ...parts)) : base.with({ path: path.posix.join(base.path, ...parts) }); }
  get fsPath(): string { return this.scheme === "file" ? fileURLToPath(this.toString()) : this.path; }
  with(value: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri { return new Uri(value.scheme ?? this.scheme, value.authority ?? this.authority, value.path ?? this.path, value.query ?? this.query, value.fragment ?? this.fragment); }
  toString(_skipEncoding?: boolean): string { return `${this.scheme}://${this.authority}${this.path.split("/").map(segment => encodeURIComponent(segment).replace(/%3A/gi, ":")).join("/")}${this.query ? `?${this.query}` : ""}${this.fragment ? `#${this.fragment}` : ""}`; }
  toJSON() { return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment }; }
}
export class Position { constructor(readonly line: number, readonly character: number) {} }
export class Range {
  readonly start: Position; readonly end: Position;
  constructor(start: Position | number, characterOrEnd: Position | number, endLine?: number, endCharacter?: number) {
    this.start = typeof start === "number" ? new Position(start, Number(characterOrEnd)) : start;
    this.end = characterOrEnd instanceof Position ? characterOrEnd : new Position(endLine ?? this.start.line, endCharacter ?? this.start.character);
  }
}
export class Selection extends Range { get anchor() { return this.start; } get active() { return this.end; } }
export class ThemeColor { constructor(readonly id: string) {} }
export class ThemeIcon { constructor(readonly id: string) {} }
export class TabInputTextDiff { constructor(readonly original: Uri, readonly modified: Uri) {} }
export class CancellationTokenSource {
  private changed = new EventEmitter<void>();
  readonly token = { isCancellationRequested: false, onCancellationRequested: this.changed.event };
  cancel() { if (!this.token.isCancellationRequested) { this.token.isCancellationRequested = true; this.changed.fire(); } }
  dispose() { this.changed.dispose(); }
}
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 };
export const ProgressLocation = { Notification: 15, Window: 10 };
export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
export const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };
export const DecorationRangeBehavior = { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 };
export const TextEditorRevealType = { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 };
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
export interface DesktopHostOptions {
  window: BrowserWindow;
  workspace?: string;
  /** Empty directory used as the cwd for anything that must run while no folder is open. */
  noFolderDir?: string;
  storageDir: string;
  extensionPath?: string;
  createPanel: (viewType: string, title: string, column: number, options: unknown) => unknown;
  onCommand?: (command: string, ...args: unknown[]) => unknown;
  /** Questions (input boxes, pick lists, confirmations, the text viewer) are asked in-window: in the Settings dialog while it is open, else in the main window. The desktop app never opens an OS box or an extra window for them. */
  /** Called for notices that need no answer ("Agent finished responding."): the desktop flashes the taskbar button when the window is not focused. */
  attention?: (text: string) => void;
  prompts?: { canPrompt(): boolean; prompt(request: HostQuestion, options?: { priority?: boolean; signal?: AbortSignal; mainWindow?: boolean }): Promise<HostAnswer> };
}
let options: DesktopHostOptions | undefined;
let configuration: Record<string, unknown> = {};
let configQueue = Promise.resolve();
const configurationChanged = new EventEmitter<{ affectsConfiguration: (section: string) => boolean }>();
const workspaceChanged = new EventEmitter<{ added: unknown[]; removed: unknown[] }>();
function host(): DesktopHostOptions { if (!options) throw new Error("Desktop host has not been configured"); return options; }
export function configureHost(value: DesktopHostOptions): void {
  options = value;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(value.storageDir, "configuration.json"), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) configuration = parsed as Record<string, unknown>;
    else throw new Error("Invalid desktop configuration file");
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (value.workspace) void ensureFolderTrust(value.workspace);
}
/** Rebinds the host to another folder (undefined = none) and tells everything that watches the workspace (index, file watchers). A no-op for the folder already bound. */
export function setWorkspace(root?: string): void {
  const next = root ? path.resolve(root) : undefined;
  if (host().workspace === next) return;
  const previous = workspace.workspaceFolders;
  host().workspace = next;
  workspaceChanged.fire({ added: workspace.workspaceFolders ?? [], removed: previous ?? [] });
  if (next) void ensureFolderTrust(next);
}

// Folder trust. A folder is untrusted (workspace.isTrusted is false) the first time it is opened, until the user answers "Trust this
// folder?" once; the answer is kept by real path in the folder store. Project hooks only run in a trusted folder. Smoke runs have
// no one to answer, so they keep the old behaviour (always trusted). No folder open: nothing project-scoped exists, so trusted.
const trustedFolders: string[] = [];
const askedFolders = new Set<string>();
const trustChecks = new Map<string, Promise<boolean>>();
let trustStore: FolderStore | undefined;
const smokeRun = (): boolean => smokeEnabled();
const folderTrusted = (root: string | undefined): boolean => !root || smokeRun() || trustedFolders.some(item => sameFolder(item, root));
const TRUST_YES = "Trust folder";
/** Resolves whether `root` is trusted, asking the user the first time it is opened (a declined folder is asked again after a restart). */
export function ensureFolderTrust(root: string): Promise<boolean> {
  const pending = trustChecks.get(root);
  if (pending) return pending;
  const check = (async (): Promise<boolean> => {
    if (smokeRun()) return true;
    if (trustedFolders.some(item => sameFolder(item, root))) return true;
    if (!isPlainLocalPath(root)) return false;
    try {
      const real = await fs.realpath(root);
      const store = trustStore ??= new FolderStore(path.join(host().storageDir, "recent-folders.json"));
      if (!await store.isTrusted(real)) {
        const prompts = options?.prompts;
        if (askedFolders.has(real) || !prompts?.canPrompt()) return false;
        askedFolders.add(real);
        const answer = await prompts.prompt({ kind: "confirm", level: "warning", message: "Trust this folder?", buttons: [TRUST_YES, "Don't trust"],
          detail: [real, "", "Project hooks in a trusted folder can run commands on your computer. Only trust folders whose contents you wrote or have reviewed. If you don't trust it, the folder still opens, but its project hooks stay off."].join("\n") });
        if (answer !== TRUST_YES) return false;
        await store.trust(real);
      }
      trustedFolders.push(real, path.resolve(root));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") console.warn("Could not check whether the folder is trusted", error);
      return false;
    }
  })().finally(() => { trustChecks.delete(root); });
  trustChecks.set(root, check);
  return check;
}
const unsupported = (name: string): never => { throw new Error(`${name} requires an editor language service and is not available in the desktop host.`); };
const noopEvent = new EventEmitter<unknown>();
const commandsRegistry = new Map<string, (...args: unknown[]) => unknown>();
export const commands = {
  registerCommand(name: string, callback: (...args: any[]) => unknown, thisArg?: unknown): Disposable { commandsRegistry.set(name, callback.bind(thisArg)); return new Disposable(() => commandsRegistry.delete(name)); },
  async executeCommand<T = unknown>(name: string, ...args: unknown[]): Promise<T> {
    const registered = commandsRegistry.get(name);
    if (registered) return await registered(...args) as T;
    if (name === "revealInExplorer" || name === "revealFileInOS") { const uri = args[0]; if (!(uri instanceof Uri)) throw new Error("Invalid file URI"); shell.showItemInFolder(uri.fsPath); return undefined as T; }
    if (name === "simpleBrowser.show") { const value = args[0]; if (typeof value !== "string") throw new Error("Invalid web URL"); await env.openExternal(Uri.parse(value)); return undefined as T; }
    if (options?.onCommand && !name.startsWith("vscode.")) return await options.onCommand(name, ...args) as T;
    return unsupported(name);
  },
  async getCommands(): Promise<string[]> { return [...commandsRegistry.keys()]; },
};
const virtualDocuments = new Map<string, { provideTextDocumentContent(uri: Uri): string | Promise<string> }>();
const defaults: Record<string, unknown> = { "ocursor.executionMode": "local", "ocursor.enableWorkspaceContext": true, "ocursor.enableFileReading": true, "ocursor.enableTerminalSuggestions": true };
export const workspace = {
  get workspaceFolders() { return options?.workspace ? [{ uri: Uri.file(options.workspace), name: path.basename(options.workspace), index: 0 }] : undefined; },
  get name() { return options?.workspace ? path.basename(options.workspace) : undefined; },
  get rootPath() { return options?.workspace; },
  get isTrusted() { return folderTrusted(options?.workspace); },
  textDocuments: [] as DesktopDocument[],
  getConfiguration(section = "") {
    const key = (name: string) => section ? `${section}.${name}` : name;
    return {
      get<T>(name: string, fallback?: T): T | undefined { return (Object.hasOwn(configuration, key(name)) ? configuration[key(name)] : defaults[key(name)] ?? fallback) as T | undefined; },
      has: (name: string) => Object.hasOwn(configuration, key(name)),
      inspect: (name: string) => ({ key: key(name), globalValue: configuration[key(name)], workspaceValue: undefined, workspaceFolderValue: undefined }),
      update(name: string, value: unknown, _target?: number): Promise<void> {
        const operation = configQueue.then(async () => {
          const next = { ...configuration };
          if (value === undefined) delete next[key(name)]; else next[key(name)] = value;
          const file = path.join(host().storageDir, "configuration.json");
          await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
          await fs.writeFile(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
          await fs.rename(file + ".tmp", file); configuration = next;
          const changedKey = key(name);
          configurationChanged.fire({ affectsConfiguration: requested => changedKey === requested || changedKey.startsWith(requested + ".") });
        });
        configQueue = operation.catch(() => {}); return operation;
      },
    };
  },
  onDidChangeConfiguration: configurationChanged.event,
  onDidChangeWorkspaceFolders: workspaceChanged.event,
  onDidSaveTextDocument: noopEvent.event,
  onDidChangeTextDocument: noopEvent.event,
  onDidOpenTextDocument: noopEvent.event,
  onDidCloseTextDocument: noopEvent.event,
  getWorkspaceFolder(uri: Uri) {
    const folder = workspace.workspaceFolders?.[0];
    if (!folder) return undefined;
    const relative = path.relative(folder.uri.fsPath, uri.fsPath);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative)) ? folder : undefined;
  },
  asRelativePath(value: Uri | string, _includeFolder?: boolean): string { const file = typeof value === "string" ? value : value.fsPath; return options?.workspace ? path.relative(options.workspace, file).replace(/\\/g, "/") : file; },
  fs: {
    readFile: (uri: Uri) => fs.readFile(uri.fsPath),
    writeFile: (uri: Uri, value: Uint8Array) => fs.writeFile(uri.fsPath, value),
    async stat(uri: Uri) { const stat = await fs.stat(uri.fsPath); return { type: stat.isDirectory() ? FileType.Directory : FileType.File, ctime: stat.ctimeMs, mtime: stat.mtimeMs, size: stat.size }; },
    async readDirectory(uri: Uri) { return (await fs.readdir(uri.fsPath, { withFileTypes: true })).map(entry => [entry.name, entry.isDirectory() ? FileType.Directory : entry.isSymbolicLink() ? FileType.SymbolicLink : FileType.File] as const); },
    createDirectory: (uri: Uri) => fs.mkdir(uri.fsPath, { recursive: true }).then(() => {}),
    async delete(uri: Uri, value?: { recursive?: boolean; useTrash?: boolean }) { if (value?.useTrash) await shell.trashItem(uri.fsPath); else await fs.rm(uri.fsPath, { recursive: value?.recursive ?? false }); },
    rename: (source: Uri, target: Uri) => fs.rename(source.fsPath, target.fsPath),
    copy: (source: Uri, target: Uri, value?: { overwrite?: boolean }) => fs.cp(source.fsPath, target.fsPath, { recursive: true, force: value?.overwrite ?? false, errorOnExist: !value?.overwrite }),
  },
  async openTextDocument(value: Uri | string | { content?: string; language?: string }) {
    const uri = value instanceof Uri ? value : typeof value === "string" ? Uri.file(value) : Uri.from({ scheme: "untitled", path: `/${randomUUID()}` });
    const provider = virtualDocuments.get(uri.scheme);
    // Media and PDFs are shown by the viewer from the file itself (showTextDocument); no text is read here.
    if (uri.scheme === "file" && !provider) { const mime = previewMimeFor(uri.fsPath); if (mime && mime !== "image/svg+xml") return new DesktopDocument(uri, ""); }
    if (uri.scheme === "file" && !provider && (await fs.stat(uri.fsPath)).size > 8 * 1024 * 1024) throw new Error("The desktop file viewer supports files up to 8 MiB.");
    const text = typeof value === "object" && !(value instanceof Uri) ? value.content ?? "" : provider ? await provider.provideTextDocumentContent(uri) : await fs.readFile(uri.fsPath, "utf8");
    return new DesktopDocument(uri, text);
  },
  registerTextDocumentContentProvider(scheme: string, provider: { provideTextDocumentContent(uri: Uri): string | Promise<string> }) { virtualDocuments.set(scheme, provider); return new Disposable(() => virtualDocuments.delete(scheme)); },
  createFileSystemWatcher(_pattern: string) {
    const created = new EventEmitter<Uri>(), changed = new EventEmitter<Uri>(), deleted = new EventEmitter<Uri>();
    let watcher: FSWatcher | undefined;
    let coalescer: ReturnType<typeof createWatchCoalescer> | undefined;
    // Follows the working folder: re-created on the new root after a live folder switch, idle while no folder is open.
    const start = () => {
      const root = options?.workspace;
      if (!root) return;
      try {
        // Ignored trees are filtered, and bursts per path collapsed, before any stat runs.
        const toUri = (rel: string) => Uri.file(path.join(root, rel));
        const events = coalescer = createWatchCoalescer(
          { created: rel => created.fire(toUri(rel)), changed: rel => changed.fire(toUri(rel)), deleted: rel => deleted.fire(toUri(rel)) },
          rel => fs.stat(path.join(root, rel)).then(() => true, () => false),
        );
        watcher = watch(root, { recursive: true }, (event, filename) => events.push(event, filename));
        watcher.on("error", error => console.error("Desktop file watcher failed", error));
      } catch (error) { watcher = undefined; console.error("Desktop file watcher failed", error); }
    };
    const stop = () => { watcher?.close(); watcher = undefined; coalescer?.dispose(); coalescer = undefined; };
    start();
    const rebind = workspaceChanged.event(() => { stop(); start(); });
    return { onDidCreate: created.event, onDidChange: changed.event, onDidDelete: deleted.event, dispose() { rebind.dispose(); stop(); created.dispose(); changed.dispose(); deleted.dispose(); } };
  },
  async applyEdit(): Promise<boolean> { return unsupported("Workspace edits"); },
};
class DesktopDocument {
  version = 1; isDirty = false; isUntitled: boolean; isClosed = false; languageId = "plaintext"; eol = 1;
  constructor(readonly uri: Uri, private readonly content: string) { this.isUntitled = uri.scheme === "untitled"; }
  get fileName() { return this.uri.fsPath; }
  get lineCount() { return this.content.split(/\r?\n/).length; }
  getText(range?: Range): string {
    if (!range) return this.content;
    const lines = this.content.split(/\r?\n/).slice(range.start.line, range.end.line + 1);
    if (lines.length === 1) return lines[0].slice(range.start.character, range.end.character);
    lines[0] = lines[0].slice(range.start.character); lines[lines.length - 1] = lines[lines.length - 1].slice(0, range.end.character); return lines.join("\n");
  }
  lineAt(line: number) { const text = this.content.split(/\r?\n/)[line] ?? ""; return { text, lineNumber: line, range: new Range(line, 0, line, text.length), isEmptyOrWhitespace: !text.trim() }; }
}
const textOf = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
/** VS Code labels may start with an icon reference such as "$(add) "; there is no icon font here. */
const plainLabel = (label: string): string => label.replace(/\$\([\w-]+\)\s*/g, "");
async function message(type: "info" | "warning" | "error", text: string, ...items: unknown[]): Promise<string | undefined> {
  // Smoke runs have no one to press OK: log instead of blocking the run on a native box.
  // Smoke runs auto-dismiss prompts unless a smoke script (ssh-smoke) sets OPENCURSOR_SMOKE_REAL_PROMPTS=1 to drive them.
  if (smokeEnabled() && process.env.OPENCURSOR_SMOKE_REAL_PROMPTS !== "1") { console.info(`[${type}] ${text}`); return undefined; }
  const buttons = items.filter((value): value is string => typeof value === "string");
  const prompts = options?.prompts;
  if (prompts?.canPrompt()) {
    const detail = items.find((value): value is { detail: string } => !!value && typeof value === "object" && typeof (value as { detail?: unknown }).detail === "string")?.detail;
    const secure = items.some(value => !!value && typeof value === "object" && (value as { secure?: unknown }).secure === true);
    const answer = await prompts.prompt({ kind: "confirm", level: type, message: text, detail, buttons }, secure ? { mainWindow: true } : undefined);
    return typeof answer === "string" ? answer : undefined;
  }
  // No window to ask (it is closing): log it, never fall back to an OS box.
  console.warn(`[${type}] ${text}`);
  return undefined;
}
/** Shows text (output channel, terminal output) in the read-only in-window viewer. Never waits for the viewer to be closed. */
function showText(title: string, text: string): void {
  if (smokeEnabled()) { console.info(`[output] ${title}`); return; }
  const prompts = options?.prompts;
  if (!prompts?.canPrompt()) { console.info(`[output] ${title} was not shown: no window is available`); return; }
  // Opens at the end, where the newest output is.
  const lastLine = Math.max(0, text.split("\n").length - 1);
  void prompts.prompt({ kind: "view", title: title || "Output", text, line: lastLine }).catch(error => console.error("Desktop output viewer failed", error));
}
interface DialogOptions { canSelectFiles?: boolean; canSelectFolders?: boolean; canSelectMany?: boolean; defaultUri?: Uri; title?: string; filters?: Record<string, string[]>; saveLabel?: string; openLabel?: string }
const terminals: DesktopTerminal[] = [];
const terminalClosed = new EventEmitter<DesktopTerminal>();
class DesktopTerminal {
  private process: ChildProcess | undefined;
  private buffer = "";
  readonly creationOptions: { name: string; shellPath?: string };
  constructor(readonly name: string, private readonly shellPath?: string) { this.creationOptions = { name, shellPath }; }
  readonly processId = Promise.resolve(undefined);
  sendText(text: string, addNewLine = true) {
    if (this.process) throw new Error("This desktop terminal is already running a command");
    const windows = process.platform === "win32";
    this.process = spawn(this.shellPath ?? (windows ? "powershell.exe" : "/bin/bash"), windows ? ["-NoLogo", "-NoProfile", "-Command", text] : ["-lc", text], { cwd: terminalCwd(options?.workspace, options?.noFolderDir), windowsHide: true });
    this.process.stdout?.on("data", data => { this.buffer = (this.buffer + String(data)).slice(-1000000); });
    this.process.stderr?.on("data", data => { this.buffer = (this.buffer + String(data)).slice(-1000000); });
    this.process.on("error", error => { this.buffer += error.message; void message("error", `Terminal command failed: ${error.message}`); });
    this.process.on("exit", () => { this.process = undefined; terminalClosed.fire(this); });
    void addNewLine;
  }
  async show(_preserveFocus?: boolean) { if (this.buffer) showText(this.name, this.buffer); }
  hide() {}
  dispose() { this.process?.kill(); terminals.splice(terminals.indexOf(this), 1); }
}
/** What to show for a file that is media or binary; undefined for ordinary text (or when it cannot be read). */
async function describeBinaryFile(file: string): Promise<{ media?: { mime: string; dataUrl: string }; binary?: boolean; size: number } | undefined> {
  try {
    const info = await fs.stat(file);
    if (!info.isFile()) return undefined;
    const mime = previewMimeFor(file);
    if (mime && mime !== "image/svg+xml" && info.size <= DESKTOP_LIMITS.fsPreviewBytes) return { media: { mime, dataUrl: `data:${mime};base64,${(await fs.readFile(file)).toString("base64")}` }, size: info.size };
    const handle = await fs.open(file, "r");
    try {
      const head = Buffer.alloc(Math.min(info.size, 8192));
      await handle.read(head, 0, head.length, 0);
      return hasNul(head) || mime ? { binary: true, size: info.size } : undefined;
    } finally { await handle.close(); }
  } catch { return undefined; }
}

export const window = {
  visibleTextEditors: [] as unknown[], activeTextEditor: undefined,
  terminals, onDidCloseTerminal: terminalClosed.event,
  onDidChangeActiveTextEditor: noopEvent.event, onDidChangeVisibleTextEditors: noopEvent.event,
  get state() { return { focused: options?.window.isFocused() ?? false }; },
  tabGroups: { all: [] as { tabs: unknown[] }[], close: async () => unsupported("Editor tabs") },
  // A notice with nothing to choose is informational ("Settings saved"): never cover the settings dialog with an OS box.
  showInformationMessage: (text: string, ...items: unknown[]) => {
    if (!items.some(item => typeof item === "string")) { console.info(text); try { options?.attention?.(text); } catch { /* a missing window must not break the caller */ } return Promise.resolve(undefined); }
    return message("info", text, ...items);
  },
  showWarningMessage: (text: string, ...items: unknown[]) => message("warning", text, ...items),
  showErrorMessage: (text: string, ...items: unknown[]) => message("error", text, ...items),
  async showOpenDialog(value: DialogOptions = {}): Promise<Uri[] | undefined> {
    if (!nativeDialogAllowed(value.title || "Choosing files")) return undefined;
    const result = await dialog.showOpenDialog(host().window, { title: value.title, defaultPath: value.defaultUri?.fsPath, buttonLabel: value.openLabel, filters: value.filters ? Object.entries(value.filters).map(([name, extensions]) => ({ name, extensions })) : undefined,
      properties: [...(value.canSelectFolders ? ["openDirectory" as const] : []), ...(value.canSelectFiles !== false ? ["openFile" as const] : []), ...(value.canSelectMany ? ["multiSelections" as const] : [])] });
    return result.canceled ? undefined : result.filePaths.map(value => Uri.file(value));
  },
  async showSaveDialog(value: DialogOptions = {}): Promise<Uri | undefined> { if (!nativeDialogAllowed(value.title || "Saving a file")) return undefined; const result = await dialog.showSaveDialog(host().window, { title: value.title, defaultPath: value.defaultUri?.fsPath, buttonLabel: value.saveLabel }); return result.canceled || !result.filePath ? undefined : Uri.file(result.filePath); },
  async showQuickPick<T extends string | { label: string }>(items: readonly T[] | Promise<readonly T[]>, value?: { title?: string; placeHolder?: string; canPickMany?: boolean }, _token?: unknown): Promise<T | T[] | undefined> {
    const resolved = await items;
    const labels = resolved.map(item => typeof item === "string" ? item : item.label);
    const prompts = options?.prompts;
    const selected = prompts?.canPrompt()
      ? await prompts.prompt({ kind: "pick", title: value?.title, placeholder: value?.placeHolder, many: value?.canPickMany,
        items: resolved.map(item => typeof item === "string" ? { label: plainLabel(item) } : { label: plainLabel(item.label), description: textOf((item as { description?: unknown }).description), detail: textOf((item as { detail?: unknown }).detail) }) })
      : undefined;
    if (!Array.isArray(selected)) return undefined;
    const itemsSelected = selected.filter(index => Number.isInteger(index) && index >= 0 && index < resolved.length).map(index => resolved[index]);
    return value?.canPickMany ? itemsSelected : itemsSelected[0];
  },
  async showInputBox(value?: { title?: string; prompt?: string; placeHolder?: string; value?: string; password?: boolean; validateInput?: (value: string) => unknown | Promise<unknown> }, _token?: unknown): Promise<string | undefined> {
    let initial = value?.value;
    let error: string | undefined;
    while (true) {
      const prompts = options?.prompts;
      const answer = prompts?.canPrompt()
        ? await prompts.prompt({ kind: "input", title: value?.title, prompt: value?.prompt, placeholder: value?.placeHolder, value: initial, password: value?.password, error })
        : undefined;
      if (typeof answer !== "string") return undefined;
      const invalid = await value?.validateInput?.(answer);
      if (!invalid) return answer;
      error = typeof invalid === "string" ? invalid : "The supplied value is invalid.";
      initial = answer;
    }
  },
  async showTextDocument(value: DesktopDocument | Uri, _options?: unknown) {
    // Images, video, audio, PDFs and other binary files are shown as such, not as garbled text.
    // The sidebar passes an already-opened document, so the file is identified by its uri either way.
    const fileUri = value instanceof Uri ? value : value.uri;
    if (fileUri.scheme === "file") {
      const shown = await describeBinaryFile(fileUri.fsPath);
      if (shown) {
        const prompts = options?.prompts;
        setTimeout(() => {
          if (!prompts?.canPrompt()) { console.info(`[viewer] ${path.basename(fileUri.fsPath)} was not shown: no window is available`); return; }
          void prompts.prompt({ kind: "view", title: path.basename(fileUri.fsPath), text: "", path: fileUri.fsPath, ...shown }).catch(error => console.error("Desktop file viewer failed", error));
        }, 0);
        return { document: new DesktopDocument(fileUri, ""), selection: new Selection(0, 0, 0, 0), revealRange: (_range: Range, _type?: number) => {} };
      }
    }
    const doc = value instanceof Uri ? await workspace.openTextDocument(value) : value;
    // Never hand an agent-selected path to the OS shell: executable files must be displayed as text rather than launched
    // outside the approval boundary. The text opens in a read-only in-window dialog, never in a new window.
    const prompts = options?.prompts;
    let line = 0, endLine: number | undefined;
    // Callers reveal a range right after this resolves: wait one tick so the dialog opens at that line.
    setTimeout(() => {
      if (!prompts?.canPrompt()) { console.info(`[viewer] ${path.basename(doc.fileName)} was not shown: no window is available`); return; }
      void prompts.prompt({ kind: "view", title: path.basename(doc.fileName) || "Untitled", text: doc.getText(), line, endLine, ...(doc.uri.scheme === "file" ? { path: doc.fileName } : {}) }).catch(error => console.error("Desktop file viewer failed", error));
    }, 0);
    return { document: doc, selection: new Selection(0, 0, 0, 0), revealRange: (range: Range, _type?: number) => { line = Math.max(0, Math.floor(range.start.line)); endLine = Math.max(line, Math.floor(range.end?.line ?? line)); } };
  },
  createWebviewPanel(viewType: string, title: string, column: number, value: unknown) { return host().createPanel(viewType, title, column, value); },
  createOutputChannel(name: string) {
    let output = "";
    const append = (value: string) => { output = (output + value.replace(/(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token)[\s\"':=]+[^\s,}\"]+/gi, "$1=[redacted]")).slice(-200000); };
    return { name, appendLine: (value: string) => append(value + "\n"), append,
      clear() { output = ""; }, show() { showText(name, output || `${name}: no output yet`); }, hide() {},
      dispose() { output = ""; }, replace(value: string) { output = ""; append(value); } };
  },
  withProgress<T>(_options: unknown, task: (progress: { report(value: unknown): void }, token: CancellationTokenSource["token"]) => Promise<T>): Promise<T> { const cancellation = new CancellationTokenSource(); return task({ report() {} }, cancellation.token).finally(() => cancellation.dispose()); },
  createTerminal(value: string | { name?: string; shellPath?: string }) { const terminal = new DesktopTerminal(typeof value === "string" ? value : value.name ?? "Terminal", typeof value === "string" ? undefined : value.shellPath); terminals.push(terminal); return terminal; },
  createTextEditorDecorationType(_options: unknown) { return new Disposable(); },
};
export const env = {
  appName: "OpenCursor", desktop: true, appRoot: app.getAppPath(), language: app.getLocale(), uriScheme: "opencursor", remoteName: undefined,
  clipboard: { readText: async () => clipboard.readText(), writeText: async (value: string) => clipboard.writeText(value) },
  async openExternal(uri: Uri): Promise<boolean> { if (!["https", "http"].includes(uri.scheme)) throw new Error("Only HTTP(S) external links are permitted"); await shell.openExternal(uri.toString()); return true; },
};
export const extensions = { all: [] as unknown[], getExtension: (_id: string) => undefined };
export const languages = { getDiagnostics: (_uri?: Uri): never => unsupported("Diagnostics"), registerCodeLensProvider: (_selector: unknown, _provider: unknown) => new Disposable() };
