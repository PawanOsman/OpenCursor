/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { BrowserViewState } from "../../../shared/desktopApi";
import {
  browserTabsReducer, DEFAULT_BROWSER_PREFS, initialTabs, isBrowserPrefs, isRecentList, MAX_BROWSER_TABS, newViewId, pushRecent, pickMention, resolveAddressInput, sameRect, tabLabel,
  viewportRect, type BrowserTabsState,
} from "./browserModel";

const page = (viewId: string, extra: Partial<BrowserViewState> = {}): BrowserViewState =>
  ({ viewId, url: "https://example.com/", title: "Example", loading: false, canGoBack: false, canGoForward: false, ...extra });

describe("resolveAddressInput", () => {
  it("navigates to addresses", () => {
    expect(resolveAddressInput("example.com")).toEqual({ url: "https://example.com/", kind: "url" });
    expect(resolveAddressInput("localhost:3000/a")).toEqual({ url: "http://localhost:3000/a", kind: "url" });
    expect(resolveAddressInput("3000")).toEqual({ url: "http://localhost:3000/", kind: "url" });
    expect(resolveAddressInput("localhost")).toEqual({ url: "http://localhost/", kind: "url" });
    expect(resolveAddressInput("127.0.0.1:8080")).toEqual({ url: "http://127.0.0.1:8080/", kind: "url" });
    expect(resolveAddressInput("http://[::1]:5173")).toEqual({ url: "http://[::1]:5173/", kind: "url" });
    expect(resolveAddressInput("  https://a.dev/x?y=1  ")).toEqual({ url: "https://a.dev/x?y=1", kind: "url" });
  });
  it("searches for anything that is not an address", () => {
    const hooks = resolveAddressInput("react hooks");
    expect(hooks?.kind).toBe("search");
    expect(hooks?.url).toBe("https://duckduckgo.com/?q=react%20hooks");
    expect(resolveAddressInput("example")?.kind).toBe("search");
    expect(resolveAddressInput("why is 1+1=2?")?.url).toContain("q=why%20is%201%2B1%3D2%3F");
  });
  it("rejects schemes the browser pane never opens", () => {
    for (const bad of ["", "   ", "javascript:alert(1)", "file:///C:/Windows/win.ini", "data:text/html,x", "chrome://gpu", "about:blank", "ftp://host/x", "https://user:pw@example.com"]) {
      expect(resolveAddressInput(bad)).toBeNull();
    }
  });
});

describe("browser tabs reducer", () => {
  const base = (): BrowserTabsState => initialTabs("a");

  it("starts with one empty tab", () => {
    const state = base();
    expect(state.tabs).toHaveLength(1);
    expect(state.active).toBe("a");
    expect(state.tabs[0].url).toBe("");
  });
  it("adds and selects tabs, honouring select:false and the limit", () => {
    let state = browserTabsReducer(base(), { type: "add", id: "b", url: "https://x.dev/" });
    expect(state.active).toBe("b");
    expect(state.tabs[1].url).toBe("https://x.dev/");
    state = browserTabsReducer(state, { type: "add", id: "c", select: false });
    expect(state.active).toBe("b");
    expect(browserTabsReducer(state, { type: "add", id: "b" })).toBe(state);
    for (let i = 0; i < MAX_BROWSER_TABS + 2; i++) state = browserTabsReducer(state, { type: "add", id: `n${i}` });
    expect(state.tabs).toHaveLength(MAX_BROWSER_TABS);
  });
  it("closing the active tab selects its neighbour; the last tab is replaced by an empty one", () => {
    let state = base();
    for (const id of ["b", "c"]) state = browserTabsReducer(state, { type: "add", id });
    state = browserTabsReducer(state, { type: "select", id: "b" });
    state = browserTabsReducer(state, { type: "close", id: "b", fallbackId: "z" });
    expect(state.tabs.map(tab => tab.id)).toEqual(["a", "c"]);
    expect(state.active).toBe("c");
    state = browserTabsReducer(state, { type: "close", id: "a", fallbackId: "z" });
    expect(state.active).toBe("c");
    state = browserTabsReducer(state, { type: "close", id: "c", fallbackId: "z" });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({ id: "z", url: "" });
    expect(state.active).toBe("z");
  });
  it("cycles through tabs both ways", () => {
    let state = base();
    state = browserTabsReducer(state, { type: "add", id: "b" });
    state = browserTabsReducer(state, { type: "add", id: "c" });
    expect(browserTabsReducer(state, { type: "cycle", delta: 1 }).active).toBe("a");
    expect(browserTabsReducer(browserTabsReducer(state, { type: "select", id: "a" }), { type: "cycle", delta: -1 }).active).toBe("c");
  });
  it("applies view state events and ignores unknown views", () => {
    const state = base();
    const next = browserTabsReducer(state, { type: "state", state: page("a", { loading: true, canGoBack: true, favicon: "data:image/png;base64,AA" }) });
    expect(next.tabs[0]).toMatchObject({ url: "https://example.com/", title: "Example", loading: true, canGoBack: true, favicon: "data:image/png;base64,AA" });
    expect(browserTabsReducer(state, { type: "state", state: page("nope") })).toBe(state);
  });
  it("keeps a load failure until the address changes or the user retries", () => {
    let state = browserTabsReducer(base(), { type: "state", state: page("a", { url: "https://down.test/", loading: true }) });
    state = browserTabsReducer(state, { type: "failed", id: "a", url: "https://down.test/", code: -105, description: "ERR_NAME_NOT_RESOLVED" });
    expect(state.tabs[0].error?.code).toBe(-105);
    expect(state.tabs[0].loading).toBe(false);
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "https://down.test/", loading: false }) });
    expect(state.tabs[0].error).toBeDefined();
    const moved = browserTabsReducer(state, { type: "state", state: page("a", { url: "https://up.test/", loading: true }) });
    expect(moved.tabs[0].error).toBeUndefined();
    expect(browserTabsReducer(state, { type: "clearError", id: "a" }).tabs[0].error).toBeUndefined();
  });
  it("tracks crashes until the next load starts, and notices", () => {
    let state = browserTabsReducer(base(), { type: "crashed", id: "a" });
    expect(state.tabs[0].crashed).toBe(true);
    state = browserTabsReducer(state, { type: "state", state: page("a", { loading: false }) });
    expect(state.tabs[0].crashed).toBe(true);
    state = browserTabsReducer(state, { type: "state", state: page("a", { loading: true }) });
    expect(state.tabs[0].crashed).toBeUndefined();
    state = browserTabsReducer(state, { type: "notice", id: "a", text: "Download blocked" });
    expect(state.tabs[0].notice).toBe("Download blocked");
    expect(browserTabsReducer(state, { type: "notice", id: "a", text: undefined }).tabs[0].notice).toBeUndefined();
  });
  it("keeps a notice through the blocked attempt and drops it once a load finishes on another address", () => {
    let state = browserTabsReducer(base(), { type: "state", state: page("a", { url: "http://one.test/", loading: false }) });
    state = browserTabsReducer(state, { type: "notice", id: "a", text: "Blocked by your Browser settings (Agent access)." });
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "http://one.test/", loading: true }) });
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "http://one.test/", loading: false }) });
    expect(state.tabs[0].notice).toContain("Blocked");
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "http://two.test/", loading: false }) });
    expect(state.tabs[0].notice).toBeUndefined();
  });
  it("keeps the notice of a load that failed (certificate) on the address it failed for", () => {
    let state = browserTabsReducer(base(), { type: "state", state: page("a", { url: "http://one.test/", loading: false }) });
    state = browserTabsReducer(state, { type: "notice", id: "a", text: "Blocked a page with an invalid certificate" });
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "https://bad.test/", loading: true }) });
    state = browserTabsReducer(state, { type: "failed", id: "a", url: "https://bad.test/", code: -202, description: "ERR_CERT_AUTHORITY_INVALID" });
    state = browserTabsReducer(state, { type: "state", state: page("a", { url: "https://bad.test/", loading: false }) });
    expect(state.tabs[0].notice).toContain("certificate");
  });
});

