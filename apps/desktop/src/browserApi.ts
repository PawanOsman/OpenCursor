/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { app, dialog, session, WebContentsView, type Session, type WebContents } from "electron";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as path from "node:path";
import { DESKTOP_LIMITS, type BrowserEvent, type BrowserPick, type BrowserServer, type BrowserViewState } from "@opencursor/ui/shared/desktopApi";
import { fail, handle, listen, opts, viewId as viewIdArg, type IpcHost } from "./ipcCommon";
import { bool } from "./guard";
import type { HostAnswer, HostQuestion } from "@opencursor/ui/shared/hostPrompt";
import { questionForPageDialog, replyForPageDialog, type PageDialogEvent } from "./pageDialog";
import { clampRect, cleanUserAgent, isAllowedUrl, isForwardedShortcut, parseUserUrl, PopupGate, SERVER_PORTS } from "./browserPolicy";
import { elementHooks, hooks, type ViewSummary } from "./browser/runtime";
import { PICKER_SCRIPT, toPayload } from "./browser/picker";
import { newElementId } from "./browser/elementStore";
import { nativeDialogAllowed } from "./web/nativeDialogs";

const PARTITION_MEMORY = "opencursor-browser";
const PARTITION_PERSIST = "persist:opencursor-browser";
const MAX_SNAPSHOT_WIDTH = 1280;

interface View {
  id: string;
  owner: number;
  view: WebContentsView;
  rect: { x: number; y: number; width: number; height: number };
  visible: boolean;
  pendingUrl?: string;
  favicon?: string;
  faviconSource?: string;
  stateTimer?: NodeJS.Timeout;
  picker?: (pick: BrowserPick | undefined) => void;
  pickContexts?: number[];
  /** Page dialogs (alert/confirm/prompt) waiting for the user; withdrawn when the page navigates or the view closes. */
  dialogs: Set<AbortController>;
  /** Who made the tab: the user in the pane, or the agent (Browser tool). Agent tabs outlive the pane. */
  origin: "user" | "agent";
  ownerRun?: string;
  /** Partition the view lives in (profile). */
  partition: string;
  /** Aborts the agent's in-flight action when the user takes the tab over. */
  takeOver?: () => void;
  /** Visible but parked far outside the window so a hidden agent tab still renders and acknowledges input quickly. */
  parked?: boolean;
  /** Resolves when the blank page of a new agent tab has loaded (the renderer exists from then on). */
  ready?: Promise<unknown>;
}
export type BrowserViewHandle = View;
/** Where a page's alert/confirm/prompt is asked: the main window (never a native box). */
export interface PagePrompts { canPrompt(): boolean; prompt(request: HostQuestion, options?: { signal?: AbortSignal }): Promise<HostAnswer> }

const views = new Map<string, View>();
const knownPartitions = new Set<string>([PARTITION_MEMORY, PARTITION_PERSIST]);
const configured = new WeakSet<Session>();
let activeHost: IpcHost | undefined;
let pagePrompts: PagePrompts | undefined;

const cap = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : "";
// A closed view can lose its webContents entirely, so a late timer must not assume it exists.
const alive = (v: View) => { const wc = v.view?.webContents; return !!wc && !wc.isDestroyed(); };

function emit(event: BrowserEvent): void {
  try { activeHost?.send("desktop:browser:event", event); } catch { /* window is closing */ }
}

function stateOf(v: View): BrowserViewState {
  const wc = v.view.webContents;
  const history = wc.navigationHistory;
  return {
    viewId: v.id, url: v.pendingUrl ?? wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(),
    canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), ...(v.favicon ? { favicon: v.favicon } : {}),
  };
}
function scheduleState(v: View): void {
  if (v.stateTimer) return;
  v.stateTimer = setTimeout(() => {
    v.stateTimer = undefined;
    if (views.get(v.id) === v && alive(v)) emit({ type: "state", ...stateOf(v) });
  }, 16);
}

