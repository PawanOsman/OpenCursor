/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure logic of the browser pane: address-bar input resolution, the tab state
// machine, viewport presets and the recent-URL list. No React, no window.desktop.
import { normalizeBrowserUrl, type BrowserPick, type BrowserRect, type BrowserViewState } from "../../../shared/desktopApi";
import type { MentionItem } from "../../types";

// ---------------------------------------------------------------- address bar

export const SEARCH_URL = "https://duckduckgo.com/?q=";
const BLOCKED_SCHEME = /^(javascript|file|data|blob|chrome|chrome-extension|about|vbscript|devtools|view-source|ftp|mailto):/i;

export type AddressResolution = { url: string; kind: "url" | "search" };

/** True when the text reads as an address (scheme://, port, localhost, IP or a dotted host) rather than as search words. */
export function looksLikeAddress(raw: string): boolean {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^\d{2,5}$/.test(value)) return true;
  const host = value.split(/[/?#]/)[0].replace(/^\[[^\]]*\]/, "[v6]").replace(/:\d{1,5}$/, "");
  return host === "[v6]" || /^localhost$/i.test(host) || host.includes(".");
}

/**
 * What Enter does in the address field: a URL, a web search, or nothing (null =
 * invalid, shown with aria-invalid). Only http(s) is ever navigated to; the main
 * process applies the same policy again.
 */
export function resolveAddressInput(raw: string, searchTemplate: string = `${SEARCH_URL}%s`): AddressResolution | null {
  const value = raw.trim();
  if (!value || BLOCKED_SCHEME.test(value)) return null;
  if (looksLikeAddress(value)) {
    const url = normalizeBrowserUrl(value);
    return url ? { url, kind: "url" } : null;
  }
  if (value.length > 2000) return null;
  return { url: searchTemplate.replace("%s", () => encodeURIComponent(value)), kind: "search" };
}

export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Short text for a tab: page title, else host, else "New tab". */
export function tabLabel(tab: Pick<BrowserTab, "title" | "url">): string {
  return tab.title.trim() || (tab.url ? hostOf(tab.url) : "New tab");
}

/** Newest first, de-duplicated, capped. */
export function pushRecent(list: readonly string[], url: string, max = 20): string[] {
  if (!url) return [...list].slice(0, max);
  return [url, ...list.filter(item => item !== url)].slice(0, max);
}

export function isRecentList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 50 && value.every(item => typeof item === "string" && item.length <= 8192);
}

// ---------------------------------------------------------------- viewport presets

export type ViewportPreset = "responsive" | "mobile" | "tablet" | "desktop";
export const VIEWPORT_WIDTH: Record<ViewportPreset, number | null> = { responsive: null, mobile: 390, tablet: 820, desktop: 1280 };
export const VIEWPORT_LABEL: Record<ViewportPreset, string> = { responsive: "Responsive", mobile: "Mobile 390", tablet: "Tablet 820", desktop: "Desktop 1280" };
export const isViewportPreset = (value: unknown): value is ViewportPreset => typeof value === "string" && value in VIEWPORT_WIDTH;

/** The page rect inside the pane body: full size, or narrowed and centred for a device preset. */
export function viewportRect(body: BrowserRect, preset: ViewportPreset): BrowserRect {
  const target = VIEWPORT_WIDTH[preset];
  if (target == null || body.width <= target) return { x: body.x, y: body.y, width: body.width, height: body.height };
  return { x: body.x + Math.round((body.width - target) / 2), y: body.y, width: target, height: body.height };
}

export const sameRect = (a: BrowserRect | null | undefined, b: BrowserRect | null | undefined) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// ---------------------------------------------------------------- tabs

export interface BrowserTab {
  /** Doubles as the native view id (matches ^[A-Za-z0-9_-]{1,40}$). */
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  favicon?: string;
  /** Last failed load; hides the native view and shows the error page. */
  error?: { url: string; code: number; description: string };
  crashed?: boolean;
  /** One-line inline notice (blocked scheme / download / permission). */
  notice?: string;
  /** Address of the tab when the notice was raised (a notice goes away once the tab settles on another address). */
  noticeUrl?: string;
}

export interface BrowserTabsState { tabs: BrowserTab[]; active: string }

export type BrowserTabsAction =
  | { type: "add"; id: string; url?: string; select?: boolean }
  | { type: "close"; id: string; fallbackId: string }
  | { type: "select"; id: string }
  | { type: "cycle"; delta: 1 | -1 }
  | { type: "state"; state: BrowserViewState }
  | { type: "failed"; id: string; url: string; code: number; description: string }
  | { type: "crashed"; id: string }
  | { type: "notice"; id: string; text: string | undefined }
  | { type: "clearError"; id: string };

export const MAX_BROWSER_TABS = 16;

