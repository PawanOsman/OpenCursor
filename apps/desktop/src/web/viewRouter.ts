/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// One app, two possible views: the desktop window, or one signed-in browser (the web view). Exactly one is in use at a time.
//
// Every renderer-facing channel is registered through ipcMain.handle / ipcMain.on. The router wraps those registrations, so
// - a call from a view that is not in use is refused (fire-and-forget messages are dropped), and
// - the browser reaches the very same handlers (with an event that looks like the desktop window's), so no API is written twice.
// Every push to the renderer goes through the window's webContents.send; the router replaces that method and delivers each
// push to the view in use only. The view that is not in use shows a notice with "Use here" (the takeover channel).

export type ViewId = "desktop" | `browser:${string}`;

export interface ViewState { active: boolean; activeKind?: "desktop" | "browser"; activeLabel?: string }

/** A connected, signed-in browser. */
export interface RemoteView {
  id: string;
  label: string;
  /** Delivers a push (channel + arguments) to the browser. */
  push(channel: string, args: unknown[]): void;
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;
export interface IpcMainLike {
  handle(channel: string, listener: Handler): void;
  on(channel: string, listener: Handler): unknown;
}
export interface SenderLike { send(channel: string, ...args: unknown[]): void }

export const VIEW_CHANNEL = "desktop:view:active";
export const TAKEOVER_CHANNEL = "desktop:view:takeover";
export const VIEW_STATE_CHANNEL = "desktop:view:state";
/** Calls a view not in use may still make: reading the folder, view state and UI preferences while it boots, and taking over. */
const ALWAYS_ALLOWED = new Set([TAKEOVER_CHANNEL, VIEW_STATE_CHANNEL, "desktop:state", "desktop:prefs:all"]);
/** A browser that dropped (tunnel hiccup, laptop asleep) gets this long to come back before the desktop window takes over. */
export const RECONNECT_GRACE_MS = 15_000;

export class InactiveViewError extends Error {
  constructor() { super("[INACTIVE] OpenCursor is in use in another window. Choose Use here to continue in this one."); }
}

export interface ViewRouterOptions {
  /** The fake IPC event a browser call carries (the desktop window's sender, so existing sender checks pass). */
  remoteEvent(viewId: ViewId): unknown;
  /** Called after the view in use changed (reset prompts, close the settings dialog, reload the desktop window...). */
  onSwitch?(next: ViewId, previous: ViewId): void;
  /** Tells which view an Electron IPC event came from; anything not marked as a browser call is the desktop window. */
  viewOf?(event: unknown): ViewId;
  graceMs?: number;
  log?(message: string): void;
}

const REMOTE_MARK = Symbol.for("opencursor.remoteView");

export function markRemote<T extends object>(event: T, viewId: ViewId): T {
  Object.defineProperty(event, REMOTE_MARK, { value: viewId, enumerable: false });
  return event;
}
export function remoteViewOf(event: unknown): ViewId | undefined {
  return event && typeof event === "object" ? (event as Record<symbol, ViewId | undefined>)[REMOTE_MARK] : undefined;
}

export class ViewRouter {
  private active: ViewId = "desktop";
  private readonly handles = new Map<string, Handler>();
  private readonly listeners = new Map<string, Handler[]>();
  private readonly remotes = new Map<ViewId, RemoteView>();
  private localSend: SenderLike["send"] | undefined;
  private fallback: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ViewRouterOptions) {}

  /** Wraps ipcMain registrations. Call before any handler is registered. */
  install(ipc: IpcMainLike): void {
    const handle = ipc.handle.bind(ipc);
    const on = ipc.on.bind(ipc);
    ipc.handle = (channel, listener) => {
      this.handles.set(channel, listener);
      handle(channel, (event, ...args) => {
        if (!this.allowed(this.viewOf(event), channel)) throw new InactiveViewError();
        return listener(event, ...args);
      });
    };
    ipc.on = (channel, listener) => {
      const list = this.listeners.get(channel) ?? [];
      list.push(listener);
      this.listeners.set(channel, list);
      return on(channel, (event, ...args) => {
        if (!this.allowed(this.viewOf(event), channel)) return;
        listener(event, ...args);
      });
    };
  }