function applyBounds(v: View): void {
  if (!alive(v) || !activeHost) return;
  v.parked = false;
  const win = activeHost.window();
  if (win.isDestroyed()) return;
  const zoom = win.webContents.getZoomFactor();
  const bounds = { x: Math.round(v.rect.x * zoom), y: Math.round(v.rect.y * zoom), width: Math.round(v.rect.width * zoom), height: Math.round(v.rect.height * zoom) };
  const show = v.visible && bounds.width > 0 && bounds.height > 0;
  if (show) v.view.setBounds(bounds);
  v.view.setVisible(show);
}
/** Called after the window zoom factor changes: view bounds are scaled by it. */
export function reapplyBrowserBounds(): void { for (const v of views.values()) applyBounds(v); }

function configureSession(ses: Session, partition = ""): void {
  if (configured.has(ses)) return;
  configured.add(ses);
  knownPartitions.add(partition);
  // The settings-driven handlers (permissions, header rules, cookies policy, downloads, certificates, proxy) replace the plain defaults below.
  if (hooks.configureSession) { hooks.configureSession(ses, partition); return; }
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  ses.on("will-download", (event, item, contents) => {
    event.preventDefault();
    const owner = [...views.values()].find(v => alive(v) && v.view.webContents.id === contents?.id);
    emit({ type: "blocked", viewId: owner?.id ?? "", url: cap(item.getURL(), DESKTOP_LIMITS.browserUrlChars), reason: "download" });
  });
  // The pane is for web pages only; local files and browser-internal pages stay out of reach.
  ses.webRequest.onBeforeRequest({ urls: ["file://*/*", "chrome://*/*"] }, (_details, callback) => callback({ cancel: true }));
}

async function fetchFavicon(ses: Session, url: string): Promise<string | undefined> {
  try {
    if (url.startsWith("data:image/")) return url.length <= DESKTOP_LIMITS.faviconBytes * 1.4 ? url : undefined;
    if (!isAllowedUrl(url)) return undefined;
    const response = await ses.fetch(url, { signal: AbortSignal.timeout(2000) });
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!response.ok || !type.startsWith("image/") || !response.body) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > DESKTOP_LIMITS.faviconBytes) { void reader.cancel().catch(() => undefined); return undefined; }
      chunks.push(value);
    }
    return `data:${type};base64,${Buffer.concat(chunks).toString("base64")}`;
  } catch { return undefined; }
}

const PICKER = `(() => new Promise(resolve => {
  const d = document;
  const box = d.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #4c8dff;background:rgba(76,141,255,.18);box-sizing:border-box;left:0;top:0;width:0;height:0;display:none";
  d.documentElement.appendChild(box);
  const previousCursor = d.documentElement.style.cursor;
  d.documentElement.style.cursor = "crosshair";
  let current = null, done = false;
  const esc = s => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"));
  const selectorOf = el => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== d.documentElement && parts.length < 8; node = node.parentElement) {
      if (node.id && d.querySelectorAll("#" + esc(node.id)).length === 1) { parts.unshift("#" + esc(node.id)); break; }
      let part = node.tagName.toLowerCase();
      const classes = [...node.classList].slice(0, 2).map(c => "." + esc(c)).join("");
      part += classes;
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter(c => c.tagName === node.tagName);
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  const finish = value => {
    if (done) return; done = true;
    for (const [type, fn] of listeners) d.removeEventListener(type, fn, true);
    box.remove(); d.documentElement.style.cursor = previousCursor;
    window.__ocPickCancel = undefined;
    resolve(value);
  };
  const move = event => {
    const el = event.target;
    if (!(el instanceof Element) || el === box) return;
    current = el;
    const r = el.getBoundingClientRect();
    box.style.display = "block"; box.style.left = r.left + "px"; box.style.top = r.top + "px"; box.style.width = r.width + "px"; box.style.height = r.height + "px";
  };
  const swallow = event => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); };
  const click = event => {
    swallow(event);
    const el = current || event.target;
    if (!(el instanceof Element)) return finish(undefined);
    finish({ selector: selectorOf(el), tag: el.tagName.toLowerCase(), text: (el.innerText || el.textContent || "").trim().slice(0, 500), html: el.outerHTML.slice(0, 2000) });
  };
  const key = event => { if (event.key === "Escape") { swallow(event); finish(undefined); } };
  const listeners = [["mousemove", move], ["mouseover", move], ["mousedown", swallow], ["mouseup", swallow], ["pointerdown", swallow], ["pointerup", swallow], ["auxclick", swallow], ["click", click], ["keydown", key]];
  for (const [type, fn] of listeners) d.addEventListener(type, fn, true);
  window.__ocPickCancel = () => finish(undefined);
}))()`;

