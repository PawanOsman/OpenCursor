/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// The real registerBrowser with Electron, the native view layer and CDP replaced by small fakes.
const h = vi.hoisted(() => {
  interface FakeCookie { name: string; value: string; domain: string; path: string; secure?: boolean; httpOnly?: boolean }
  interface FakeSession { id: string; cookies: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }; getUserAgent(): string }
  interface FakeView { id: string; origin: "user" | "agent"; partition: string; ready: Promise<void>; view: { webContents: Record<string, unknown> } }
  const views = new Map<string, FakeView>();
  const sessions = new Map<string, FakeSession>();
  const opened: { id: string; partition: string }[] = [];
  const cookieJar: { value: FakeCookie[] } = { value: [] };
  const sessionFor = (id: string): FakeSession => {
    let s = sessions.get(id);
    if (!s) sessions.set(id, s = { id, cookies: { get: vi.fn(async () => cookieJar.value), set: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) }, getUserAgent: () => "test-agent" });
    return s;
  };
  return { views, sessions, opened, cookieJar, sessionFor };
});

vi.mock("electron", () => ({
  app: { getPath: () => path.join(os.tmpdir(), "oc-browser-fake-downloads"), on: () => undefined, off: () => undefined, relaunch: () => undefined, exit: () => undefined },
  nativeImage: {}, safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: (id: string) => h.sessionFor(id) },
}));
vi.mock("./cdp", async importOriginal => {
  const actual = await importOriginal<typeof import("./cdp")>();
  class FakeCdp { async enable() { /* nothing to enable */ } async send() { return {}; } on() { return () => undefined; } }
  return { ...actual, ElectronCdp: FakeCdp };
});
vi.mock("../browserApi", async () => {
  const { hooks } = await import("./runtime");
  const makeView = (id: string, origin: "user" | "agent", partition: string) => {
    const wc: Record<string, unknown> = {
      isDestroyed: () => false, getURL: () => (wc as { url: string }).url, getTitle: () => "title", isLoading: () => false,
      setBackgroundThrottling: () => undefined, setWebRTCIPHandlingPolicy: () => undefined, on: () => undefined,
      printToPDF: async () => Buffer.from("%PDF-fake"), session: h.sessionFor(partition),
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }, url: "https://example.com/",
    };
    const v = { id, origin, partition, ready: Promise.resolve(), view: { webContents: wc } };
    h.views.set(id, v);
    hooks.viewCreated?.(id, wc as never, wc.session as never);
    return v;
  };
  return {
    __makeView: makeView,
    allBrowserViews: () => [...h.views.values()], browserWindow: () => undefined, captureView: async () => undefined,
    closeBrowserView: (id: string) => { h.views.delete(id); }, emitBrowserEvent: () => undefined, getBrowserView: (id: string) => h.views.get(id),
    getPagePrompts: () => ({ canPrompt: () => false, prompt: async () => undefined }), loadInView: () => undefined,
    openAgentView: (id: string, partition: string) => { h.opened.push({ id, partition }); return makeView(id, "agent", partition); },
    parkAgentView: () => undefined, unparkAgentView: () => undefined, partitionForProfile: (profile: string) => `part:${profile}`, partitionNames: () => [],
    summaryOf: (v: { id: string; origin: string }) => ({ viewId: v.id, origin: v.origin, url: "", title: "", loading: false }), viewIdOfContents: () => undefined,
  };
});

const { registerBrowser } = await import("./host");
const { getBrowserHost } = await import("@opencursor/core/agent/browser/registry");
const { elementHooks, hooks } = await import("./runtime");

const api = await import("../browserApi") as unknown as { __makeView(id: string, origin: "user" | "agent", partition: string): { view: { webContents: { url: string } } } };
const makeView = (id: string, origin: "user" | "agent", partition = "part:default", url = "https://example.com/") => {
  const v = api.__makeView(id, origin, partition);
  v.view.webContents.url = url;
  return v;
};

let userData: string;
let work: string;
let outside: string;
let dispose: () => Promise<void>;
const browser = () => getBrowserHost()!;

beforeAll(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "oc-browser-host-"));
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oc-browser-work-")));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oc-browser-outside-")));
  dispose = registerBrowser({ userData });
});
afterAll(async () => {
  await dispose();
  for (const dir of [userData, work, outside]) fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  h.views.clear(); h.sessions.clear(); h.opened.length = 0; h.cookieJar.value = [];
  await browser().settings("reset", {});
});

