/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Browser pane. The page itself is a native WebContentsView owned by the main
// process; this component only reports where it goes (setBounds) and drives it.
// Because the view paints above all DOM, it is hidden (and replaced by a
// snapshot) whenever a menu, dialog or drag covers the page, and destroyed with
// the pane.
import * as React from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../../shared/icons";
import { errorText, getDesktopApi, type BrowserEvent, type BrowserGeneralPrefs, type BrowserRect, type BrowserServer } from "../../../shared/desktopApi";
import { DkMenu, type DkMenuItem } from "../Menu";
import { PaneHeader } from "../dock/PaneHeader";
import { ConfirmDialog } from "../shell/ConfirmDialog";
import { useOverlayOpen } from "../overlay";
import { insertComposerAttachments, insertComposerMention } from "../sessionContext";
import { FOCUS_TAB_EVENT } from "../elementEvents";
import { usePersistedState } from "../storage";
import type { PaneProps } from "../types";
import { TabStrip, type StripTab } from "./BrowserTabs";
import { claimRequest } from "./requests";
import { AnnotateBar, AnnotateCanvas, shortcutTool } from "./AnnotateBar";
import { annotatedName, annReducer, DEFAULT_STYLE, exportGeometry, initialAnn, type Style, type Tool } from "./annotateModel";
import { composeExport } from "./annotateRender";
import {
  activeTabOf, browserTabsReducer, DEFAULT_BROWSER_PREFS, hostOf, initialTabs, isBrowserPrefs, MAX_BROWSER_TABS, newViewId, pickMention,
  pushRecent, resolveAddressInput, sameRect, SEARCH_URL, TAB_UA_PRESETS, tabLabel, viewportRect, VIEWPORT_LABEL, VIEWPORT_WIDTH, type ViewportPreset,
} from "./browserModel";

type MenuName = "servers" | "more" | null;
interface Cover { hidden: boolean; shot?: string }

const NOTICE: Record<string, string> = {
  scheme: "Blocked a link that is not http or https.",
  download: "Downloads are blocked in this browser.",
  permission: "Blocked a permission request from the page.",
  domain: "Blocked by your Browser settings (Agent access).",
  certificate: "Blocked a page with an invalid certificate (Settings > Browser > Privacy).",
};
const isBool = (value: unknown): value is boolean => typeof value === "boolean";