function createView(host: IpcHost, owner: number, id: string, partition: string, origin: "user" | "agent" = "user", ownerRun?: string): View {
  const ses = session.fromPartition(partition);
  configureSession(ses, partition);
  const view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false, backgroundThrottling: origin === "user" } });
  view.setBackgroundColor("#ffffff");
  view.setBorderRadius(0);
  view.setVisible(false);
  const win = host.window();
  win.contentView.addChildView(view);
  const v: View = { id, owner, view, rect: { x: 0, y: 0, width: 0, height: 0 }, visible: false, dialogs: new Set(), origin, ownerRun, partition };
  const wc = view.webContents;
  watchPageDialogs(v);
  try { hooks.viewCreated?.(id, wc, ses); } catch (error) { console.warn("browser view hook failed", error); }

  const block = (url: string) => emit({ type: "blocked", viewId: id, url: cap(url, DESKTOP_LIMITS.browserUrlChars), reason: "scheme" });
  const guardNavigation = (event: { preventDefault(): void }, url: string, isMainFrame: boolean) => {
    if (isAllowedUrl(url, !isMainFrame)) {
      // Allow/deny domain lists of Settings > Browser > Agent access apply to tabs the agent controls: to every frame of an agent-opened tab, to the main frame of any other.
      const reason = isMainFrame || v.origin === "agent" ? hooks.navigationGuard?.(id, url, isMainFrame) : undefined;
      if (!reason) return;
      event.preventDefault();
      emit({ type: "blocked", viewId: id, url: cap(url, DESKTOP_LIMITS.browserUrlChars), reason: "domain", detail: reason });
      return;
    }
    event.preventDefault();
    if (isMainFrame) block(url);
  };
  wc.on("will-navigate", (event) => guardNavigation(event, event.url, event.isMainFrame));
  wc.on("will-frame-navigate", (event) => guardNavigation(event, event.url, event.isMainFrame));
  wc.on("will-redirect", (event) => guardNavigation(event, event.url, event.isMainFrame));
  // A page may ask for a new tab only right after a real click or key press in it (and only a few times).
  const popups = new PopupGate();
  wc.on("input-event", (_event, input) => { if (input.type === "mouseDown" || input.type === "mouseUp" || input.type === "touchStart" || input.type === "touchEnd") popups.noteInput(Date.now()); });
  wc.setWindowOpenHandler(details => {
    const policy = hooks.popupPolicy?.(wc.getURL()) ?? "userGesture";
    if (policy !== "block" && isAllowedUrl(details.url) && !hooks.navigationGuard?.(id, details.url, true) && (policy === "allow" || popups.allow(Date.now()))) emit({ type: "popup", viewId: id, url: details.url });
    return { action: "deny" };
  });

  const refresh = () => scheduleState(v);
  wc.on("page-title-updated", refresh);
  wc.on("did-start-loading", refresh);
  wc.on("did-stop-loading", () => { v.pendingUrl = undefined; refresh(); });
  wc.on("did-navigate", () => { v.pendingUrl = undefined; refresh(); });
  wc.on("did-navigate-in-page", refresh);
  wc.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      v.favicon = undefined; v.faviconSource = undefined;
      const picker = v.picker; if (picker) picker(undefined);
      withdrawDialogs(v);
    }
  });
  wc.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    v.pendingUrl = undefined;
    emit({ type: "load-failed", viewId: id, url: cap(url, DESKTOP_LIMITS.browserUrlChars), code, description: cap(description, 200) });
    refresh();
  });
  wc.on("page-favicon-updated", (_event, favicons) => {
    const source = favicons.find(Boolean);
    if (!source || source === v.faviconSource) return;
    v.faviconSource = source;
    void fetchFavicon(ses, source).then(data => { if (data && v.faviconSource === source && views.get(id) === v) { v.favicon = data; refresh(); } });
  });
  wc.on("render-process-gone", (_event, details) => emit({ type: "crashed", viewId: id, reason: cap(details.reason, 60) }));
  wc.on("focus", () => emit({ type: "focused", viewId: id }));
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    popups.noteInput(Date.now());
    const mod = input.control || input.meta;
    const key = input.key.toLowerCase();
    if (mod && !input.alt && key === "l") { event.preventDefault(); emit({ type: "focus-address", viewId: id }); }
    else if (key === "f5" || (mod && !input.alt && key === "r")) { event.preventDefault(); if (input.shift) wc.reloadIgnoringCache(); else wc.reload(); }
    else if (input.alt && !mod && key === "arrowleft") { event.preventDefault(); if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); }
    else if (input.alt && !mod && key === "arrowright") { event.preventDefault(); if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); }
    // Tab keys, dock toggles and zoom reach the app (the renderer replays them) instead of dying in the page.
    else if (isForwardedShortcut(input)) {
      event.preventDefault();
      emit({ type: "shortcut", viewId: id, key: input.key, code: input.code, ctrl: input.control, shift: input.shift, alt: input.alt, meta: input.meta });
    }
  });
  return v;
}