afterEach(() => { for (let i = 1; i <= 7; i++) browser().endRun(`r${i}`); });

const select = (run: string, tab: string) => browser().run(run, { action: "select_tab", tab, snapshot: false });

describe("batch steps cannot supply their own workspace_root (H2)", () => {
  it("rejects a pdf step that carries its own root, and still saves inside the real one", async () => {
    makeView("ba1", "agent");
    await select("r1", "ba1");
    const stolen = path.join(outside, "x.pdf");
    const bad = await browser().run("r1", { action: "batch", snapshot: false, workspace_root: work, steps: [{ action: "pdf", path: stolen, workspace_root: outside }] });
    expect(bad.output).toContain("pdf path must be inside");
    expect(fs.existsSync(stolen)).toBe(false);
    const inside = path.join(work, "ok.pdf");
    const good = await browser().run("r1", { action: "batch", snapshot: false, workspace_root: work, steps: [{ action: "pdf", path: inside, workspace_root: outside }] });
    expect(good.output).toContain("Saved a");
    expect(fs.existsSync(inside)).toBe(true);
  });
  it("drops a model-supplied root when the top-level call has none", async () => {
    makeView("ba1", "agent");
    await select("r1", "ba1");
    const target = path.join(outside, "y.pdf");
    const r = await browser().run("r1", { action: "batch", snapshot: false, steps: [{ action: "pdf", path: target, workspace_root: outside }] });
    expect(r.output).toContain("pdf path must be inside");
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe("cookies (M1)", () => {
  it("needs a url or an open page", async () => {
    const r = await browser().run("r2", { action: "cookies", op: "get" });
    expect(r.failed).toBe(true);
    expect(r.output).toContain("cookies needs a url or an open page");
  });
  it("applies the agent domain policy to the url", async () => {
    makeView("ba1", "agent");
    await select("r2", "ba1");
    await browser().settings("update", { patch: { agent: { deny: ["blocked.example"] } } });
    const r = await browser().run("r2", { action: "cookies", op: "get", url: "https://blocked.example/" });
    expect(r.output).toContain("blocked by your Browser settings");
    expect(h.sessionFor("part:default").cookies.get).not.toHaveBeenCalled();
  });
  it("falls back to the current page, always filters by url, and never prints HttpOnly values", async () => {
    makeView("ba1", "agent", "part:default", "https://shop.example/cart");
    await select("r2", "ba1");
    h.cookieJar.value = [
      { name: "sid", value: "super-secret-session", domain: "shop.example", path: "/", httpOnly: true, secure: true },
      { name: "theme", value: "dark", domain: "shop.example", path: "/" },
    ];
    const r = await browser().run("r2", { action: "cookies", op: "get" });
    expect(h.sessionFor("part:default").cookies.get).toHaveBeenCalledWith({ url: "https://shop.example/cart" });
    expect(r.output).toContain("sid=<hidden>");
    expect(r.output).toContain("HttpOnly");
    expect(r.output).not.toContain("super-secret-session");
    expect(r.output).toContain("theme=dark");
    const cleared = await browser().run("r2", { action: "cookies", op: "clear" });
    expect(cleared.output).toContain("Cleared 2 cookie(s)");
    expect(h.sessionFor("part:default").cookies.get).toHaveBeenLastCalledWith({ url: "https://shop.example/cart" });
  });
  it("uses the session of a tab only when the run already works in it", async () => {
    makeView("ba1", "agent", "part:agent-session", "https://agent.example/");
    makeView("u1", "user", "part:user-session", "https://bank.example/");
    await select("r3", "ba1");
    await browser().run("r3", { action: "cookies", op: "get", tab: "u1", url: "https://bank.example/" });
    expect(h.sessionFor("part:user-session").cookies.get).not.toHaveBeenCalled();
    expect(h.sessionFor("part:agent-session").cookies.get).toHaveBeenCalledWith({ url: "https://bank.example/" });
  });
});

describe("the persistent profile (M1)", () => {
  it("is refused unless the user allows it", async () => {
    const refused = await browser().run("r4", { action: "new_tab", profile: "persistent", snapshot: false });
    expect(refused.failed).toBe(true);
    expect(refused.output).toContain('profile "persistent" is not shared with the agent');
    expect(h.opened).toHaveLength(0);
    await browser().settings("update", { patch: { agent: { allowPersistentProfile: true } } });
    const allowed = await browser().run("r4", { action: "new_tab", profile: "persistent", snapshot: false });
    expect(allowed.output).toContain("Opened blank tab");
    expect(h.opened.map(o => o.partition)).toEqual(["part:persistent"]);
  });
  it("is not reached through a persistent default storage either", async () => {
    await browser().settings("update", { patch: { privacy: { defaultStorage: "persistent" } } });
    await browser().run("r4", { action: "new_tab", snapshot: false });
    expect(h.opened.map(o => o.partition)).toEqual(["part:ephemeral"]);
    await browser().settings("update", { patch: { agent: { allowPersistentProfile: true } } });
    await browser().run("r4", { action: "new_tab", snapshot: false });
    expect(h.opened.map(o => o.partition)).toEqual(["part:ephemeral", "part:default"]);
  });
});

describe("targetOf reports user tabs for every action (M2)", () => {
  const ACTIONS = ["snapshot", "get_text", "get_html", "screenshot", "evaluate", "console", "network", "click", "type", "fill", "press_key", "navigate", "reload", "scroll", "cookies", "downloads", "pdf", "tabs", "close_tab", "select_tab", "unknown_action"];
  it("flags an explicit user tab for every action", () => {
    makeView("u1", "user", "part:default", "https://mail.example.com/inbox");
    for (const action of ACTIONS) expect(browser().targetOf("", { action, tab: "u1" }), action).toMatchObject({ userTab: true, origin: "https://mail.example.com" });
  });
  it("does not flag an agent tab", () => {
    makeView("ba1", "agent");
    for (const action of ACTIONS) expect(browser().targetOf("", { action, tab: "ba1" }).userTab, action).toBeUndefined();
  });
  it("flags the run's current tab when it is a user tab, whatever other fields the call carries", async () => {
    makeView("u1", "user", "part:default", "https://mail.example.com/inbox");
    await select("r5", "u1");
    for (const action of ACTIONS) expect(browser().targetOf("r5", { action }).userTab, action).toBe(true);
    // an `element` string used to hide the current tab from the check
    expect(browser().targetOf("r5", { action: "snapshot", element: "anything" }).userTab).toBe(true);
    expect(browser().targetOf("r5", { action: "navigate", url: "https://other.example/" })).toMatchObject({ url: "https://other.example/", userTab: true });
  });
  it("keeps the flag when the tab has no url, and for a batch step's tab", () => {
    makeView("u1", "user", "part:default", "");
    makeView("ba1", "agent");
    expect(browser().targetOf("", { action: "snapshot", tab: "u1" })).toEqual({ userTab: true });
    expect(browser().targetOf("", { action: "batch", steps: [{ action: "click", ref: "e1" }, { action: "get_text", tab: "u1" }] }).userTab).toBe(true);
    expect(browser().targetOf("", { action: "batch", steps: [{ action: "get_text", tab: "ba1" }] }).userTab).toBeUndefined();
  });
  it("considers every live run at approval time, not only a lone one", async () => {
    makeView("u1", "user", "part:default", "https://mail.example.com/inbox");
    makeView("ba1", "agent");
    await select("r6", "u1");
    await select("r7", "ba1");
    expect(browser().targetOf("", { action: "snapshot" }).userTab).toBe(true);
    expect(browser().targetOf("r7", { action: "snapshot" }).userTab).toBeUndefined();
  });
  it("follows a stored element to the tab it was picked in", async () => {
    makeView("u1", "user", "part:default", "https://mail.example.com/inbox");
    await elementHooks.saveElement!({ id: "el_ab12cd34", tabId: "u1", url: "https://mail.example.com/inbox" } as never);
    expect(browser().targetOf("", { action: "use_element", element: "el_ab12cd34" }).userTab).toBe(true);
    expect(browser().targetOf("", { action: "use_element", element: "el_00000000" }).userTab).toBeUndefined();
  });
});

describe("agent navigation guard (L1)", () => {
  it("answers for sub-frames of an agent tab with the same verdict as for the main frame", async () => {
    makeView("ba1", "agent");
    await browser().settings("update", { patch: { agent: { deny: ["ads.example"] } } });
    expect(hooks.navigationGuard!("ba1", "https://ads.example/frame", false)).toContain("blocked by your Browser settings");
    expect(hooks.navigationGuard!("ba1", "https://ads.example/frame", true)).toContain("blocked by your Browser settings");
    expect(hooks.navigationGuard!("ba1", "https://fine.example/frame", false)).toBeUndefined();
    makeView("u1", "user");
    expect(hooks.navigationGuard!("u1", "https://ads.example/frame", true)).toBeUndefined();
  });
});