  /** Routes every push of the desktop window through the router. */
  attachDesktop(contents: SenderLike): void {
    this.localSend = contents.send.bind(contents);
    contents.send = (channel: string, ...args: unknown[]) => this.deliver(channel, args);
  }

  activeView(): ViewId { return this.active; }
  browserActive(): boolean { return this.active !== "desktop"; }
  activeRemote(): RemoteView | undefined { return this.remotes.get(this.active); }

  /** A browser signed in and connected: it becomes the view in use. */
  addRemote(view: RemoteView): ViewId {
    const id: ViewId = `browser:${view.id}`;
    this.remotes.set(id, view);
    this.activate(id);
    return id;
  }

  removeRemote(id: ViewId): void {
    if (!this.remotes.delete(id) || this.active !== id) return;
    // The browser in use went away: give it a moment to reconnect, then hand the app back to the desktop window.
    this.clearFallback();
    this.fallback = setTimeout(() => {
      this.fallback = undefined;
      if (!this.remotes.has(this.active)) this.activate("desktop");
    }, this.options.graceMs ?? RECONNECT_GRACE_MS);
    (this.fallback as { unref?: () => void }).unref?.();
  }

  /** Signs out every browser view (token changed, web access turned off). */
  dropAllRemotes(): void {
    const wasRemote = this.browserActive();
    this.remotes.clear();
    this.clearFallback();
    if (wasRemote) this.activate("desktop");
  }

  /** Makes `id` the view in use and tells every view where the app is now. */
  activate(id: ViewId): void {
    if (id !== "desktop" && !this.remotes.has(id)) return;
    this.clearFallback();
    const previous = this.active;
    this.active = id;
    if (previous !== id) this.options.log?.(`OpenCursor view in use: ${id === "desktop" ? "desktop window" : this.remotes.get(id)?.label ?? "browser"}`);
    this.broadcastState();
    if (previous !== id) this.options.onSwitch?.(id, previous);
  }

  /** Runs a browser's request/response call through the same handler the desktop window uses. */
  async invoke(viewId: ViewId, channel: string, args: unknown[]): Promise<unknown> {
    if (channel === TAKEOVER_CHANNEL) { this.activate(viewId); return undefined; }
    if (!this.allowed(viewId, channel)) throw new InactiveViewError();
    const handler = this.handles.get(channel);
    if (!handler) throw new Error(`[BAD_ARGUMENT] Unknown desktop channel ${channel}`);
    return handler(markRemote(this.options.remoteEvent(viewId) as object, viewId), ...args);
  }

  /** Runs a browser's fire-and-forget message through the desktop window's listeners. */
  post(viewId: ViewId, channel: string, args: unknown[]): void {
    if (!this.allowed(viewId, channel)) return;
    for (const listener of this.listeners.get(channel) ?? []) {
      try { listener(markRemote(this.options.remoteEvent(viewId) as object, viewId), ...args); }
      catch (error) { this.options.log?.(`desktop message ${channel} failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }

  /** The view-state a given view should show. */
  stateFor(viewId: ViewId): ViewState {
    if (viewId === this.active) return { active: true };
    const remote = this.remotes.get(this.active);
    return { active: false, activeKind: this.active === "desktop" ? "desktop" : "browser", ...(remote ? { activeLabel: remote.label } : {}) };
  }

  private broadcastState(): void {
    this.localSend?.(VIEW_CHANNEL, this.stateFor("desktop"));
    for (const [id, view] of this.remotes) view.push(VIEW_CHANNEL, [this.stateFor(id)]);
  }

  private deliver(channel: string, args: unknown[]): void {
    if (this.active === "desktop") { this.localSend?.(channel, ...args); return; }
    this.remotes.get(this.active)?.push(channel, args);
  }

  private allowed(viewId: ViewId, channel: string): boolean {
    return viewId === this.active || ALWAYS_ALLOWED.has(channel);
  }

  viewOf(event: unknown): ViewId {
    return remoteViewOf(event) ?? this.options.viewOf?.(event) ?? "desktop";
  }

  private clearFallback(): void {
    if (this.fallback) clearTimeout(this.fallback);
    this.fallback = undefined;
  }
}