export function BrowserPane({ expanded, visible, onExpand, onClose, request }: PaneProps) {
  const desktop = getDesktopApi();
  const api = desktop?.browser;
  const [tabsState, dispatch] = React.useReducer(browserTabsReducer, undefined, () => initialTabs(newViewId()));
  const [prefs, setPrefs] = usePersistedState("browser", DEFAULT_BROWSER_PREFS, isBrowserPrefs);
  const tab = activeTabOf(tabsState);
  const overlay = useOverlayOpen();

  const viewportRef = React.useRef<HTMLDivElement>(null);
  const addressRef = React.useRef<HTMLInputElement>(null);
  const serversButton = React.useRef<HTMLButtonElement>(null);
  const moreButton = React.useRef<HTMLButtonElement>(null);
  const sectionRef = React.useRef<HTMLElement>(null);
  const [draft, setDraft] = React.useState<string | null>(null);
  const [invalid, setInvalid] = React.useState(false);
  const [sized, setSized] = React.useState(false);
  const [cover, setCover] = React.useState<Cover>({ hidden: false });
  const [created, setCreated] = React.useState<ReadonlySet<string>>(() => new Set());
  const [picking, setPicking] = React.useState(false);
  const [servers, setServers] = React.useState<BrowserServer[] | null>(null);
  const [menu, setMenu] = React.useState<MenuName>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);
  // Annotate mode: footer toolbar + a frozen, lossless capture of the page to draw on (the native view paints above all DOM).
  const [annotate, setAnnotate] = usePersistedState("browserAnnotate", false, isBool);
  const [annTool, setAnnTool] = React.useState<Tool>("pointer");
  const [annStyle, setAnnStyle] = React.useState<Style>(DEFAULT_STYLE);
  const [ann, annDispatch] = React.useReducer(annReducer, undefined, initialAnn);
  const [frame, setFrame] = React.useState<{ img: HTMLImageElement; size: { width: number; height: number }; tabId: string } | null>(null);
  const [annBusy, setAnnBusy] = React.useState(false);
  const [annNotice, setAnnNotice] = React.useState<string>();
  const [stamp, setStamp] = React.useState("✔");
  const [blurMode, setBlurMode] = React.useState<"pixelate" | "solid">("pixelate");
  const [confirmDone, setConfirmDone] = React.useState(false);
  // The agent drives these tabs; the pane did not create them and must not destroy them.
  const [agentBusy, setAgentBusy] = React.useState<Record<string, string>>({});
  const adoptedRef = React.useRef(new Set<string>());
  // Address-bar behaviour from Settings > Browser > General, refreshed whenever it can matter.
  const general = React.useRef<BrowserGeneralPrefs>({ searchTemplate: `${SEARCH_URL}%s`, startPage: "", newTabPage: "blank", openLinks: "newTab" });
  const refreshPrefs = React.useCallback(() => { void api?.prefs().then(p => { general.current = p; }, () => undefined); }, [api]);
  React.useEffect(() => { refreshPrefs(); }, [refreshPrefs]);
  const [uaChoice, setUaChoice] = React.useState<Record<string, string>>({});

  const mounted = React.useRef(false);
  const createdRef = React.useRef(new Set<string>());
  const pending = React.useRef(new Map<string, string>());
  const inflight = React.useRef(new Map<string, string | undefined>());
  const lastRect = React.useRef<BrowserRect | null>(null);
  const pickToken = React.useRef(0);
  const latest = React.useRef({ tabsState, prefs, tab });
  latest.current = { tabsState, prefs, tab };

  const markCreated = (id: string, on: boolean) => {
    if (on) createdRef.current.add(id); else createdRef.current.delete(id);
    setCreated(new Set(createdRef.current));
  };

  // ---------------------------------------------------------------- bounds

  const sync = React.useCallback((force = false) => {
    const element = viewportRef.current;
    if (!element || !api) return;
    const box = element.getBoundingClientRect();
    const rect = viewportRect({ x: box.left, y: box.top, width: box.width, height: box.height }, latest.current.prefs.viewport);
    const ok = rect.width >= 2 && rect.height >= 2;
    setSized(ok);
    if (!ok) return;
    if (force || !sameRect(rect, lastRect.current)) {
      lastRect.current = rect;
      const id = latest.current.tab.id;
      if (createdRef.current.has(id)) api.setBounds(id, rect);
    }
    if (pending.current.size) for (const [id, url] of [...pending.current]) void startView(id, url);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  const syncRef = React.useRef(sync);
  syncRef.current = sync;

  React.useEffect(() => {
    if (!api || !visible) return;
    const element = viewportRef.current;
    if (!element) return;
    let frame = 0, until = 0;
    const loop = () => { frame = 0; syncRef.current(); if (performance.now() < until) frame = requestAnimationFrame(loop); };
    // Layout can move without the viewport resizing (dock moves, sidebar animation, scrolling ancestors): re-measure for a short burst.
    const kick = () => { until = performance.now() + 500; if (!frame) frame = requestAnimationFrame(loop); };
    const observer = new ResizeObserver(kick);
    observer.observe(element);
    addEventListener("resize", kick);
    for (const name of ["transitionrun", "transitionend", "animationstart", "scroll"]) document.addEventListener(name, kick, true);
    const timer = setInterval(() => syncRef.current(), 1000);
    kick();
    return () => {
      observer.disconnect();
      removeEventListener("resize", kick);
      for (const name of ["transitionrun", "transitionend", "animationstart", "scroll"]) document.removeEventListener(name, kick, true);
      clearInterval(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [api, visible]);

  // ---------------------------------------------------------------- views

  const notify = React.useCallback((id: string, text: string | undefined) => dispatch({ type: "notice", id, text }), []);

  async function startView(id: string, url: string) {
    if (!api) return;
    if (inflight.current.has(id)) { inflight.current.set(id, url); return; }
    if (createdRef.current.has(id)) { pending.current.delete(id); void api.navigate(id, url).then(state => dispatch({ type: "state", state }), error => notify(id, errorText(error))); return; }
    const element = viewportRef.current?.getBoundingClientRect();
    if (!element || element.width < 2 || element.height < 2) { pending.current.set(id, url); return; }
    pending.current.delete(id);
    inflight.current.set(id, undefined);
    try {
      const state = await api.create({ viewId: id, url, persist: latest.current.prefs.persist });
      const next = inflight.current.get(id);
      inflight.current.delete(id);
      if (!mounted.current || !latest.current.tabsState.tabs.some(item => item.id === id)) { void api.destroy(id).catch(() => {}); return; }
      markCreated(id, true);
      dispatch({ type: "state", state });
      syncRef.current(true);
      if (next && next !== url) void api.navigate(id, next).then(s => dispatch({ type: "state", state: s }), error => notify(id, errorText(error)));
    } catch (error) {
      inflight.current.delete(id);
      if (mounted.current) { dispatch({ type: "state", state: { viewId: id, url: "", title: "", loading: false, canGoBack: false, canGoForward: false } }); notify(id, errorText(error)); }
    }
  }

  const load = (id: string, url: string) => {
    dispatch({ type: "clearError", id });
    notify(id, undefined);
    setPrefs(p => ({ ...p, recent: pushRecent(p.recent, url) }));
    const known = latest.current.tabsState.tabs.find(item => item.id === id);
    // Show the address at once; the view reports the real state when it starts loading.
    dispatch({ type: "state", state: { viewId: id, url, title: "", loading: true, canGoBack: known?.canGoBack ?? false, canGoForward: false } });
    void startView(id, url);
  };

  const openTab = (url?: string) => {
    if (latest.current.tabsState.tabs.length >= MAX_BROWSER_TABS) { notify(latest.current.tab.id, `At most ${MAX_BROWSER_TABS} tabs can be open.`); return; }
    const id = newViewId();
    dispatch({ type: "add", id });
    // A new tab opens the configured start page when the user chose that in Settings > Browser > General.
    const start = !url && general.current.newTabPage === "startPage" ? resolveAddressInput(general.current.startPage)?.url : undefined;
    if (url ?? start) load(id, (url ?? start)!);
    else setTimeout(() => addressRef.current?.focus(), 0);
  };

  const closeTab = (id: string) => {
    pending.current.delete(id);
    inflight.current.delete(id);
    if (createdRef.current.has(id)) { markCreated(id, false); void api?.destroy(id).catch(() => {}); }
    dispatch({ type: "close", id, fallbackId: newViewId() });
    // Closing the last tab closes the pane too (it reopens on a blank tab).
    if (latest.current.tabsState.tabs.length <= 1) onClose();
  };

  // Native events.
  React.useEffect(() => {
    if (!api) return;
    return api.onEvent((event: BrowserEvent) => {
      switch (event.type) {
        case "state": dispatch({ type: "state", state: event }); break;
        case "popup": {
          const url = resolveAddressInput(event.url);
          if (url?.kind !== "url") break;
          if (general.current.openLinks === "sameTab" && latest.current.tab.url) load(latest.current.tab.id, url.url); else openTab(url.url);
          break;
        }
        case "blocked": notify(event.viewId || latest.current.tab.id, `${NOTICE[event.reason] ?? "Blocked."}${event.detail ? " " + event.detail : ""}`); break;
        case "agent-tab":
          if (event.action === "open") adoptAgentTab(event.viewId);
          else if (event.action === "close") {
            adoptedRef.current.delete(event.viewId);
            markCreated(event.viewId, false);
            dispatch({ type: "close", id: event.viewId, fallbackId: newViewId() });
          } else dispatch({ type: "select", id: event.viewId });
          break;
        case "agent-activity":
          setAgentBusy(previous => { const next = { ...previous }; if (event.active) next[event.viewId] = event.label ?? "working"; else delete next[event.viewId]; return next; });
          break;
        case "reveal": case "download": break;
        case "load-failed": dispatch({ type: "failed", id: event.viewId, url: event.url, code: event.code, description: event.description }); break;
        case "focus-address":
          if (event.viewId === latest.current.tab.id) { addressRef.current?.focus(); addressRef.current?.select(); }
          break;
        case "shortcut":
          // The page had the keyboard: replay the key where the pane and the window shortcut handlers listen.
          if (event.viewId === latest.current.tab.id) {
            (sectionRef.current ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: event.key, code: event.code, ctrlKey: event.ctrl, shiftKey: event.shift, altKey: event.alt, metaKey: event.meta, bubbles: true, cancelable: true }));
          }
          break;
        case "crashed": dispatch({ type: "crashed", id: event.viewId }); break;
        case "focused": break;
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  // Lifetime: every view dies with the pane (also when the window unloads).
  React.useEffect(() => {
    mounted.current = true;
    // Tabs the user opened die with the pane; tabs the agent opened stay (hidden) until the agent closes them.
    const destroyAll = () => {
      for (const id of createdRef.current) { if (adoptedRef.current.has(id)) void api?.setVisible(id, false); else void api?.destroy(id).catch(() => {}); }
      createdRef.current.clear();
    };
    addEventListener("beforeunload", destroyAll);
    return () => {
      mounted.current = false;
      removeEventListener("beforeunload", destroyAll);
      pickToken.current++;
      destroyAll();
    };
  }, [api]);

  function adoptAgentTab(id: string) {
    if (!api) return;
    adoptedRef.current.add(id);
    const blank = latest.current.tabsState.tabs.length === 1 && !latest.current.tab.url && !createdRef.current.has(latest.current.tab.id) ? latest.current.tab.id : undefined;
    dispatch({ type: "add", id, select: true });
    markCreated(id, true);
    if (blank) dispatch({ type: "close", id: blank, fallbackId: id });
    void api.list().then(list => { const info = list.find(item => item.viewId === id); if (info) dispatch({ type: "state", state: info }); }, () => {});
    syncRef.current(true);
  }
  // Tabs the agent opened while the pane was closed.
  React.useEffect(() => {
    if (!api) return;
    void api.list().then(list => { for (const info of list) if (info.origin === "agent" && !createdRef.current.has(info.viewId)) { adoptAgentTab(info.viewId); } }, () => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  React.useEffect(() => {
    const focus = (event: Event) => { const id = (event as CustomEvent<{ tabId?: string }>).detail?.tabId; if (id && latest.current.tabsState.tabs.some(t => t.id === id)) dispatch({ type: "select", id }); };
    window.addEventListener(FOCUS_TAB_EVENT, focus);
    return () => window.removeEventListener(FOCUS_TAB_EVENT, focus);
  }, []);

  // "Open this URL" requested by another part of the app.
  React.useEffect(() => {
    if (!claimRequest("url", request) || request.arg.kind !== "url") return;
    const resolved = resolveAddressInput(request.arg.url);
    if (resolved?.kind !== "url") return;
    const current = latest.current.tab;
    if (!current.url) load(current.id, resolved.url); else openTab(resolved.url);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // ---------------------------------------------------------------- native view visibility

  const hasUrl = !!tab.url;
  const failed = !!tab.error || !!tab.crashed;
  const ready = created.has(tab.id);
  const frozen = annotate && annTool !== "pointer" && !!frame && frame.tabId === tab.id;
  const wantShown = visible && sized && hasUrl && !failed && ready;

  // A menu, dialog or drag covers the page: take a snapshot while the view is still visible, then hide it behind the snapshot.
  React.useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const frames: number[] = [];
    if (overlay && wantShown) {
      const timeout = new Promise<undefined>(resolve => setTimeout(resolve, 350));
      void Promise.race([api.snapshot(tab.id).catch(() => undefined), timeout]).then(shot => { if (!cancelled) setCover({ hidden: true, shot }); });
    } else {
      setCover(c => c.hidden ? { hidden: false, shot: c.shot } : c);
      // Keep the snapshot two frames so the native view is back before it goes away.
      frames.push(requestAnimationFrame(() => frames.push(requestAnimationFrame(() => setCover(c => c.shot ? { hidden: false } : c)))));
    }
    return () => { cancelled = true; for (const frame of frames) cancelAnimationFrame(frame); };
  }, [api, overlay, wantShown, tab.id]);

  const shown = wantShown && !cover.hidden && !frozen;
  React.useEffect(() => {
    if (!api) return;
    if (shown) syncRef.current(true);
    for (const id of created) void api.setVisible(id, id === tab.id && shown);
  }, [api, shown, tab.id, created]);

  // ---------------------------------------------------------------- actions

  const submitAddress = () => {
    const resolved = resolveAddressInput(draft ?? "", general.current.searchTemplate);
    if (!resolved) { setInvalid(true); return; }
    setDraft(null);
    setInvalid(false);
    addressRef.current?.blur();
    load(tab.id, resolved.url);
  };

  const retry = () => {
    dispatch({ type: "clearError", id: tab.id });
    if (createdRef.current.has(tab.id) && tab.url) api?.reload(tab.id, true);
    else if (tab.url) load(tab.id, tab.url);
  };

  const reloadOrStop = (event?: React.MouseEvent) => {
    if (tab.loading) { api?.stop(tab.id); return; }
    if (failed) { retry(); return; }
    if (hasUrl) api?.reload(tab.id, !!event?.shiftKey);
  };

  const togglePicker = async () => {
    if (!api) return;
    if (picking) { pickToken.current++; setPicking(false); void api.pickElement(tab.id, false).catch(() => {}); return; }
    if (!ready) return;
    const token = ++pickToken.current;
    setPicking(true);
    try {
      const pick = await api.pickElement(tab.id, true);
      if (pick && token === pickToken.current) insertComposerMention(pickMention(pick));
    } catch (error) { notify(tab.id, errorText(error)); }
    finally { if (token === pickToken.current) setPicking(false); }
  };
  React.useEffect(() => {
    // Leaving the page (other tab, hidden pane) ends picking.
    if (!picking || !visible) return;
    return () => { pickToken.current++; setPicking(false); void api?.pickElement(tab.id, false).catch(() => {}); };
  }, [picking, visible, tab.id, api]);

  // ---------------------------------------------------------------- annotate

  const selectTool = (tool: Tool) => {
    setAnnNotice(undefined);
    if (tool === "pointer") { setAnnTool("pointer"); if (!picking) void togglePicker(); return; }
    if (picking) void togglePicker();
    setAnnTool(tool);
    if (frame && frame.tabId === tab.id) return;
    if (!api || !ready) return;
    void api.captureFrame(tab.id).then(shot => {
      if (!shot) { setAnnTool("pointer"); setAnnNotice("There is nothing to capture yet."); return; }
      const img = new Image();
      img.onload = () => { annDispatch({ type: "clear" }); setFrame({ img, size: { width: img.naturalWidth, height: img.naturalHeight }, tabId: tab.id }); };
      img.onerror = () => { setAnnTool("pointer"); setAnnNotice("Could not read the captured page."); };
      img.src = shot.dataUrl;
    }, error => { setAnnTool("pointer"); setAnnNotice(errorText(error)); });
  };
  const endAnnotate = () => { setAnnTool("pointer"); setFrame(null); annDispatch({ type: "clear" }); setConfirmDone(false); setAnnNotice(undefined); };
  const done = () => { if (ann.objects.length || ann.crop) setConfirmDone(true); else endAnnotate(); };
  const exportImage = (): { canvas: HTMLCanvasElement } | undefined => {
    if (!frame) return undefined;
    const canvas = document.createElement("canvas");
    composeExport(canvas, frame.img, frame.size, ann.objects, exportGeometry(frame.size, ann.crop));
    return { canvas };
  };
  const exportDataUrl = (): { dataUrl: string; mime: string; ext: string } | undefined => {
    const out = exportImage();
    if (!out) return undefined;
    let dataUrl = out.canvas.toDataURL("image/png");
    // A PNG over ~3.5 MB is re-encoded as JPEG.
    if (dataUrl.length > 3.5 * 1024 * 1024 * 1.37) return { dataUrl: out.canvas.toDataURL("image/jpeg", 0.85), mime: "image/jpeg", ext: "jpg" };
    return { dataUrl, mime: "image/png", ext: "png" };
  };
  const annAddToChat = () => {
    const out = exportDataUrl();
    if (!out) return;
    insertComposerAttachments([{ id: `ann-${Date.now().toString(36)}`, name: annotatedName(tab.url, new Date(), out.ext), mime: out.mime, data: out.dataUrl, kind: "image" }]);
    setAnnNotice("Added to the chat.");
  };
  const annSave = async () => {
    const out = exportDataUrl();
    if (!out || !api) return;
    setAnnBusy(true);
    try { const path = await api.saveImage(out.dataUrl, annotatedName(tab.url, new Date(), out.ext)); setAnnNotice(path ? "Saved." : undefined); }
    catch (error) { setAnnNotice(errorText(error)); }
    finally { setAnnBusy(false); }
  };
  const annCopy = async () => {
    const out = exportImage();
    if (!out) return;
    try {
      const blob = await new Promise<Blob | null>(resolve => out.canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("no image");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setAnnNotice("Copied.");
    } catch { setAnnNotice("Could not copy the image."); }
  };
  // Leaving the page (other tab, hidden pane) ends picking and unfreezes.
  React.useEffect(() => { if (!visible && annTool !== "pointer") setAnnTool("pointer"); }, [visible, annTool]);

  const toggleServers = () => {
    if (menu === "servers") { setMenu(null); return; }
    setMenu("servers");
    void api?.detectServers().then(found => { if (mounted.current) setServers(found); }, () => { if (mounted.current) setServers([]); });
  };

  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "l") { take(); addressRef.current?.focus(); addressRef.current?.select(); }
    else if ((mod && !event.shiftKey && event.key.toLowerCase() === "r") || event.key === "F5") { take(); reloadOrStop(); }
    else if (mod && !event.shiftKey && event.key.toLowerCase() === "t") { take(); openTab(); }
    else if (mod && !event.shiftKey && event.key.toLowerCase() === "w") { take(); closeTab(tab.id); }
    else if (mod && event.key === "Tab") { take(); dispatch({ type: "cycle", delta: event.shiftKey ? -1 : 1 }); }
    else if (annotate && (mod && !event.altKey && event.key.toLowerCase() === "z" || mod && event.key.toLowerCase() === "y") && event.target === event.currentTarget.querySelector(".dk-ann-btn:focus")) { take(); annDispatch({ type: event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo" }); }
    else if (annotate && mod && !event.altKey && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement) && (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) { take(); annDispatch({ type: event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo" }); }
    else if (annotate && shortcutTool(event.nativeEvent) && event.target !== addressRef.current) { const tool = shortcutTool(event.nativeEvent)!; take(); selectTool(tool); }
    else if (event.key === "Escape" && event.target !== addressRef.current && !menu) {
      if (picking) { take(); void togglePicker(); }
      else if (annotate && (frame || ann.objects.length)) { take(); if (annTool !== "pointer") setAnnTool("pointer"); else done(); }
      else if (annotate) { take(); setAnnotate(false); }
      else if (tab.loading) { take(); api?.stop(tab.id); }
    }
  };

  // ---------------------------------------------------------------- menus

  const goTo = (url: string) => load(tab.id, url);
  const serverItems = (): DkMenuItem[] => {
    const recent = prefs.recent.slice(0, 8);
    return [
      { kind: "label", text: "Local dev servers" },
      ...(servers == null
        ? [{ label: "Looking for servers…", disabled: true, onSelect: () => {} } as DkMenuItem]
        : servers.length
          ? servers.map((server): DkMenuItem => ({ label: `localhost:${server.port}`, icon: "laptop", onSelect: () => goTo(server.url) }))
          : [{ label: "No dev server found", disabled: true, onSelect: () => {} } as DkMenuItem]),
      ...(recent.length
        ? [{ kind: "separator" } as DkMenuItem, { kind: "label", text: "Recent" } as DkMenuItem, ...recent.map((url): DkMenuItem => ({ label: url.replace(/^https?:\/\//, ""), icon: "history", onSelect: () => goTo(url) }))]
        : []),
    ];
  };

  const moreItems = (): DkMenuItem[] => {
    const url = tab.url;
    const live = hasUrl && ready;
    const preset = (name: ViewportPreset): DkMenuItem => ({ kind: "radio", label: VIEWPORT_LABEL[name], checked: prefs.viewport === name, onSelect: () => { setPrefs(p => ({ ...p, viewport: name })); lastRect.current = null; setTimeout(() => syncRef.current(true), 0); } });
    return [
      { label: "Open in browser", icon: "externalLink", disabled: !hasUrl, onSelect: () => { void desktop?.system.openExternal(url).catch(error => notify(tab.id, errorText(error))); } },
      { label: "Copy URL", icon: "copy", disabled: !hasUrl, onSelect: () => { void desktop?.system.copyText(url).catch(() => {}); } },
      { label: "Save screenshot…", icon: "image", disabled: !live, onSelect: () => { void api?.saveScreenshot(tab.id).catch(error => notify(tab.id, errorText(error))); } },
      { label: "Add page to chat", icon: "link", disabled: !hasUrl, onSelect: () => insertComposerMention({ kind: "link", path: url, name: hostOf(url) }) },
      { kind: "separator" },
      { kind: "submenu", label: "Viewport", icon: "laptop", hint: VIEWPORT_LABEL[prefs.viewport], items: [preset("responsive"), preset("mobile"), preset("tablet"), preset("desktop")] },
      { kind: "separator" },
      { kind: "label", text: "User agent for this tab" },
      ...TAB_UA_PRESETS.map((preset): DkMenuItem => ({ kind: "radio", label: preset.label, checked: (uaChoice[tab.id] ?? "default") === preset.id, disabled: !live, onSelect: () => { setUaChoice(c => ({ ...c, [tab.id]: preset.id })); void api?.setUserAgent(tab.id, preset.ua).catch(error => notify(tab.id, errorText(error))); } })),
      { kind: "separator" },
      { kind: "check", label: "Keep cookies between sessions", checked: prefs.persist, onSelect: () => setPrefs(p => ({ ...p, persist: !p.persist })) },
      { label: "Clear browsing data…", icon: "trash", onSelect: () => setConfirmClear(true) },
      { kind: "separator" },
      { label: "Open DevTools", icon: "code", disabled: !live, onSelect: () => { void api?.openDevTools(tab.id).catch(error => notify(tab.id, errorText(error))); } },
    ];
  };

  const clearData = async () => {
    setConfirmClear(false);
    try {
      await api?.clearData();
      if (ready && hasUrl) api?.reload(tab.id, true);
      notify(tab.id, "Browsing data cleared.");
    } catch (error) { notify(tab.id, errorText(error)); }
  };

  // ---------------------------------------------------------------- render

  const stripTabs: StripTab[] = tabsState.tabs.map(item => ({
    id: item.id,
    label: tabLabel(item),
    title: item.url || "New tab",
    busy: item.loading,
    icon: item.favicon ? <img src={item.favicon} width={12} height={12} alt="" /> : <Icon name="globe" size={12} />,
  }));

  const lead = api ? <TabStrip tabs={stripTabs} active={tabsState.active} label="Browser tabs" onSelect={id => dispatch({ type: "select", id })} onClose={closeTab} onAdd={() => openTab()} addLabel="New tab (Ctrl+T)" /> : undefined;

  const actions = api ? (
    <>
      <button ref={serversButton} type="button" className="dk-icon-btn" aria-label="Dev servers and recent pages" title="Dev servers and recent pages" aria-haspopup="menu" aria-expanded={menu === "servers"} onClick={toggleServers}><Icon name="laptop" size={14} /></button>
      <button ref={moreButton} type="button" className="dk-icon-btn" aria-label="Browser options" title="Browser options" aria-haspopup="menu" aria-expanded={menu === "more"} onClick={() => setMenu(menu === "more" ? null : "more")}><Icon name="more" size={14} /></button>
    </>
  ) : undefined;

  const subheader = api ? (
    <div className="dk-address">
      <button type="button" className="dk-icon-btn" aria-label="Back" title="Back (Alt+Left)" disabled={!tab.canGoBack} onClick={() => api.back(tab.id)}><Icon name="chevL" size={14} /></button>
      <button type="button" className="dk-icon-btn" aria-label="Forward" title="Forward (Alt+Right)" disabled={!tab.canGoForward} onClick={() => api.forward(tab.id)}><Icon name="chevR" size={14} /></button>
      <button type="button" className="dk-icon-btn" aria-label={tab.loading ? "Stop loading" : "Reload"} title={tab.loading ? "Stop loading (Esc)" : "Reload (Ctrl+R)"} disabled={!hasUrl} onClick={reloadOrStop}><Icon name={tab.loading ? "close" : "reset"} size={14} /></button>
      <input
        ref={addressRef}
        className="dk-address-input"
        type="text"
        spellCheck={false}
        autoComplete="off"
        aria-label="Address"
        aria-invalid={invalid || undefined}
        placeholder="Search or enter address"
        value={draft ?? tab.url}
        onFocus={event => { refreshPrefs(); setDraft(tab.url); const input = event.currentTarget; setTimeout(() => input.select(), 0); }}
        onBlur={() => { setDraft(null); setInvalid(false); }}
        onChange={event => { setDraft(event.target.value); setInvalid(false); }}
        onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); submitAddress(); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDraft(null); setInvalid(false); event.currentTarget.blur(); }
        }}
      />
      <button type="button" className="dk-icon-btn" aria-label="Select an element on the page" title="Select an element (V) and add it to the chat" aria-pressed={picking} disabled={!ready || failed} onClick={() => { void togglePicker(); }}><Icon name="pointer" size={14} /></button>
      <button type="button" className="dk-icon-btn" aria-label="Annotate the page" title="Annotate the page" aria-pressed={annotate} disabled={!ready || failed} onClick={() => { if (annotate) done(); setAnnotate(!annotate); }}><Icon name="annPen" size={14} /></button>
      <div className="dk-address-load" data-loading={tab.loading || undefined} aria-hidden="true" />
    </div>
  ) : undefined;

  const pageWidth = VIEWPORT_WIDTH[prefs.viewport];
  let content: React.ReactNode = null;
  if (!api) content = <div className="dk-empty">The browser is available in the desktop app.</div>;
  else if (tab.crashed) content = (
    <div className="dk-browser-state" role="alert">
      <Icon name="shieldWarning" size={18} /><span>This page crashed.</span>
      <button type="button" className="btn-ghost" onClick={retry}>Reload</button>
    </div>
  );
  else if (tab.error) content = (
    <div className="dk-browser-state" role="alert">
      <Icon name="shieldWarning" size={18} /><span>Can’t reach this page</span>
      <span className="dk-muted dk-browser-state-url">{hostOf(tab.error.url)}</span>
      <span className="dk-muted">{tab.error.description || `Error ${tab.error.code}`}</span>
      <button type="button" className="btn-ghost" onClick={retry}>Retry</button>
    </div>
  );
  else if (!hasUrl) content = (
    <div className="dk-browser-state">
      <Icon name="globe" size={18} />
      <span>Type a URL or detect a dev server</span>
      <DetectedServers onOpen={goTo} />
    </div>
  );
  else if (cover.hidden && cover.shot) content = <img className="dk-browser-shot" src={cover.shot} alt="" draggable={false} />;

  return (
    <section ref={sectionRef} className="dk-pane" data-pane="browser" aria-label="Browser" data-visible={visible || undefined} onKeyDownCapture={onKeyDownCapture}>
      <PaneHeader title="Browser" icon="globe" lead={lead} actions={actions} subheader={subheader} expanded={expanded} onExpand={onExpand} onClose={onClose} />
      <div className="dk-pane-body dk-browser-body">
        {tab.notice && (
          <div className="dk-browser-notice" role="status">
            <span className="dk-browser-notice-text">{tab.notice}</span>
            <button type="button" className="dk-icon-btn" aria-label="Dismiss" title="Dismiss" onClick={() => notify(tab.id, undefined)}><Icon name="close" size={12} /></button>
          </div>
        )}
        {agentBusy[tab.id] && (
          <div className="dk-agent-bar" role="status">
            <span className="dk-agent-dot" aria-hidden="true" />
            <span className="dk-agent-bar-text">Agent is using this tab: {agentBusy[tab.id]}</span>
            <button type="button" className="btn-ghost" onClick={() => { void api?.takeOver(tab.id); }}>Take over</button>
          </div>
        )}
        <div className="dk-browser-viewport" ref={viewportRef} data-preset={prefs.viewport}>
          <div className="dk-browser-page" style={pageWidth ? { maxWidth: pageWidth } : undefined}>{content}</div>
          {frozen && frame && <AnnotateCanvas image={frame.img} imageSize={frame.size} state={ann} dispatch={annDispatch} tool={annTool} style={annStyle} stamp={stamp} blurMode={blurMode} />}
        </div>
      </div>
      {api && annotate && (
        <AnnotateBar tool={picking ? "pointer" : annTool} onTool={selectTool} style={annStyle} onStyle={patch => setAnnStyle(previous => ({ ...previous, ...patch }))}
          stamp={stamp} onStamp={setStamp} blurMode={blurMode} onBlurMode={setBlurMode} state={ann} dispatch={annDispatch} busy={annBusy} notice={annNotice}
          onCopy={() => { void annCopy(); }} onSave={() => { void annSave(); }} onAddToChat={annAddToChat} onDone={() => { done(); setAnnotate(false); }} />
      )}
      {confirmDone && createPortal(
        <ConfirmDialog title="Discard annotations?" confirmLabel="Discard" danger body="The drawing on this page will be lost. Use Add to chat, Copy or Save first to keep it."
          onCancel={() => setConfirmDone(false)} onConfirm={() => { endAnnotate(); setAnnotate(false); }} />,
        document.body,
      )}
      {menu === "servers" && <DkMenu anchor={serversButton} items={serverItems()} align="end" label="Dev servers" minWidth={230} onClose={() => setMenu(null)} />}
      {menu === "more" && <DkMenu anchor={moreButton} items={moreItems()} align="end" label="Browser options" minWidth={230} onClose={() => setMenu(null)} />}
      {confirmClear && createPortal(
        <ConfirmDialog title="Clear browsing data?" confirmLabel="Clear" danger
          body="This removes cookies, site data and the cache of the browser pane, so you will be signed out of the sites you used in it."
          onCancel={() => setConfirmClear(false)} onConfirm={() => { void clearData(); }} />,
        document.body,
      )}
    </section>
  );
}

/** Dev servers found on common localhost ports, offered on the empty page. */
function DetectedServers({ onOpen }: { onOpen(url: string): void }) {
  const api = getDesktopApi()?.browser;
  const [servers, setServers] = React.useState<BrowserServer[] | null>(null);
  const [round, setRound] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setServers(null);
    api?.detectServers().then(found => { if (live) setServers(found); }, () => { if (live) setServers([]); });
    return () => { live = false; };
  }, [api, round]);
  return (
    <div className="dk-browser-servers">
      {servers == null && <span className="dk-muted">Looking for dev servers…</span>}
      {servers?.map(server => (
        <button key={server.port} type="button" className="btn-ghost" onClick={() => onOpen(server.url)}>localhost:{server.port}</button>
      ))}
      {servers?.length === 0 && <span className="dk-muted">No dev server is running on the usual ports.</span>}
      <button type="button" className="dk-icon-btn" aria-label="Look again" title="Look again" onClick={() => setRound(n => n + 1)}><Icon name="reset" size={13} /></button>
    </div>
  );
}
