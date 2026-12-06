/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultBrowserSettings, normalizeBrowserSettings, type BrowserSettings } from "@opencursor/core/agent/browser/settings";
import { BrowserPanel } from "./BrowserPanel";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
let settings: BrowserSettings;
let cookies: { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; expires: number; session: boolean }[];
const rpcCalls: { op: string; args: any }[] = [];
let proxyReply: unknown;

/** Plays the host: answers browserRpc requests like core's SettingsPanel + the desktop BrowserHost. */
function answer(message: any): unknown {
  rpcCalls.push({ op: message.op, args: message.args });
  switch (message.op) {
    case "get": return { settings, secretsPersistent: true, uaPresets: [{ id: "chrome-win", label: "Chrome on Windows", ua: "UA" }, { id: "googlebot", label: "Googlebot", ua: "G" }], devices: [], effectiveUserAgent: "Mozilla/5.0 test", partitions: [{ id: "p1", label: "Private (memory)" }], downloadsDir: "C:/Downloads" };
    case "update": {
      const next: Record<string, unknown> = { ...settings };
      for (const [k, v] of Object.entries(message.args.patch as Record<string, unknown>)) next[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...(next[k] as object), ...v } : v;
      settings = normalizeBrowserSettings(next);
      return { settings };
    }
    case "cookiesList": return { total: cookies.length, cookies: cookies.filter(c => !message.args.filter || c.name.includes(message.args.filter)) };
    case "cookieDelete": cookies = cookies.filter(c => c.name !== message.args.name); return { ok: true };
    case "proxyTest": return proxyReply;
    case "headerRulesTest": return { request: { "User-Agent": "x", "X-Smoke": "yes" }, response: {} };
    case "headerRulesExport": return { text: "{}" };
    default: return {};
  }
}

beforeEach(() => {
  settings = defaultBrowserSettings();
  cookies = [{ name: "sid", value: "1", domain: ".example.com", path: "/", secure: true, httpOnly: true, expires: 0, session: true }, { name: "theme", value: "dark", domain: "example.com", path: "/", secure: false, httpOnly: false, expires: 0, session: true }];
  rpcCalls.length = 0;
  vi.mocked(vscode.postMessage).mockImplementation((message: any) => {
    if (message?.type !== "browserRpc") return;
    let result: unknown, error: string | undefined;
    try { result = answer(message); } catch (e) { error = String(e); }
    setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "browserRpcResult", requestId: message.requestId, result, error } })), 0);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  sessionStorage.clear();
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });

async function mount() {
  // Effects of an async act run when its callback settles, so render first and wait for the host reply separately.
  await act(async () => { root.render(<BrowserPanel />); });
  await act(async () => { await new Promise(r => setTimeout(r, 40)); });
}
async function flush(ms = 30) { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); }
const tab = (name: string) => [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent === name)!;
const button = (text: string, scope: ParentNode = document) => [...scope.querySelectorAll("button")].find(b => b.textContent?.trim() === text) as HTMLButtonElement;
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Settings > Browser", () => {
  it("loads settings and shows every page as a tab with arrow-key navigation", async () => {
    await mount();
    const tabs = [...container.querySelectorAll('[role="tab"]')].map(t => t.textContent);
    expect(tabs).toEqual(["General", "User agent", "Network & proxy", "Headers", "Cookies", "Site permissions", "Privacy & security", "Downloads", "Agent access", "Advanced"]);
    expect(tab("General").getAttribute("aria-selected")).toBe("true");
    expect(tab("General").tabIndex).toBe(0);
    expect(tab("Cookies").tabIndex).toBe(-1);
    act(() => { tab("General").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    expect(tab("User agent").getAttribute("aria-selected")).toBe("true");
    expect(container.textContent).toContain("Effective user agent");
  });

  it("writes a changed setting through the host and shows the validated result", async () => {
    await mount();
    act(() => { tab("Agent access").click(); });
    const toggle = container.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Let the agent use the browser"]')!;
    expect(toggle.checked).toBe(true);
    await act(async () => { toggle.click(); await new Promise(r => setTimeout(r, 30)); });
    expect(rpcCalls.find(c => c.op === "update")!.args.patch).toEqual({ agent: { enabled: false } });
    expect(settings.agent.enabled).toBe(false);
    expect(container.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Show the browser while the agent works"]')!.disabled).toBe(true);
  });

  it("0 actions per minute means unlimited and out-of-range values are clamped", async () => {
    await mount();
    act(() => { tab("Agent access").click(); });
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Actions per minute"]')!;
    expect(field.value).toBe("0");
    typeInto(field, "99999999");
    await act(async () => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); field.blur(); await new Promise(r => setTimeout(r, 30)); });
    expect(settings.agent.maxActionsPerMinute).toBe(10000);
  });

  it("header rules: add dialog is modal, validates, saves and closes with Escape", async () => {
    await mount();
    act(() => { tab("Headers").click(); });
    act(() => { button("Add rule", container).click(); });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    // An empty header name is refused with a reason.
    act(() => { button("Save rule", dialog).click(); });
    expect(dialog.textContent).toMatch(/not a valid header name/);
    const [name, value] = [...dialog.querySelectorAll<HTMLInputElement>('input[aria-label^="Header "]')];
    typeInto(name, "X-Smoke"); typeInto(value, "yes");
    await act(async () => { button("Save rule", dialog).click(); await new Promise(r => setTimeout(r, 30)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(settings.headers).toHaveLength(1);
    expect(settings.headers[0].ops[0]).toEqual({ op: "set", header: "X-Smoke", value: "yes" });
    expect(container.textContent).toContain("set X-Smoke: yes");
    // Escape closes an open dialog and keeps the rule list.
    act(() => { button("Edit", container).click(); });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(settings.headers).toHaveLength(1);
  });

  it("header rules: managed headers are refused and deletion asks first", async () => {
    settings = normalizeBrowserSettings({ headers: [{ id: "a", name: "Rule A", ops: [{ op: "set", header: "X-A", value: "1" }] }] });
    await mount();
    act(() => { tab("Headers").click(); });
    act(() => { button("Edit", container).click(); });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    typeInto(dialog.querySelector<HTMLInputElement>('input[aria-label="Header name 1"]')!, "Host");
    act(() => { button("Save rule", dialog).click(); });
    expect(dialog.textContent).toMatch(/managed by the browser/);
    act(() => { button("Cancel", dialog).click(); });
    act(() => { button("Delete", container).click(); });
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Rule A");
    expect(settings.headers).toHaveLength(1);
    await act(async () => { button("Delete", document.querySelector('[role="dialog"]')!).click(); await new Promise(r => setTimeout(r, 30)); });
    expect(settings.headers).toHaveLength(0);
  });

  it("proxy test reports success and classified failures", async () => {
    settings = normalizeBrowserSettings({ proxy: { mode: "manual", http: { host: "h", port: 8080 } } });
    await mount();
    act(() => { tab("Network & proxy").click(); });
    proxyReply = { ok: true, status: 200, ms: 42, resolved: "PROXY h:8080", message: "Reached example.com (HTTP 200)." };
    await act(async () => { button("Test proxy", container).click(); await new Promise(r => setTimeout(r, 30)); });
    expect(container.querySelector('[role="status"].browser-result')!.textContent).toContain("Success: Reached example.com");
    expect(container.textContent).toContain("PROXY h:8080");
    proxyReply = { ok: false, kind: "proxy-connection", message: "Could not connect to the proxy server.", ms: 5 };
    await act(async () => { button("Test proxy", container).click(); await new Promise(r => setTimeout(r, 30)); });
    expect(container.querySelector('[role="status"].browser-result')!.textContent).toContain("Failed: Could not connect to the proxy server.");
  });

  it("proxy password is saved separately and never shown", async () => {
    settings = normalizeBrowserSettings({ proxy: { mode: "manual", http: { host: "h", port: 8080 }, username: "u" } });
    await mount();
    act(() => { tab("Network & proxy").click(); });
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Proxy password"]')!;
    expect(field.type).toBe("password");
    typeInto(field, "s3cret");
    await act(async () => { button("Save password", container).click(); await new Promise(r => setTimeout(r, 30)); });
    const update = rpcCalls.filter(c => c.op === "update").pop()!;
    expect(update.args.proxyPassword).toBe("s3cret");
    expect(JSON.stringify(update.args.patch)).not.toContain("s3cret");
    expect(field.value).toBe("");
  });

  it("cookie viewer groups by domain, filters through the host and deletes after confirmation", async () => {
    await mount();
    act(() => { tab("Cookies").click(); });
    await flush(300);
    expect(container.querySelectorAll("details.browser-cookie-group")).toHaveLength(1);
    expect(container.textContent).toContain("2 cookies");
    typeInto(container.querySelector<HTMLInputElement>('input[aria-label="Filter cookies"]')!, "sid");
    await flush(400);
    expect(rpcCalls.filter(c => c.op === "cookiesList").pop()!.args.filter).toBe("sid");
    expect(container.textContent).toContain("1 of 2 cookies");
    act(() => { button("Delete", container).click(); });
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("sid");
    expect(cookies).toHaveLength(2);
    await act(async () => { button("Delete", document.querySelector('[role="dialog"]')!).click(); await new Promise(r => setTimeout(r, 40)); });
    expect(cookies.map(c => c.name)).toEqual(["theme"]);
  });

  it("an RPC failure is shown instead of a blank page", async () => {
    vi.mocked(vscode.postMessage).mockImplementation((message: any) => { setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "browserRpcResult", requestId: message.requestId, error: "Browser settings are available in OpenCursor Desktop only." } })), 0); });
    await mount();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("OpenCursor Desktop only");
  });
});