let counter = 0;
/** A fresh view id; unique for the lifetime of the renderer. */
export function newViewId(): string {
  counter += 1;
  return `bv${Date.now().toString(36)}x${counter}`;
}

export function emptyTab(id: string, url = ""): BrowserTab {
  return { id, url, title: "", loading: false, canGoBack: false, canGoForward: false };
}

export function initialTabs(id: string): BrowserTabsState {
  return { tabs: [emptyTab(id)], active: id };
}

const patch = (state: BrowserTabsState, id: string, change: (tab: BrowserTab) => BrowserTab): BrowserTabsState => {
  if (!state.tabs.some(tab => tab.id === id)) return state;
  return { ...state, tabs: state.tabs.map(tab => tab.id === id ? change(tab) : tab) };
};

export function browserTabsReducer(state: BrowserTabsState, action: BrowserTabsAction): BrowserTabsState {
  switch (action.type) {
    case "add": {
      if (state.tabs.length >= MAX_BROWSER_TABS || state.tabs.some(tab => tab.id === action.id)) return state;
      const tabs = [...state.tabs, emptyTab(action.id, action.url)];
      return { tabs, active: action.select === false ? state.active : action.id };
    }
    case "close": {
      const at = state.tabs.findIndex(tab => tab.id === action.id);
      if (at < 0) return state;
      const tabs = state.tabs.filter(tab => tab.id !== action.id);
      // The pane always keeps one tab so the address bar stays usable.
      if (!tabs.length) return { tabs: [emptyTab(action.fallbackId)], active: action.fallbackId };
      const active = state.active === action.id ? tabs[Math.min(at, tabs.length - 1)].id : state.active;
      return { tabs, active };
    }
    case "select":
      return state.tabs.some(tab => tab.id === action.id) && state.active !== action.id ? { ...state, active: action.id } : state;
    case "cycle": {
      if (state.tabs.length < 2) return state;
      const at = state.tabs.findIndex(tab => tab.id === state.active);
      return { ...state, active: state.tabs[(at + action.delta + state.tabs.length) % state.tabs.length].id };
    }
    case "state": {
      const incoming = action.state;
      return patch(state, incoming.viewId, tab => ({
        ...tab,
        url: incoming.url,
        title: incoming.title,
        loading: incoming.loading,
        canGoBack: incoming.canGoBack,
        canGoForward: incoming.canGoForward,
        favicon: incoming.favicon,
        // A newer address (redirect, link click) supersedes an old failure; the same address keeps it until the user retries.
        error: tab.error && tab.error.url !== incoming.url ? undefined : tab.error,
        crashed: incoming.loading ? undefined : tab.crashed,
        // A notice describes a blocked attempt. A failed load keeps it (the attempt is what it is about); a load that finished on a
        // different address than the one the tab showed when it was raised retires it.
        ...(tab.notice && !incoming.loading && incoming.url !== tab.noticeUrl && !(tab.error && tab.error.url === incoming.url) ? { notice: undefined, noticeUrl: undefined } : {}),
      }));
    }
    case "failed":
      return patch(state, action.id, tab => ({ ...tab, loading: false, error: { url: action.url, code: action.code, description: action.description } }));
    case "crashed":
      return patch(state, action.id, tab => ({ ...tab, loading: false, crashed: true }));
    case "notice":
      return patch(state, action.id, tab => ({ ...tab, notice: action.text, noticeUrl: action.text ? tab.url : undefined }));
    case "clearError":
      return patch(state, action.id, tab => ({ ...tab, error: undefined, crashed: undefined }));
  }
}

export const activeTabOf = (state: BrowserTabsState): BrowserTab => state.tabs.find(tab => tab.id === state.active) ?? state.tabs[0];

// ---------------------------------------------------------------- preferences / chat text

export interface BrowserPrefs { persist: boolean; viewport: ViewportPreset; recent: string[] }
export const DEFAULT_BROWSER_PREFS: BrowserPrefs = { persist: false, viewport: "responsive", recent: [] };
export function isBrowserPrefs(value: unknown): value is BrowserPrefs {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.persist === "boolean" && isViewportPreset(v.viewport) && isRecentList(v.recent);
}

/** The composer chip for a picked page element: a short title (never with angle brackets) and the stored element id. */
export function pickMention(pick: BrowserPick): MentionItem {
  return { kind: "element", path: pick.id, name: pick.label, detail: `${pick.url} - ${pick.tag}` };
}

/** User agents offered in the pane menu for the current tab only (the full list lives in Settings > Browser). */
export const TAB_UA_PRESETS: { id: string; label: string; ua: string | null }[] = [
  { id: "default", label: "Default", ua: null },
  { id: "iphone", label: "iPhone Safari", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1" },
  { id: "android", label: "Android Chrome", ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36" },
  { id: "firefox", label: "Firefox", ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0" },
  { id: "googlebot", label: "Googlebot", ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
];