/** Page dialogs are answered in the main window. Chromium's own message box is suppressed while the DevTools protocol handles the dialog. */
function watchPageDialogs(v: View): void {
  const wc = v.view.webContents;
  // Leaving a page is never blocked by a "Leave site?" box.
  wc.on("will-prevent-unload", event => event.preventDefault());
  const attach = (): boolean => {
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      void wc.debugger.sendCommand("Page.enable").catch(() => undefined);
      return true;
    } catch (error) { console.warn("Page dialogs cannot be intercepted for this tab", error); return false; }
  };
  if (!attach()) return;
  // Opening DevTools can detach the protocol client: take it back once, or the next dialog would be a native box.
  wc.debugger.on("detach", () => { setTimeout(() => { if (views.get(v.id) === v && alive(v)) attach(); }, 300).unref(); });
  wc.debugger.on("message", (_event, method, params: PageDialogEvent) => {
    if (method !== "Page.javascriptDialogOpening") return;
    // While the agent drives this tab the dialog becomes part of its next tool result (handle_dialog) instead of a modal for the user.
    if (hooks.agentDialog?.(v.id, params)) return;
    void (async () => {
      const question = questionForPageDialog(params);
      const abort = new AbortController();
      v.dialogs.add(abort);
      let answer: HostAnswer;
      try { answer = question && pagePrompts?.canPrompt() ? await pagePrompts.prompt(question, { signal: abort.signal }) : undefined; }
      catch { answer = undefined; }
      v.dialogs.delete(abort);
      if (!alive(v)) return;
      await wc.debugger.sendCommand("Page.handleJavaScriptDialog", { ...replyForPageDialog(params, answer) }).catch(() => undefined);
    })();
  });
}
function withdrawDialogs(v: View): void { for (const abort of [...v.dialogs]) abort.abort(); v.dialogs.clear(); }

function destroyView(v: View): void {
  views.delete(v.id);
  try { hooks.viewDestroyed?.(v.id); } catch { /* best effort */ }
  withdrawDialogs(v);
  if (v.stateTimer) clearTimeout(v.stateTimer);
  v.stateTimer = undefined;
  const picker = v.picker; if (picker) picker(undefined);
  try { activeHost?.window().contentView.removeChildView(v.view); } catch { /* window already gone */ }
  try { if (!v.view.webContents.isDestroyed()) v.view.webContents.close(); } catch { /* already closed */ }
}

export function disposeBrowsers(): void { for (const v of [...views.values()]) destroyView(v); }

// ---------------------------------------------------------------- API for browser/host.ts (the agent browser)