describe("helpers", () => {
  it("generates view ids the main process accepts", () => {
    const a = newViewId(), b = newViewId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
  });
  it("labels tabs", () => {
    expect(tabLabel({ title: "Docs", url: "https://a.dev/" })).toBe("Docs");
    expect(tabLabel({ title: " ", url: "https://a.dev:8080/x" })).toBe("a.dev:8080");
    expect(tabLabel({ title: "", url: "" })).toBe("New tab");
  });
  it("keeps recent URLs unique, newest first and capped", () => {
    expect(pushRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(pushRecent(["a"], "")).toEqual(["a"]);
    expect(pushRecent(["a", "b"], "c", 2)).toEqual(["c", "a"]);
    expect(isRecentList(["a"])).toBe(true);
    expect(isRecentList([1])).toBe(false);
    expect(isRecentList("x")).toBe(false);
  });
  it("turns a picked element into a short chip and validates stored prefs", () => {
    const chip = pickMention({ id: "el_ab12cd34", label: "h1#title", tag: "h1", url: "https://a.dev/", title: "A", tabId: "bv1" });
    expect(chip).toEqual({ kind: "element", path: "el_ab12cd34", name: "h1#title", detail: "https://a.dev/ - h1" });
    expect(chip.name).not.toMatch(/[<>]/);
    expect(resolveAddressInput("hello world", "https://www.google.com/search?q=%s&hl=en")?.url).toBe("https://www.google.com/search?q=hello%20world&hl=en");
    expect(isBrowserPrefs(DEFAULT_BROWSER_PREFS)).toBe(true);
    expect(isBrowserPrefs({ persist: true, viewport: "tablet", recent: [] })).toBe(true);
    expect(isBrowserPrefs({ persist: true, viewport: "huge", recent: [] })).toBe(false);
    expect(isBrowserPrefs({ persist: 1, viewport: "tablet", recent: [] })).toBe(false);
  });
  it("centres and narrows the page for device presets", () => {
    const body = { x: 100, y: 50, width: 1000, height: 600 };
    expect(viewportRect(body, "responsive")).toEqual(body);
    expect(viewportRect(body, "mobile")).toEqual({ x: 405, y: 50, width: 390, height: 600 });
    expect(viewportRect(body, "tablet")).toEqual({ x: 190, y: 50, width: 820, height: 600 });
    expect(viewportRect(body, "desktop")).toEqual(body);
    expect(sameRect(body, { ...body })).toBe(true);
    expect(sameRect(body, { ...body, width: 1 })).toBe(false);
    expect(sameRect(body, null)).toBe(false);
  });
});
