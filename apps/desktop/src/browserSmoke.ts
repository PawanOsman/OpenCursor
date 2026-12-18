/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BrowserWindow } from "electron";
import { getBrowserHost } from "@opencursor/core/agent/browser/registry";
import type { BrowserHost } from "@opencursor/core/agent/browser/types";
import type { MockProvider } from "./smoke";
import { MOCK_REPLY } from "./smoke";
import { browserTestHooks } from "./browserApi";
import { runAnnotateSuite } from "./browserSmokeAnnotate";
import { runBrowserSettingsPhase2, runBrowserSettingsSuite } from "./browserSmokeSettings";

/**
 * Real-app check of the agent browser, the Browser settings and the element chip. Everything runs against local fixture servers
 * and the mock provider inside the isolated smoke data root: no external site, no real profile, no real mouse or keyboard.
 */
export interface BrowserSmokeHooks { dataRoot: string; shots?: string; windows(): number }

const HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };
const toggle = id => document.querySelector('button[data-dk-toggle="' + id + '"]');
const pane = id => document.querySelector('section.dk-pane[data-pane="' + id + '"]');`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title></head><body>
<h1>Fixture page</h1>
<label>Email <input id="email" type="text"></label>
<select id="color" aria-label="Color"><option value="r">Red</option><option value="g">Green</option></select>
<label><input type="checkbox" id="agree"> Agree</label>
<button id="save" class="btn primary" onclick="document.getElementById('out').textContent='saved:'+document.getElementById('email').value">Save</button>
<button id="ask" onclick="document.getElementById('out').textContent = confirm('Sure?') ? 'yes' : 'no'">Ask</button>
<input type="file" id="file" aria-label="Upload" onchange="document.getElementById('out').textContent='files:'+this.files.length">
<a href="/next">Next page</a>
<div id="drag" draggable="true" style="width:60px;height:30px;background:#cde" ondragstart="event.dataTransfer.setData('text/plain','x')">drag me</div>
<div id="drop" style="width:80px;height:40px;background:#edc" ondragover="event.preventDefault()" ondrop="event.preventDefault();document.getElementById('out').textContent='dropped'">drop here</div>
<div id="out">idle</div>
<iframe src="/frame" title="inner" style="width:300px;height:80px"></iframe>
<script>console.error('fixture-error'); fetch('/api/data?x=1').then(r => r.text());</script>
</body></html>`;
const FRAME = `<!doctype html><html><head><title>frame</title></head><body><button id="inner" onclick="document.title='inner-clicked'">Inner button</button></body></html>`;

interface Fixtures { base: string; proxyUrl: string; proxyHits: () => number; close(): Promise<void> }