export function emitBrowserEvent(event: BrowserEvent): void { emit(event); }
export function getBrowserView(id: string): View | undefined { const v = views.get(id); return v && alive(v) ? v : undefined; }
export function allBrowserViews(): View[] { return [...views.values()].filter(alive); }
export function viewIdOfContents(wc: WebContents | null | undefined): string | undefined {
  if (!wc) return undefined;
  for (const v of views.values()) if (alive(v) && v.view.webContents.id === wc.id) return v.id;
  return undefined;
}
export function summaryOf(v: View): ViewSummary {
  const s = stateOf(v);
  return { viewId: v.id, origin: v.origin, url: s.url, title: s.title, loading: s.loading, canGoBack: s.canGoBack, canGoForward: s.canGoForward, ...(s.favicon ? { favicon: s.favicon } : {}), profile: v.partition };
}
export function partitionNames(): string[] { return [...knownPartitions].filter(Boolean); }
export function partitionForProfile(profile: "default" | "ephemeral" | "persistent" | string, runKey: string): string {
  if (profile === "persistent") return PARTITION_PERSIST;
  if (profile === "ephemeral") return `opencursor-browser-eph-${runKey.replace(/[^\w-]/g, "").slice(0, 40) || "run"}`;
  if (profile === "default") return (hooks.defaultPersist?.() ?? false) ? PARTITION_PERSIST : PARTITION_MEMORY;
  return `persist:opencursor-browser-${profile}`;
}
/** Creates a tab for the agent (hidden, with baseline bounds so it lays out and renders without the pane). */
export function openAgentView(id: string, partition: string, ownerRun: string): View {
  if (!activeHost) throw new Error("The browser is not ready yet");
  if (views.size >= DESKTOP_LIMITS.browserViewsMax) throw new Error(`At most ${DESKTOP_LIMITS.browserViewsMax} browser tabs can be open. Close one first.`);
  const owner = activeHost.window().webContents.id;
  const v = createView(activeHost, owner, id, partition, "agent", ownerRun);
  views.set(id, v);
  v.view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
  v.view.setVisible(false);
  v.view.webContents.setBackgroundThrottling(false);
  v.ready = v.view.webContents.loadURL("about:blank").catch(() => undefined);
  emit({ type: "agent-tab", action: "open", viewId: id, url: "" });
  return v;
}
export function closeBrowserView(id: string, notify = true): boolean {
  const v = views.get(id);
  if (!v) return false;
  const agent = v.origin === "agent";
  destroyView(v);
  if (notify && agent) emit({ type: "agent-tab", action: "close", viewId: id, url: "" });
  return true;
}
/** A hidden tab does not paint, so input events wait for a frame that never comes. Keep it "visible" but clipped to a 2x2 corner of the window. */
export function parkAgentView(id: string): void {
  const v = views.get(id);
  if (!v || !alive(v) || v.visible || v.parked) return;
  v.parked = true;
  // Full size, but placed so only a 2x2 corner is inside the window: it stays composited (fast input, screenshots) without being seen.
  const size = activeHost && !activeHost.window().isDestroyed() ? activeHost.window().getContentSize() : [1280, 800];
  v.view.setBounds({ x: Math.max(0, size[0] - 2), y: Math.max(0, size[1] - 2), width: 1280, height: 800 });
  v.view.setVisible(true);
}
export function unparkAgentView(id: string): void {
  const v = views.get(id);
  if (!v || !alive(v) || !v.parked) return;
  v.parked = false;
  if (!v.visible) v.view.setVisible(false);
}
export function loadInView(v: View, href: string): void { load(v, href); }
export function browserWindow() { return activeHost?.window(); }
export function setPagePrompts(prompts: PagePrompts | undefined): void { pagePrompts = prompts; }
/** Test-only switches (set by the smoke runner, never by the app): save annotated images into a folder instead of asking natively. */
export const browserTestHooks: { saveImageDir?: string } = {};
export function getPagePrompts(): PagePrompts | undefined { return pagePrompts; }
export async function captureView(wc: WebContents) { return capture(wc); }

function find(id: unknown, owner: number): View {
  const v = typeof id === "string" ? views.get(id) : undefined;
  if (!v || v.owner !== owner || !alive(v)) fail("NO_SUCH_ID", "No such browser view");
  return v;
}
function load(v: View, href: string): void {
  v.pendingUrl = href;
  v.view.webContents.loadURL(href).catch(() => undefined); // failures arrive as did-fail-load
}

async function capture(wc: WebContents): Promise<Electron.NativeImage | undefined> {
  const image = await Promise.race([wc.capturePage(undefined, { stayHidden: true }), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 3000))]);
  return image && !image.isEmpty() ? image : undefined;
}

