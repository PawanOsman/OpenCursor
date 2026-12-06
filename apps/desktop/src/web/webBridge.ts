/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Runs in the browser before renderer.js and stands in for the Electron preload: window.desktop and acquireVsCodeApi, carried
// over one WebSocket to the desktop app. Things that belong to the browser itself (links, clipboard, full screen) happen here.
import { createDesktopApi, limitedSubscribe, type DesktopTransport } from "../desktopApiFactory";
import { parseServerFrame, type ClientFrame } from "./wsProtocol";
import type { DesktopApi, WebviewApi } from "../protocol";

const RECONNECT_POLL_MS = 2_000;

/** http(s) links only, opened in a new tab without access back to this page. */
export function safeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch { return undefined; }
}

function connect() {
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const queue: string[] = [];
  let nextId = 0;
  let lost = false;
  const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);

  const write = (frame: ClientFrame) => {
    const text = JSON.stringify(frame);
    if (socket.readyState === WebSocket.OPEN) socket.send(text);
    else if (socket.readyState === WebSocket.CONNECTING) queue.push(text);
  };
  socket.addEventListener("open", () => { for (const text of queue.splice(0)) socket.send(text); });
  socket.addEventListener("message", event => {
    const frame = typeof event.data === "string" ? parseServerFrame(event.data) : undefined;
    if (!frame) return;
    if (frame.t === "result") {
      const call = pending.get(frame.id);
      if (!call) return;
      pending.delete(frame.id);
      if (frame.ok) call.resolve(frame.value); else call.reject(new Error(frame.error));
      return;
    }
    if (frame.ch === "webview:message") { window.dispatchEvent(new MessageEvent("message", { data: frame.args[0] })); return; }
    for (const listener of [...(listeners.get(frame.ch) ?? [])]) {
      try { listener(frame.args[0]); } catch (error) { console.error(error); }
    }
  });
  socket.addEventListener("close", event => {
    for (const call of pending.values()) call.reject(new Error("[OFFLINE] Lost the connection to OpenCursor."));
    pending.clear();
    if (lost) return;
    lost = true;
    // Signed out (token changed, "Sign out all browsers"): back to the sign-in page.
    if (event.code === 4401) { location.reload(); return; }
    showReconnecting();
  });

  const transport: DesktopTransport = {
    call: <T>(channel: string, ...args: unknown[]) => new Promise<T>((resolve, reject) => {
      if (lost) { reject(new Error("[OFFLINE] Lost the connection to OpenCursor.")); return; }
      const id = ++nextId;
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      write({ t: "call", id, ch: channel, args });
    }),
    post: (channel, ...args) => write({ t: "send", ch: channel, args }),
    subscribe: limitedSubscribe((channel, listener) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => { set.delete(listener); };
    }),
  };
  return transport;
}

/** A banner while the tunnel or the app is away; the page reloads (fresh state) once the app answers again. */
function showReconnecting(): void {
  const banner = document.createElement("div");
  banner.setAttribute("role", "status");
  banner.textContent = "Connection to OpenCursor lost. Reconnecting…";
  banner.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(0,0,0,.55);color:#fff;font:14px system-ui,sans-serif";
  document.body.appendChild(banner);
  const poll = () => {
    fetch("/api/ping", { cache: "no-store", credentials: "same-origin" })
      .then(response => response.ok ? location.reload() : setTimeout(poll, RECONNECT_POLL_MS))
      .catch(() => setTimeout(poll, RECONNECT_POLL_MS));
  };
  setTimeout(poll, RECONNECT_POLL_MS);
}

/**
 * Phones: the on-screen keyboard must not cover the composer. Browsers that honour interactive-widget=resizes-content already
 * shrink the page; others (iOS Safari) only shrink the visual viewport, so the page follows its height.
 */
export function followVisualViewport(win: Window = window): void {
  const viewport = win.visualViewport;
  if (!viewport) return;
  const root = win.document.documentElement;
  const update = () => {
    const covered = win.innerHeight - viewport.height > 1;
    root.style.height = covered ? `${Math.round(viewport.height)}px` : "";
    // Safari scrolls the page up to show the focused field; keep the app pinned to the top of the visible area.
    if (covered && win.scrollY !== 0) win.scrollTo(0, 0);
  };
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
}

function install(): void {
  followVisualViewport();
  // A sign-in link opened while already signed in: keep the token out of the address bar and history.
  if (/(^|[#&])token=/.test(location.hash.slice(1))) history.replaceState(null, "", location.pathname + location.search);
  const transport = connect();
  const remote = createDesktopApi(transport);
  const unsupported = (what: string) => Promise.reject(new Error(`[UNSUPPORTED] ${what} is available in the desktop window only.`));
  const api: DesktopApi = {
    ...remote,
    web: true,
    system: {
      ...remote.system,
      reveal: () => unsupported("Showing files in the file manager"),
      openExternal: async url => {
        const href = safeExternalUrl(url);
        if (!href) throw new Error("[BAD_ARGUMENT] Only web links can be opened.");
        window.open(href, "_blank", "noopener,noreferrer");
      },
      copyText: async text => { await navigator.clipboard.writeText(String(text)); },
      edit: async action => { if (action !== "paste") document.execCommand(action); },
      // Browser zoom (Ctrl +/-) does this in a browser.
      setZoom: async () => 1,
      toggleFullScreen: async () => {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
        return !!document.fullscreenElement;
      },
      // A browser tab has no window to minimize or close.
      windowAction: async () => ({ maximized: false }),
    },
  };
  let state: unknown;
  let acquired = false;
  const webview: WebviewApi = {
    postMessage: message => transport.post("webview:message", message),
    getState: <T>() => state as T | undefined,
    setState: value => { state = value; },
  };
  Object.defineProperty(window, "desktop", { value: Object.freeze(api), configurable: false, writable: false });
  Object.defineProperty(window, "acquireVsCodeApi", {
    configurable: false, writable: false,
    value: () => {
      if (acquired) throw new Error("The webview API can only be acquired once.");
      acquired = true;
      return webview;
    },
  });
}

if (typeof window !== "undefined" && typeof document !== "undefined" && !(window as { desktop?: unknown }).desktop) install();