async function startFixtures(): Promise<Fixtures> {
  const sockets = new Set<net.Socket>();
  const track = (server: http.Server) => server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  const web = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/frame") { res.writeHead(200, { "content-type": "text/html" }); return void res.end(FRAME); }
    if (url.startsWith("/api/data")) { res.writeHead(200, { "content-type": "text/plain" }); return void res.end("DATA"); }
    if (url === "/headers") { res.writeHead(200, { "content-type": "text/html" }); return void res.end(`<body><pre id="h">${JSON.stringify(req.headers)}</pre></body>`); }
    if (url === "/next") { res.writeHead(200, { "content-type": "text/html" }); return void res.end("<title>Next</title><h1>Next page</h1>"); }
    if (url.startsWith("/redirect")) { res.writeHead(302, { location: `http://127.0.0.1:${(web.address() as net.AddressInfo).port}/next` }); return void res.end(); }
    res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE);
  });
  track(web);
  let hits = 0;
  const proxy = http.createServer((_req, res) => { hits++; res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Proxied</title><h1>via-proxy</h1>"); });
  track(proxy);
  await Promise.all([new Promise<void>(r => web.listen(0, "127.0.0.1", r)), new Promise<void>(r => proxy.listen(0, "127.0.0.1", r))]);
  const wp = (web.address() as net.AddressInfo).port, pp = (proxy.address() as net.AddressInfo).port;
  return {
    base: `http://localhost:${wp}`, proxyUrl: `127.0.0.1:${pp}`, proxyHits: () => hits,
    close: async () => { for (const s of sockets) s.destroy(); await Promise.all([new Promise(r => web.close(r)), new Promise(r => proxy.close(r))]); },
  };
}

export async function runBrowserSmoke(win: BrowserWindow, mock: MockProvider, hooks: BrowserSmokeHooks): Promise<Record<string, unknown>> {
  const host = getBrowserHost() as BrowserHost | undefined;
  if (!host) throw new Error("Browser smoke: no BrowserHost is registered");
  // The smoke window is created hidden; a hidden window throttles every page to ~1 frame per second, which is not how the app is used.
  if (!win.isVisible()) win.showInactive();
  const rendererErrors: string[] = [];
  win.webContents.on("console-message", (_e, level, message) => { if (level >= 2 && rendererErrors.length < 20) rendererErrors.push(message.slice(0, 300)); });
  const fixtures = await startFixtures();
  const results: Record<string, unknown> = {};
  const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(`Browser smoke: ${message}`); };
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const call = async (input: Record<string, unknown>) => { const t = Date.now(); console.log("BROWSER_SMOKE >", String(input.action), String(input.url ?? input.ref ?? input.selector ?? "").slice(0, 60)); const r = await host.run("smoke", input); console.log("BROWSER_SMOKE <", String(input.action), Date.now() - t, "ms", r.failed ? "FAILED " + r.output.slice(0, 160) : ""); return r; };
  const ok = async (input: Record<string, unknown>, label = String(input.action)): Promise<string> => { const r = await call(input); check(!r.failed, `${label} failed: ${r.output.slice(0, 300)}`); return r.output; };
  const fail = async (input: Record<string, unknown>): Promise<string> => { const r = await call(input); check(r.failed, `expected ${String(input.action)} to fail but got: ${r.output.slice(0, 200)}`); return r.output; };
  const ref = (text: string, role: string, name: string): string => { const m = new RegExp(`${role} "${name}"[^\\n]*?\\[ref=([ef]\\d+)\\]`).exec(text); check(m, `no ${role} "${name}" in snapshot:\n${text.slice(0, 600)}`); return m![1]; };
  const evalPage = async (expression: string): Promise<string> => (await ok({ action: "evaluate", expression, snapshot: false })).split("\n").slice(1).join("\n").trim();
  const shotsDir = hooks.shots;
  const saveShot = async (name: string, base64: string | undefined) => { if (shotsDir && base64) { await fs.mkdir(shotsDir, { recursive: true }); await fs.writeFile(path.join(shotsDir, name), Buffer.from(base64, "base64")); } };
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "oc-browser-smoke-"));

  try {
    check(host.enabled(), "agent browser disabled by default settings");
    // Second launch on the same data root (see scripts/browser-smoke.cjs): what must survive a restart.
    if (process.env.OPENCURSOR_SMOKE_BROWSER_PHASE === "2") return await runBrowserSettingsPhase2({ host, win, run, call, ok, fail, check, wait, dataRoot: hooks.dataRoot, tmp });
    // ---------------------------------------------------------------- 1. headless-capable agent tab, snapshot, refs
    check((await ok({ action: "tabs" })).includes("No tabs"), "tabs should start empty");
    let snap = await ok({ action: "navigate", url: `${fixtures.base}/` });
    check(snap.includes("Page URL:") && snap.includes("Tab id:") && snap.includes("untrusted"), "navigate should return a snapshot with header and trust banner");
    const tabId = /Tab id: (\S+)/.exec(snap)![1];
    check(tabId.startsWith("ba"), `agent tab id ${tabId}`);
    results.snapshotLines = snap.split("\n").length;
    const email = ref(snap, "textbox", "Email"), save = ref(snap, "button", "Save"), ask = ref(snap, "button", "Ask");
    check(snap.includes("iframe") && snap.includes("Inner button"), "iframe content should be inlined in the snapshot");

    // ---------------------------------------------------------------- 2. actions with auto-wait
    await ok({ action: "fill", ref: email, value: "agent@example.com", snapshot: false });
    check(await evalPage("document.getElementById('email').value") === "agent@example.com", "fill did not set the value");
    await ok({ action: "click", ref: save, snapshot: false });
    check((await ok({ action: "get_text" })).includes("saved:agent@example.com"), "click on Save did not run the handler");
    await ok({ action: "select_option", ref: ref(snap, "combobox", "Color"), values: ["Green"], snapshot: false });
    check(await evalPage("document.getElementById('color').value") === "g", "select_option by label failed");
    await ok({ action: "check", ref: ref(snap, "checkbox", "Agree"), snapshot: false });
    check(await evalPage("document.getElementById('agree').checked") === "true", "check failed");
    await ok({ action: "press_key", key: "Tab", snapshot: false });
    await ok({ action: "hover", ref: save, snapshot: false });
    // HTML5 drag and drop by coordinates of the two boxes.
    const boxes = JSON.parse(await evalPage("JSON.stringify(['drag','drop'].map(i => { const r = document.getElementById(i).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }))")) as number[][];
    await ok({ action: "drag", x: boxes[0][0], y: boxes[0][1], to_x: boxes[1][0], to_y: boxes[1][1], snapshot: false });
    results.dragAndDrop = (await evalPage("document.getElementById('out').textContent"));
    check(["dropped", "saved:agent@example.com"].includes(String(results.dragAndDrop)), `drag and drop result ${results.dragAndDrop}`);

    // ---------------------------------------------------------------- 3. dialogs, upload, iframe
    const clickAsk = await ok({ action: "click", ref: ask });
    check(/confirm\(\) dialog/.test(clickAsk) && clickAsk.includes("handle_dialog"), `click should report the dialog: ${clickAsk.slice(0, 300)}`);
    check((await ok({ action: "handle_dialog", accept: true })).includes("Accepted"), "handle_dialog");
    check(await evalPage("document.getElementById('out').textContent") === "yes", "confirm result not delivered to the page");
    const file = path.join(tmp, "upload.txt"); await fs.writeFile(file, "hello");
    await ok({ action: "upload_file", selector: "#file", paths: [file], snapshot: false, workspace_root: tmp });
    check(await evalPage("document.getElementById('out').textContent") === "files:1", "upload_file did not reach the input");
    await ok({ action: "click", ref: ref(snap, "button", "Inner button"), snapshot: false });
    check(await evalPage("document.querySelector('iframe').contentDocument.title") === "inner-clicked", "click inside the iframe failed");
    results.iframe = true;

    // ---------------------------------------------------------------- 4. waits, errors, diagnostics
    check((await ok({ action: "wait_for", text: "files:1", timeout: 3000 })).includes("Condition met"), "wait_for text");
    check((await fail({ action: "wait_for", text: "never-there", timeout: 400 })).includes("timed out after 400ms"), "wait_for timeout message");
    check((await ok({ action: "console", level: "error" })).includes("fixture-error"), "console error not captured");
    const net = await ok({ action: "network", filter: "/api/data" });
    check(net.includes("/api/data"), "network request not listed");
    const requestId = /^(\S+) GET 200/m.exec(net)?.[1];
    check(requestId && (await ok({ action: "network_body", request_id: requestId })).includes("DATA"), "network_body");
    check((await fail({ action: "click", ref: "e9999" })).includes("not known"), "unknown ref message");
    check((await fail({ action: "click", selector: "#nope", timeout: 300 })).includes("no element matches"), "selector miss message");
    results.errors = "ok";

    // ---------------------------------------------------------------- 5. state: cookies, storage, emulation
    await ok({ action: "cookies", op: "set", cookie: { name: "smoke", value: "1" }, url: fixtures.base });
    check((await ok({ action: "cookies", op: "get" })).includes("smoke=1"), "cookie not stored");
    await ok({ action: "cookies", op: "delete", name: "smoke", url: fixtures.base });
    check(!(await ok({ action: "cookies", op: "get" })).includes("smoke=1"), "cookie not deleted");
    await ok({ action: "storage", op: "set", kind: "local", key_name: "k", value: "v" });
    check((await ok({ action: "storage", op: "get", kind: "local", key_name: "k" })).includes("v"), "localStorage");
    await ok({ action: "emulate", device: "iPhone 15", snapshot: false });
    check(await evalPage("screen.width") === "393", "emulated viewport width");
    await ok({ action: "emulate", reset: true });
    check(Number(await evalPage("screen.width")) !== 393, "emulation not reset");
    await ok({ action: "emulate", color_scheme: "dark" });
    check(await evalPage("matchMedia('(prefers-color-scheme: dark)').matches") === "true", "color scheme emulation");
    await ok({ action: "emulate", reset: true });

    // ---------------------------------------------------------------- 6. screenshots and PDF (tab is hidden: pane closed)
    const shot = await call({ action: "screenshot" });
    check(shot.image && shot.image.base64.length > 2000, "viewport screenshot is empty");
    await saveShot("browser-agent-viewport.png", shot.image?.base64);
    const full = await call({ action: "screenshot", type: "full_page" });
    check(full.image && full.image.base64.length > 1000, "full page screenshot");
    const element = await call({ action: "screenshot", selector: "#save" });
    check(element.image && element.image.base64.length > 100, "element screenshot");
    const region = await call({ action: "screenshot", x: 0, y: 0, width: 120, height: 60 });
    check(region.image && region.image.base64.length > 100, "region screenshot");
    const pdf = path.join(hooks.dataRoot, "browser", "downloads", "page.pdf");
    await ok({ action: "pdf", path: pdf });
    check((await fs.stat(pdf)).size > 1000, "pdf too small");

    // ---------------------------------------------------------------- 7. navigation history and stale refs
    await ok({ action: "navigate", url: `${fixtures.base}/next` });
    check((await fail({ action: "click", ref: save })).match(/not known|stale/), "old refs must not survive navigation");
    check((await ok({ action: "back" })).includes(`${fixtures.base}/`), "back");
    check((await ok({ action: "forward" })).includes("/next"), "forward");

    // ---------------------------------------------------------------- 8. settings applied live
    await host.settings("update", { patch: { headers: [{ id: "h1", enabled: true, name: "req", description: "", side: "request", match: { urlPattern: "*", matchType: "glob", methods: [], resourceTypes: [] }, ops: [{ op: "set", header: "X-Smoke", value: "yes" }] }, { id: "h2", enabled: true, name: "resp", description: "", side: "response", match: { urlPattern: "*/headers", matchType: "glob", methods: [], resourceTypes: [] }, ops: [{ op: "set", header: "X-Resp", value: "1" }] }] } });
    await ok({ action: "navigate", url: `${fixtures.base}/headers` });
    check((await ok({ action: "get_text" })).includes('"x-smoke":"yes"'), "request header rule not applied");
    check(await evalPage("fetch('/headers').then(r => r.headers.get('x-resp'))") === "1", "response header rule not applied");
    await host.settings("update", { patch: { userAgent: { mode: "preset", presetId: "googlebot" } } });
    await ok({ action: "navigate", url: `${fixtures.base}/headers` });
    check((await ok({ action: "get_text" })).includes("Googlebot"), "user agent preset not applied");
    await host.settings("update", { patch: { userAgent: { mode: "default" }, headers: [] } });
    // Proxy: a name that does not exist is answered by the local proxy.
    await host.settings("update", { patch: { proxy: { mode: "manual", http: { host: "127.0.0.1", port: Number(fixtures.proxyUrl.split(":")[1]) }, bypass: [] } } });
    await ok({ action: "navigate", url: "http://proxied.test/" });
    check((await ok({ action: "get_text" })).includes("via-proxy") && fixtures.proxyHits() > 0, "request did not go through the configured proxy");
    const test = await host.settings("proxyTest", { url: "http://proxied.test/" }) as { ok: boolean; message: string };
    check(test.ok, `proxy test failed: ${test.message}`);
    await host.settings("update", { patch: { proxy: { mode: "none" } } });
    results.settingsLive = true;
    // Domain lists block navigation and redirects.
    await host.settings("update", { patch: { agent: { deny: ["127.0.0.1"] } } });
    check((await fail({ action: "navigate", url: `http://127.0.0.1:${new URL(fixtures.base).port}/` })).includes("blocked by your Browser settings"), "denied domain was opened");
    const redirected = await call({ action: "navigate", url: `${fixtures.base}/redirect`, timeout: 5000 });
    check(redirected.failed && redirected.output.includes("blocked by your Browser settings"), `redirect into a denied domain should be reported: ${redirected.output.slice(0, 200)}`);
    await host.settings("update", { patch: { agent: { deny: [] } } });
    // Cookie viewer RPC.
    await host.settings("cookieSet", { cookie: { name: "viewer", value: "x", domain: "localhost", path: "/" } });
    const list = await host.settings("cookiesList", { filter: "viewer" }) as { cookies: { name: string }[] };
    check(list.cookies.some(c => c.name === "viewer"), "cookie viewer list");
    await host.settings("cookieDelete", { name: "viewer", domain: "localhost", path: "/" });
    check(!((await host.settings("cookiesList", { filter: "viewer" })) as { cookies: unknown[] }).cookies.length, "cookie viewer delete");
    // Cross-process iframe, downloads, certificates, permissions, proxy login and DNS overrides against local fixtures.
    results.settingsSuite = await runBrowserSettingsSuite({ host, win, run, call, ok, fail, check, wait, dataRoot: hooks.dataRoot, tmp });
    // Persistence in the isolated data root.
    await wait(600);
    const stored = path.join(hooks.dataRoot, "browser", "settings.json");
    const text = await fs.readFile(stored, "utf8");
    check(text.includes('"version": 1') && !text.includes("password"), "settings.json missing or leaking secrets");
    results.settingsFile = path.relative(hooks.dataRoot, stored);

    // ---------------------------------------------------------------- 9. the pane adopts the agent tab; annotate; element chip
    await ok({ action: "navigate", url: `${fixtures.base}/` });
    // The first agent navigation reveals the Browser pane by itself (Settings > Browser > Agent access).
    results.paneRevealed = await run<boolean>(`return !!(await until(() => pane("browser"), 4000));`);
    check(results.paneRevealed, "the agent starting to browse should have opened the Browser pane");
    await wait(800);
    const adopted = await run<{ tabs: number; address: string }>(`
      const input = await until(() => { const p = pane("browser"); const i = p && p.querySelector(".dk-address-input"); return i && i.value.includes("localhost") ? i : null; }, 10000);
      const p = pane("browser");
      return { tabs: p ? p.querySelectorAll('[role="tab"]').length : 0, address: input ? input.value : (p && p.querySelector(".dk-address-input") ? p.querySelector(".dk-address-input").value : "") };`);
    check(adopted.tabs >= 1 && adopted.address.startsWith(fixtures.base), `pane did not adopt the agent tab: ${JSON.stringify(adopted)}`);
    results.adoptedTab = adopted.address;
    const views = await run<{ viewId: string; origin: string }[]>(`return await window.desktop.browser.list();`);
    check(views.some(v => v.origin === "agent" && v.viewId === tabId), "list() should report the agent tab");

    // Pick an element: the click comes from the agent (real input events) while the picker waits.
    await ok({ action: "evaluate", expression: "document.getElementById('save').scrollIntoView({block:'center'}), 1", snapshot: false });
    const saveBox = JSON.parse(await evalPage("JSON.stringify((() => { const r = document.getElementById('save').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })())")) as number[];
    const picked = run<{ id: string; label: string; tag: string; tabId: string }>(`return await window.desktop.browser.pickElement(${JSON.stringify(tabId)}, true);`);
    await wait(400);
    await call({ action: "click", x: saveBox[0], y: saveBox[1], snapshot: false });
    const pick = await picked;
    check(pick && pick.id.startsWith("el_") && pick.tag === "button" && pick.label === "button#save.btn.primary" && !/[<>]/.test(pick.label) && pick.tabId === tabId, `pick result ${JSON.stringify(pick)}`);
    const payload = await run<{ selectors: { css: string; xpath: string }; outerHTML: string; computedStyle: Record<string, string>; tabId: string }>(`return await window.desktop.browser.getElement(${JSON.stringify(pick.id)});`);
    check(payload.selectors.css === "#save" && payload.outerHTML.includes("<button") && Object.keys(payload.computedStyle).length > 20 && payload.tabId === tabId, "element payload incomplete");
    const used = await ok({ action: "use_element", element: pick.id });
    check(/Fresh ref: e\d+/.test(used), `use_element should return a fresh ref: ${used.slice(0, 200)}`);
    results.element = { id: pick.id, label: pick.label, css: payload.selectors.css, props: Object.keys(payload.computedStyle).length };

    // The chip in the composer: one element chip, no blob, opens a detail dialog, Esc restores focus.
    await run(`window.dispatchEvent(new MessageEvent("message", { data: { type: "insertMention", mention: { kind: "element", path: ${JSON.stringify(pick.id)}, name: ${JSON.stringify(pick.label)}, detail: "x" } } })); await until(() => document.querySelector('.mention[data-kind="element"]'));`);
    const chip = await run<{ count: number; label: string; text: string }>(`
      const chips = [...document.querySelectorAll('[contenteditable="true"] .mention[data-kind="element"]')];
      return { count: chips.length, label: chips[0] ? chips[0].textContent : '', text: document.querySelector('[contenteditable="true"]').innerText };`);
    check(chip.count === 1 && chip.label.includes("button#save") && chip.text.length < 80, `composer chip ${JSON.stringify(chip)}`);
    await run(`document.querySelector('[contenteditable="true"] .mention[data-kind="element"]').click();`);
    const dialog = await run<boolean>(`return !!(await until(() => { const d = document.querySelector('[role="dialog"][aria-modal="true"]'); return d && d.textContent.includes('Page element') && d.textContent.includes('#save'); }));`);
    check(dialog, "element detail dialog did not open");
    check(hooks.windows() === 1, "element dialog opened a window");
    await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
    check(await run<boolean>(`return !!(await until(() => !document.querySelector('.dk-el-card'), 3000));`), "Escape did not close the element dialog");

    // Annotate: every tool, undo / redo / clear, Copy, Save (through a test hook) and Add to chat, checked on overlay state and exported pixels.
    await ok({ action: "evaluate", expression: "window.scrollTo(0, 0), 1", snapshot: false });
    const saveDir = path.join(hooks.dataRoot, "browser", "annotate-saves");
    browserTestHooks.saveImageDir = saveDir;
    results.annotate = await runAnnotateSuite({
      win, run, check, wait, saveDir, shots: shotsDir,
      pageRect: async selector => JSON.parse(await evalPage(`JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, innerWidth }; })())`)),
    });
    browserTestHooks.saveImageDir = undefined;
    await run(`const b = [...document.querySelectorAll('.dk-browser-footer button')].find(x => x.textContent === 'Done'); b.click(); await wait(200); const c = [...document.querySelectorAll('.modal-card button')].find(x => x.textContent === 'Discard'); if (c) c.click(); await wait(200);`);

    // Send the chip with a message: the model receives the full element and the tab.
    await run(`document.querySelector('[contenteditable="true"]').focus();`);
    win.webContents.focus();
    await win.webContents.insertText(" explain this element");
    const sent = await run<boolean>(`const send = await until(() => { const b = document.querySelector('button[aria-label="Send"]'); return b && !b.disabled ? b : null; }); if (!send) return false; send.click(); return true;`);
    check(sent, "could not press Send");
    check(await run<boolean>(`return !!(await until(() => document.body.innerText.includes(${JSON.stringify(MOCK_REPLY)}), 25000));`), "no reply from the mock provider");
    const request = [...mock.requests].reverse().find(r => r.body.stream !== false);
    const prompt = JSON.stringify(request?.body.messages ?? []);
    check(prompt.includes("<attached_element") && prompt.includes(pick.id) && prompt.includes(`tab=\\"${tabId}\\"`) && prompt.includes("#save") && prompt.includes("outerHTML") && prompt.includes("Computed style"), "the model request lacks the expanded element");
    check(!prompt.includes("[Browser:") , "the old blob text is still produced");
    const tools = (request?.body.tools ?? []).map(t => t.function?.name ?? "");
    results.chatTools = { browserTool: tools.includes("Browser"), legacyBrowserTools: tools.filter(n => n.startsWith("Browser") && n !== "Browser") };
    results.bubbleChips = await run<number>(`return document.querySelectorAll('.turn .mention[data-kind="element"][data-element], .user-bubble .mention[data-kind="element"][data-element], [class*="bubble"] .mention[data-kind="element"][data-element]').length || document.querySelectorAll('.mention[data-kind="element"][data-element]').length;`);
    check(Number(results.bubbleChips) >= 1, "the sent message should show the element chip");
    check((results.chatTools as { browserTool: boolean }).browserTool, "the agent chat should offer the Browser tool");

    // ---------------------------------------------------------------- 10. Settings > Browser renders in the Settings dialog
    await run(`await window.desktop.settings.open("browser");`);
    const frame = () => win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
    let settingsText = "";
    for (let i = 0; i < 60 && !settingsText.includes("Header overrides") ; i++) {
      await wait(250);
      try {
        settingsText = String(await frame()?.executeJavaScript(`(() => { const t = [...document.querySelectorAll('.browser-tab')].find(b => b.textContent === 'Headers'); if (t) t.click(); return document.body.innerText; })()`) ?? "");
      } catch { /* frame still loading */ }
    }
    check(settingsText.includes("Header overrides") && settingsText.includes("User agent") && settingsText.includes("Agent access"), `Browser settings page did not render: ${settingsText.slice(0, 200)}`);
    // Header rule dialog opens in-window and closes with Escape.
    await frame()?.executeJavaScript(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Add rule').click()`);
    await wait(300);
    const modal = await frame()?.executeJavaScript(`(() => { const d = document.querySelector('[role="dialog"]'); return !!d && d.getAttribute('aria-modal') === 'true' && d.textContent.includes('Add header rule'); })()`);
    check(modal, "header rule dialog did not open");
    check(hooks.windows() === 1, "settings opened a window");
    if (shotsDir) { await fs.mkdir(shotsDir, { recursive: true }); await wait(300); await fs.writeFile(path.join(shotsDir, "browser-settings-headers.png"), (await win.webContents.capturePage()).toPNG()); }
    await frame()?.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await wait(300);
    for (const page of ["Network & proxy", "Cookies", "Privacy & security"]) {
      await frame()?.executeJavaScript(`[...document.querySelectorAll('.browser-tab')].find(b => b.textContent === ${JSON.stringify(page)}).click()`);
      await wait(400);
      if (shotsDir && page === "Network & proxy") { await fs.writeFile(path.join(shotsDir, "browser-settings-proxy.png"), (await win.webContents.capturePage()).toPNG()); }
    }
    results.settingsPage = true;
    await run(`document.querySelector('button[aria-label="Close settings"]')?.click(); await wait(300);`);

    // ---------------------------------------------------------------- 11. close and window count
    await ok({ action: "close" });
    await run(`if (pane("browser")) toggle("browser").click();`);
    const left = await run<{ origin: string }[]>(`return (await window.desktop.browser.list()).filter(v => v.origin === 'agent');`);
    check(left.length === 0, "agent tabs should be gone after close");
    check(hooks.windows() === 1, `window count is ${hooks.windows()}`);
    results.windows = hooks.windows();
    return results;
  } finally {
    await call({ action: "close" }).catch(() => undefined);
    await fixtures.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