function probe(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const finish = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(300, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** DevTools dock inside the browser pane's own view: "detach" and "undocked" would open a separate OS window. */
export const DEVTOOLS_MODE = "bottom" as const;
export function registerBrowserApi(host: IpcHost, prompts?: PagePrompts): void {
  activeHost = host;
  pagePrompts = prompts;

  handle(host, "desktop:browser:create", async (event, raw) => {
    const o = opts(raw);
    const id = viewIdArg(o.viewId);
    const owner = event.sender.id;
    const existing = views.get(id);
    if (existing) return stateOf(find(id, owner));
    if (views.size >= DESKTOP_LIMITS.browserViewsMax) fail("LIMIT", `At most ${DESKTOP_LIMITS.browserViewsMax} browser tabs can be open`);
    const persist = o.persist === undefined ? (hooks.defaultPersist?.() ?? false) : bool(o.persist, "persist");
    const url = o.url === undefined ? undefined : parseUserUrl(o.url);
    if (o.url !== undefined && !url) fail("BLOCKED_URL", "Only http and https addresses can be opened");
    const v = createView(host, owner, id, persist ? PARTITION_PERSIST : PARTITION_MEMORY);
    views.set(id, v);
    if (url) load(v, url);
    return stateOf(v);
  });
  handle(host, "desktop:browser:navigate", (event, id, url) => {
    const v = find(id, event.sender.id);
    const href = parseUserUrl(url);
    if (!href) fail("BLOCKED_URL", "Only http and https addresses can be opened");
    load(v, href);
    return stateOf(v);
  });
  listen(host, "desktop:browser:back", (event, id) => { const v = find(id, event.sender.id); if (v.view.webContents.navigationHistory.canGoBack()) v.view.webContents.navigationHistory.goBack(); });
  listen(host, "desktop:browser:forward", (event, id) => { const v = find(id, event.sender.id); if (v.view.webContents.navigationHistory.canGoForward()) v.view.webContents.navigationHistory.goForward(); });
  listen(host, "desktop:browser:reload", (event, id, ignoreCache) => {
    const v = find(id, event.sender.id);
    if (ignoreCache === true) v.view.webContents.reloadIgnoringCache(); else v.view.webContents.reload();
  });
  listen(host, "desktop:browser:stop", (event, id) => { find(id, event.sender.id).view.webContents.stop(); });
  listen(host, "desktop:browser:bounds", (event, id, rect) => {
    const v = find(id, event.sender.id);
    const next = clampRect(rect);
    if (!next) fail("BAD_ARGUMENT", "Invalid bounds");
    v.rect = next; applyBounds(v);
  });
  listen(host, "desktop:browser:visible", (event, id, visible) => {
    const v = find(id, event.sender.id);
    v.visible = bool(visible, "visible"); applyBounds(v);
  });
  listen(host, "desktop:browser:focus", (event, id) => { find(id, event.sender.id).view.webContents.focus(); });

  handle(host, "desktop:browser:snapshot", async (event, id) => {
    const v = find(id, event.sender.id);
    if (!v.view.webContents.getURL()) return undefined;
    let image = await capture(v.view.webContents);
    if (!image) return undefined;
    if (image.getSize().width > MAX_SNAPSHOT_WIDTH) image = image.resize({ width: MAX_SNAPSHOT_WIDTH });
    return `data:image/jpeg;base64,${image.toJPEG(70).toString("base64")}`;
  });
  handle(host, "desktop:browser:screenshot", async (event, id) => {
    const v = find(id, event.sender.id);
    const image = await capture(v.view.webContents);
    if (!image) fail("NOT_FOUND", "There is nothing to capture");
    const title = (v.view.webContents.getTitle() || "screenshot").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "screenshot";
    const win = host.window();
    // The Save dialog opens on this computer's screen: while a browser has the app it counts as cancelled, like every other OS dialog.
    if (!nativeDialogAllowed("Saving a screenshot")) return undefined;
    const chosen = await dialog.showSaveDialog(win, { title: "Save screenshot", defaultPath: path.join(app.getPath("pictures"), `${title}.png`), filters: [{ name: "PNG image", extensions: ["png"] }] });
    if (chosen.canceled || !chosen.filePath) return undefined;
    await fs.writeFile(chosen.filePath, image.toPNG());
    return chosen.filePath;
  });
  handle(host, "desktop:browser:pick", async (event, id, enabled) => {
    const v = find(id, event.sender.id);
    const on = bool(enabled, "enabled");
    const wc = v.view.webContents;
    const dbg = wc.debugger;
    const previous = v.picker; if (previous) previous(undefined);
    const evalIn = (contextId: number, expression: string) => dbg.sendCommand("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true });
    const CANCEL = "window.__ocPickCancel && window.__ocPickCancel()";
    if (!on) {
      for (const contextId of v.pickContexts ?? []) await evalIn(contextId, CANCEL).catch(() => undefined);
      v.pickContexts = undefined;
      return undefined;
    }
    if (!dbg.isAttached()) dbg.attach("1.3");
    await dbg.sendCommand("Page.enable").catch(() => undefined);
    // The picker runs in an isolated world of every frame it can reach (cross-process iframes are skipped).
    const tree = (await dbg.sendCommand("Page.getFrameTree")) as { frameTree: FrameNode };
    interface FrameNode { frame: { id: string; url: string }; childFrames?: FrameNode[] }
    const frames: { id: string; chain: string[] }[] = [];
    const walk = (node: FrameNode, chain: string[]) => { frames.push({ id: node.frame.id, chain }); for (const c of node.childFrames ?? []) walk(c, [...chain, c.frame.url.slice(0, 300)]); };
    walk(tree.frameTree, []);
    const contexts: { contextId: number; chain: string[] }[] = [];
    for (const fr of frames.slice(0, 20)) {
      const w = (await dbg.sendCommand("Page.createIsolatedWorld", { frameId: fr.id, worldName: "opencursor-pick" }).catch(() => undefined)) as { executionContextId?: number } | undefined;
      if (w?.executionContextId) contexts.push({ contextId: w.executionContextId, chain: fr.chain });
    }
    v.pickContexts = contexts.map(c => c.contextId);
    return new Promise<BrowserPick | undefined>(resolve => {
      let settled = false;
      const settle = (pick: BrowserPick | undefined) => { if (settled) return; settled = true; if (v.picker === settle) v.picker = undefined; v.pickContexts = undefined; resolve(pick); };
      v.picker = settle;
      let pending = contexts.length;
      const cancelOthers = (except: number) => { for (const c of contexts) if (c.contextId !== except) void evalIn(c.contextId, CANCEL).catch(() => undefined); };
      for (const c of contexts) {
        evalIn(c.contextId, PICKER_SCRIPT).then(async (res: unknown) => {
          if (settled) return;
          const value = (res as { result?: { value?: unknown } })?.result?.value;
          if (!value || typeof value !== "object") {
            // Escape (or a navigation) in any frame ends picking in all of them.
            if (--pending <= 0 || c.chain.length === 0) { cancelOthers(c.contextId); settle(undefined); }
            return;
          }
          cancelOthers(c.contextId);
          const payload = toPayload(value, { id: newElementId(), tabId: v.id, url: wc.getURL(), title: wc.getTitle(), frames: c.chain });
          if (!payload) return settle(undefined);
          try { await elementHooks.saveElement?.(payload); } catch (error) { console.warn("could not store the picked element", error); return settle(undefined); }
          settle({ id: payload.id, label: payload.label, tag: payload.tag, url: cap(payload.url, DESKTOP_LIMITS.browserUrlChars), title: cap(payload.title, 300), tabId: v.id });
        }, () => { if (--pending <= 0) settle(undefined); });
      }
      if (!contexts.length) settle(undefined);
    });
  });
  handle(host, "desktop:browser:servers", async (): Promise<BrowserServer[]> => {
    const open = await Promise.all(SERVER_PORTS.map(async port => (await probe(port)) ? port : 0));
    return open.filter(Boolean).map(port => ({ url: `http://localhost:${port}/`, port }));
  });
  handle(host, "desktop:browser:devtools", (event, id) => {
    if (hooks.devtoolsAllowed && !hooks.devtoolsAllowed()) fail("BAD_ARGUMENT", "Developer tools are turned off in Settings > Browser > Privacy");
    find(id, event.sender.id).view.webContents.openDevTools({ mode: DEVTOOLS_MODE });
  });
  handle(host, "desktop:browser:list", (event) => {
    host.validSender(event);
    return [...views.values()].filter(alive).map(v => { const s = summaryOf(v); return { viewId: s.viewId, url: s.url, title: s.title, loading: s.loading, canGoBack: s.canGoBack, canGoForward: s.canGoForward, origin: s.origin, ...(s.favicon ? { favicon: s.favicon } : {}) }; });
  });
  handle(host, "desktop:browser:captureFrame", async (event, id) => {
    const v = find(id, event.sender.id);
    const image = await capture(v.view.webContents);
    if (!image) return undefined;
    const size = image.getSize();
    const cssWidth = v.view.webContents.getZoomFactor() ? v.rect.width || size.width : size.width;
    return { dataUrl: `data:image/png;base64,${image.toPNG().toString("base64")}`, width: size.width, height: size.height, scale: cssWidth > 0 ? size.width / cssWidth : 1 };
  });
  handle(host, "desktop:browser:getElement", async (_event, id) => (await elementHooks.readElement?.(typeof id === "string" ? id : "")) ?? undefined);
  handle(host, "desktop:browser:setUserAgent", (event, id, ua) => {
    const v = find(id, event.sender.id);
    if (ua !== null && (typeof ua !== "string" || ua.length > 1000 || /[\r\n\0]/.test(ua))) fail("BAD_ARGUMENT", "Invalid user agent");
    elementHooks.setTabUserAgent?.(v.id, ua as string | null);
  });
  handle(host, "desktop:browser:prefs", () => elementHooks.prefs?.() ?? { searchTemplate: "https://duckduckgo.com/?q=%s", startPage: "", newTabPage: "blank", openLinks: "newTab" });
  handle(host, "desktop:browser:takeOver", (event, id) => { const v = find(id, event.sender.id); v.takeOver?.(); elementHooks.takeOver?.(v.id); });
  handle(host, "desktop:browser:saveImage", async (event, dataUrl, name) => {
    if (event.sender.id !== host.window().webContents.id) fail("BAD_ARGUMENT", "Not available from this frame");
    // Smoke tests replace the native Save dialog with a fixed target inside their isolated data root.
    const m = typeof dataUrl === "string" ? /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
    if (!m || m[2].length > 40_000_000) fail("BAD_ARGUMENT", "Invalid image");
    const base = (typeof name === "string" ? name : "annotated").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "annotated";
    const ext = m![1] === "jpeg" ? "jpg" : "png";
    if (browserTestHooks.saveImageDir) {
      await fs.mkdir(browserTestHooks.saveImageDir, { recursive: true });
      const stem = base.replace(/\.(png|jpe?g)$/i, "");
      let target = path.join(browserTestHooks.saveImageDir, `${stem}.${ext}`);
      for (let n = 2; await fs.stat(target).then(() => true, () => false); n++) target = path.join(browserTestHooks.saveImageDir, `${stem}-${n}.${ext}`);
      await fs.writeFile(target, Buffer.from(m![2], "base64"));
      return target;
    }
    if (!nativeDialogAllowed("Saving an image")) return undefined;
    const chosen = await dialog.showSaveDialog(host.window(), { title: "Save image", defaultPath: path.join(app.getPath("pictures"), `${base.replace(/\.(png|jpe?g)$/i, "")}.${ext}`), filters: [{ name: "Image", extensions: [ext] }] });
    if (chosen.canceled || !chosen.filePath) return undefined;
    await fs.writeFile(chosen.filePath, Buffer.from(m![2], "base64"));
    return chosen.filePath;
  });
  handle(host, "desktop:browser:destroy", (event, id) => {
    const v = typeof id === "string" ? views.get(id) : undefined;
    if (v && v.owner === event.sender.id) destroyView(v);
  });
  handle(host, "desktop:browser:clearData", async () => {
    for (const name of partitionNames()) {
      const ses = session.fromPartition(name);
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
    }
  });
}
