/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import fs from "node:fs/promises";
import * as fsSync from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { BrowserWindow } from "electron";
import { createZip } from "@opencursor/core/integrations/zipArchive";
import { LocalPluginManager } from "@opencursor/core/integrations/pluginManager";
import { mcpManager, type McpServerConfig } from "@opencursor/core/integrations/mcpClient";
import type { MockProvider } from "./smoke";

/**
 * Extensibility check in the real built app (isolated data root, mock provider, no folder open):
 * user-level rule/skill creation without a folder, skill zip upload (preview, cancel, install, zip-slip refusal),
 * the MCP add dialog with a live test against throwaway local servers, and the new built-in personas.
 * Only the Settings page and the chat window of this app are driven; nothing touches the real mouse or keyboard.
 */
export interface ExtensibilitySmokeHooks {
  dataRoot: string;
  shots?: string;
  windows(): number;
  messages: unknown[];
  /** The settings store: the mention scenario configures MCP servers through it (as the Settings page would). */
  features: { get(): { mcpServers: McpServerConfig[] }; set(patch: Record<string, unknown>): Promise<unknown> };
}

const FRAME_HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };
const btn = (text, scope = document) => [...scope.querySelectorAll('button')].find(b => b.textContent.trim() === text && !b.disabled);
const btnLike = (text, scope = document) => [...scope.querySelectorAll('button')].find(b => b.textContent.includes(text) && !b.disabled);
const setValue = (el, value) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); };
const dialog = () => document.querySelector('[role="dialog"]');`;

const SERVER_SOURCE = String.raw`
const fs = require('node:fs');
if (process.argv[2]) fs.writeFileSync(process.argv[2], String(process.pid));
const tools = [{ name: 'echo', description: 'Echo text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, annotations: { readOnlyHint: true } }];
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
let buf = '';
process.stdin.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    const reply = result => send({ jsonrpc: '2.0', id: msg.id, result });
    if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'smoke-fixture', version: '1.2.3' }, instructions: 'SMOKE-MCP-INSTRUCTIONS-5d1e' });
    else if (msg.method === 'tools/list') reply({ tools });
    else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] });
    else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  }
});
process.stderr.write('smoke fixture ready\n');
`;

export async function runExtensibilitySmoke(win: BrowserWindow, mock: MockProvider, hooks: ExtensibilitySmokeHooks): Promise<Record<string, unknown>> {
  const steps: string[] = [];
  // The smoke window starts hidden, and a hidden window freezes CSS animations: a dialog would be captured half faded in (translucent, with the
  // page showing through). Show it (without taking focus) so screenshots and the stacking checks see the real, settled UI.
  if (!win.isVisible()) win.showInactive();
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(`Extensibility smoke: ${message}`); };
  const until = async <T>(label: string, fn: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 15000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const value = await fn();
      if (value) return value as T;
      if (Date.now() - start > ms) throw new Error(`Extensibility smoke: timed out waiting for ${label}`);
      await wait(120);
    }
  };
  const exists = (target: string) => fs.access(target).then(() => true, () => false);
  const shot = async (name: string): Promise<void> => {
    if (!hooks.shots) return;
    await fs.mkdir(hooks.shots, { recursive: true });
    await win.webContents.capturePage(); win.webContents.invalidate(); await wait(500);
    await fs.writeFile(path.join(hooks.shots, `ext-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const frame = () => win.webContents.mainFrame.frames.find((item) => item.url.endsWith("settings.html"));
  const f = async <T>(body: string): Promise<T> => {
    const target = frame();
    if (!target) throw new Error("Extensibility smoke: the Settings frame is not open");
    try { return await target.executeJavaScript(`(async () => { ${FRAME_HELPERS}\n${body}\n})()`) as T; }
    catch (error) {
      const text = await target.executeJavaScript("document.body.innerText.slice(0, 600)").catch(() => "");
      throw new Error(`Extensibility smoke: frame script failed (${(error as Error).message}) at: ${body.trim().slice(0, 120)} | page: ${String(text).replace(/\s+/g, " ")}`);
    }
  };
  const chat = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); const until = async (fn, ms = 10000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };\n${body}\n})()`);
  // The needle can also be a navigation label of the General page, so a section counts as open only when `ready` (an expression run in the frame) holds too.
  const openSection = async (section: string, needle: string, ready = "true") => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await chat(`await window.desktop.settings.open(${JSON.stringify(section)}); await until(() => document.querySelector('[role="dialog"][aria-label="Settings"] iframe'));`);
      const ok = await until(`settings ${section}`, async () => {
        if (!frame()) return false;
        try { return (await f<string>("return document.body.innerText")).includes(needle) && !!(await f<unknown>(`return (${ready})`)); } catch { return false; }
      }, 6000).then(() => true, () => false);
      if (ok) return;
    }
    throw new Error(`Extensibility smoke: settings section ${section} did not open`);
  };
  const closeSettings = async () => {
    await chat(`const b = document.querySelector('button[aria-label="Close settings"]'); if (b) b.click(); await until(() => !document.querySelector('[role="dialog"][aria-label="Settings"]'), 4000);`);
  };
  const dismissViewer = () => chat(`const v = [...document.querySelectorAll('[role="dialog"]')].find(d => d.getAttribute('aria-label') !== 'Settings' && !d.closest('iframe')); if (v) { v.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await wait(300); }`);
  const contentDir = path.join(hooks.dataRoot, "content");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "opencursor-ext-smoke-"));
  const stray = path.join(path.dirname(hooks.dataRoot), "evil-from-zip.txt");

  check(process.env.OPENCURSOR_CONTENT_DIR === contentDir, `OPENCURSOR_CONTENT_DIR is ${process.env.OPENCURSOR_CONTENT_DIR}, expected ${contentDir}`);
  steps.push("content-dir");

  // 1. No folder: create a user skill and a user rule from Settings.
  await openSection("rules", "Rules & Skills", "document.querySelectorAll('.rss-section-head').length >= 2");
  const headline = await f<string>("return document.body.innerText");
  check(!/open a workspace first/i.test(headline), "an error about opening a workspace is shown");
  await f(`btnLike('New', document.querySelectorAll('.rss-section-head')[1]).click(); await until(dialog);`);
  const scopeInfo = await f<{ user: boolean; projectDisabled: boolean; modal: boolean }>(`const d = dialog(); const r = [...d.querySelectorAll('input[name="ni-scope"]')]; return { user: r[0].checked, projectDisabled: r[1].disabled, modal: d.getAttribute('aria-modal') === 'true' };`);
  check(scopeInfo.user && scopeInfo.projectDisabled && scopeInfo.modal, `new skill dialog scope state ${JSON.stringify(scopeInfo)}`);
  await shot("new-skill");
  await f(`setValue(dialog().querySelector('input[maxlength="120"]'), 'Smoke Skill'); setValue(dialog().querySelectorAll('input')[1] ?? dialog().querySelector('input[maxlength="1000"]'), 'Use for the smoke test'); btnLike('Create skill').click(); await until(() => !dialog(), 8000);`);
  const skillFile = path.join(contentDir, "skills", "smoke-skill", "SKILL.md");
  await until("skill file", () => exists(skillFile), 8000);
  check((await fs.readFile(skillFile, "utf8")).includes("name: smoke-skill"), "skill front matter has no name");
  steps.push("skill-created-no-folder");
  // The new skill opens in the in-window text viewer; close it again.
  await wait(500);
  await dismissViewer();
  await until("smoke-skill in the list", async () => (await f<string>("return document.body.innerText")).includes("smoke-skill"), 8000);

  await f(`btnLike('New', document.querySelectorAll('.rss-section-head')[0]).click(); await until(dialog);
    setValue(dialog().querySelector('input[maxlength="120"]'), 'smoke-rule'); btnLike('Create rule').click(); await until(() => !dialog(), 8000);`);
  const ruleFile = path.join(contentDir, "rules", "smoke-rule.md");
  await until("rule file", () => exists(ruleFile), 8000);
  const MARKER = "SMOKE-RULE-MARKER-7f3a";
  await wait(500);
  await dismissViewer();
  await fs.writeFile(ruleFile, `---\ndescription: smoke\nglobs: \nalwaysApply: true\n---\n\nAlways mention ${MARKER}.\n`);
  steps.push("rule-created-no-folder");
  check(hooks.windows() === 1, "an extra window opened while creating items");

  // 2. Upload a skill zip: preview, cancel (staging removed), install.
  const goodZip = createZip([
    { name: "zipped-skill/SKILL.md", data: Buffer.from("---\nname: zipped-skill\ndescription: Installed from a zip by the smoke test\n---\n# Zipped\n") },
    { name: "zipped-skill/scripts/run.sh", data: Buffer.from("echo hello\n") },
    { name: "__MACOSX/._junk", data: Buffer.from("x") },
  ]);
  const evilZip = createZip([
    { name: "SKILL.md", data: Buffer.from("---\nname: evil\ndescription: tries to escape\n---\n") },
    { name: "../../evil-from-zip.txt", data: Buffer.from("pwned") },
  ]);
  const upload = (bytes: Buffer, name: string) => f(`
    const input = document.querySelector('input[type="file"]');
    const bin = atob(${JSON.stringify(bytes.toString("base64"))}); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([arr], ${JSON.stringify(name)}, { type: 'application/zip' }));
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => dialog() || document.querySelector('.ext-notice'));`);
  await upload(goodZip, "pack.zip");
  const previewInfo = await f<{ text: string; modal: boolean }>(`const d = dialog(); return { text: d ? d.innerText : '', modal: !!d && d.getAttribute('aria-modal') === 'true' };`);
  check(previewInfo.modal && previewInfo.text.includes("zipped-skill") && previewInfo.text.includes("script"), `skill preview dialog missing: ${previewInfo.text.slice(0, 200)}`);
  await shot("skill-preview");
  const staging = path.join(contentDir, ".staging");
  check((await fs.readdir(staging).catch(() => [])).length === 1, "upload was not staged");
  await f(`dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !dialog(), 4000);`);
  await until("staging cleaned after cancel", async () => (await fs.readdir(staging).catch(() => [])).length === 0, 8000);
  steps.push("upload-cancel");
  await upload(goodZip, "pack.zip");
  await f(`btn('Install').click(); await until(() => !dialog(), 8000);`);
  const zippedSkill = path.join(contentDir, "skills", "zipped-skill", "SKILL.md");
  await until("installed zip skill", () => exists(zippedSkill), 8000);
  check(!(await exists(path.join(contentDir, "skills", "zipped-skill", "__MACOSX"))), "junk was installed");
  check(await exists(path.join(contentDir, "skills", "zipped-skill", "scripts", "run.sh")), "script file missing");
  check((await f<string>("return document.body.innerText")).includes("Installed 1 skill"), "no install confirmation shown");
  steps.push("upload-install");
  await upload(evilZip, "evil.zip");
  const evilText = await f<string>("return (dialog() ? dialog().innerText : '') + (document.querySelector('.ext-notice')?.innerText ?? '')");
  check(/Path traversal/.test(evilText), `zip-slip archive was not refused: ${evilText.slice(0, 200)}`);
  await shot("zip-slip");
  await f(`const d = dialog(); if (d) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !dialog(), 4000); }`);
  check(!(await exists(stray)) && !(await exists(path.join(contentDir, "evil-from-zip.txt"))) && !(await exists(path.join(contentDir, "skills", "evil-from-zip.txt"))) && !(await exists(path.join(contentDir, "skills", "evil"))), "the malicious zip wrote files");
  steps.push("zip-slip-refused");
  await closeSettings();

  // 3. A chat turn sees the user rule and both user skills.
  await chat(`document.querySelector('[contenteditable="true"]').focus();`);
  win.webContents.focus();
  await win.webContents.insertText("Use my skills please");
  await chat(`const send = await until(() => { const b = document.querySelector('button[aria-label="Send"]'); return b && !b.disabled ? b : null; }); send.click();`);
  const request = await until("a chat request", () => mock.requests.find((candidate) => candidate.body.stream !== false && JSON.stringify(candidate.body.messages ?? []).includes("Use my skills please")), 25000);
  const prompt = JSON.stringify(request.body.messages ?? []);
  check(prompt.includes(MARKER), "the user rule did not reach the prompt");
  check(prompt.includes("agent_skill fullPath") && prompt.includes(zippedSkill.replace(/\\/g, "\\\\")) , "the installed zip skill is not in the prompt");
  check(prompt.includes("smoke-skill"), "the created skill is not in the prompt");
  steps.push("model-sees-rule-and-skills");

  // 4. MCP: paste JSON, test a local stdio fixture, run a tool, close without leaking the process.
  const script = path.join(tmp, "server.cjs");
  const pidFile = path.join(tmp, "pid.txt");
  await fs.writeFile(script, SERVER_SOURCE);
  await openSection("mcp", "Tools & MCPs");
  await f(`btnLike('Add MCP Server').click(); await until(dialog);
    [...dialog().querySelectorAll('[role="tab"]')].find(t => t.textContent.includes('Paste')).click();`);
  const pasted = JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [script, pidFile], env: { ELECTRON_RUN_AS_NODE: "1" } } } });
  await f(`setValue(dialog().querySelector('.mcp-import textarea'), ${JSON.stringify(pasted)}); btnLike('Use in form').click(); await until(() => dialog().querySelector('#mcp-name').value === 'fixture');`);
  await f(`btn('Test connection').click(); await until(() => dialog().querySelector('.mcp-tool-head'), 20000);`);
  // The Test tab of the Add dialog: one layer, on top, fully opaque once its entrance animation is over (no dim backdrop doubling over the card).
  const settled = await f<{ layers: number; dialogs: number; opacity: string; overlayOpacity: string; bg: string; hit: boolean; running: number }>(`
    const d = dialog(); const o = d.parentElement;
    await until(() => getComputedStyle(d).opacity === '1' && getComputedStyle(o).opacity === '1', 4000);
    const r = d.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 40);
    const mine = document.getAnimations().filter(a => { const t = a.effect && a.effect.target; return t && (t === d || t === o) && a.playState === 'running'; });
    return { layers: document.querySelectorAll('[data-modal-layer]').length, dialogs: document.querySelectorAll('[role="dialog"]').length, opacity: getComputedStyle(d).opacity, overlayOpacity: getComputedStyle(o).opacity, bg: getComputedStyle(d).backgroundColor, hit: d.contains(e), running: mine.length };`);
  check(settled.layers === 1 && settled.dialogs === 1, `exactly one modal layer expected on the Test tab: ${JSON.stringify(settled)}`);
  check(settled.opacity === "1" && settled.overlayOpacity === "1" && settled.running === 0, `the Add dialog never settled (still animating or translucent): ${JSON.stringify(settled)}`);
  check(settled.hit && /^rgb\(/.test(settled.bg), `the Add dialog is not the opaque top layer: ${JSON.stringify(settled)}`);
  await shot("mcp-test");
  const tested = await f<{ text: string; log: string }>(`return { text: dialog().innerText, log: dialog().querySelector('[role="log"]').innerText };`);
  check(tested.text.includes("smoke-fixture 1.2.3") && tested.text.includes("echo"), `MCP test summary missing: ${tested.text.slice(0, 300)}`);
  check(tested.log.includes("smoke fixture ready"), "stderr of the fixture is not in the live log");
  await f(`dialog().querySelector('.mcp-tool-head').click(); await until(() => dialog().querySelector('.mcp-try input')); setValue(dialog().querySelector('.mcp-try input'), 'smoke'); await wait(150); btn('Run', dialog().querySelector('.mcp-try')).click(); await until(() => dialog().innerText.includes('echo:smoke'), 10000);`);
  steps.push("mcp-test-and-tool-call");
  const pid = Number(await fs.readFile(pidFile, "utf8"));
  check(pid > 0, "fixture pid file missing");
  await f(`btn('Cancel', dialog()).click(); await until(() => !dialog(), 4000);`);
  await until("fixture process to exit", async () => { try { process.kill(pid, 0); return false; } catch { return true; } }, 15000);
  steps.push("mcp-no-leaked-process");

  // Bad command: classified, not a hang.
  await f(`btnLike('Add MCP Server').click(); await until(dialog);
    setValue(dialog().querySelector('#mcp-name'), 'broken'); setValue(dialog().querySelector('#mcp-command'), 'definitely-not-a-real-command-xyz');
    btn('Test connection').click(); await until(() => dialog().querySelector('.mcp-failure'), 20000);`);
  const failure = await f<string>("return dialog().querySelector('.mcp-failure').innerText");
  check(/Command not found/i.test(failure), `bad command was not classified: ${failure.slice(0, 200)}`);
  await shot("mcp-failure");
  await f(`btn('Cancel', dialog()).click(); await until(() => !dialog(), 4000);`);

  // Remote path against a local HTTP fixture.
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const msg = JSON.parse(body || "{}");
      if (msg.id === undefined) { res.writeHead(202); res.end(); return; }
      const reply = (result: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
      if (msg.method === "initialize") reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "2.0.0" } });
      else if (msg.method === "tools/list") reply({ tools: [{ name: "ping", description: "p", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
      else reply({ content: [{ type: "text", text: "pong" }] });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    await f(`btnLike('Add MCP Server').click(); await until(dialog);
      setValue(dialog().querySelector('#mcp-name'), 'remote-fixture');
      [...dialog().querySelectorAll('[role="radio"]')].find(b => b.textContent.includes('Streamable')).click(); await until(() => dialog().querySelector('#mcp-url'));
      setValue(dialog().querySelector('#mcp-url'), ${JSON.stringify(url)});
      btn('Test connection').click(); await until(() => dialog().innerText.includes('http-fixture 2.0.0'), 20000);`);
    check((await f<string>("return dialog().querySelector('[role=\"log\"]').innerText")).includes("-> 200"), "http request log missing");
    steps.push("mcp-http");
    await f(`btn('Cancel', dialog()).click(); await until(() => !dialog(), 4000);`);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }

  // Legacy SSE transport against a hand-written SSE MCP server: GET /sse announces the POST endpoint, replies come back on the stream.
  const streams = new Set<http.ServerResponse>();
  const sseRequests: string[] = [];
  const sseServer = http.createServer((req, res) => {
    sseRequests.push(`${req.method} ${req.url}`);
    if (req.method === "GET" && req.url === "/sse") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write("event: endpoint\ndata: /messages?sessionId=smoke\n\n");
      streams.add(res); res.on("close", () => streams.delete(res));
      return;
    }
    if (req.method === "POST" && req.url?.startsWith("/messages")) {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.writeHead(202); res.end("Accepted");
        const msg = JSON.parse(body || "{}");
        if (msg.id === undefined) return;
        const result = msg.method === "initialize" ? { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "sse-fixture", version: "3.1.0" } }
          : msg.method === "tools/list" ? { tools: [{ name: "sse-ping", description: "p", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] }
          : { content: [{ type: "text", text: "pong" }] };
        for (const stream of streams) stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => sseServer.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(sseServer.address() as AddressInfo).port}/sse`;
    await f(`btnLike('Add MCP Server').click(); await until(dialog);
      setValue(dialog().querySelector('#mcp-name'), 'sse-fixture');
      [...dialog().querySelectorAll('[role="radio"]')].find(b => b.textContent.includes('SSE')).click(); await until(() => dialog().querySelector('#mcp-url'));
      setValue(dialog().querySelector('#mcp-url'), ${JSON.stringify(url)});
      btn('Test connection').click(); await until(() => dialog().innerText.includes('sse-fixture 3.1.0'), 20000);`);
    const sseText = await f<{ text: string; log: string }>(`return { text: dialog().innerText, log: dialog().querySelector('[role="log"]').innerText };`);
    check(sseText.text.includes("sse-ping") || /TOOLS\s*1/i.test(sseText.text), `SSE test summary lacks the tool: ${sseText.text.slice(0, 300)}`);
    check(sseRequests[0] === "GET /sse" && sseRequests.some((r) => r.startsWith("POST /messages?sessionId=smoke")), `SSE handshake was not GET /sse then POST /messages: ${sseRequests.join(", ")}`);
    steps.push("mcp-sse");
    await f(`btn('Cancel', dialog()).click(); await until(() => !dialog(), 4000);`);
  } finally { for (const stream of streams) stream.end(); sseServer.closeAllConnections(); await new Promise((resolve) => sseServer.close(resolve)); }

  // OAuth server that answers 401 with its metadata. Testing the connection must classify it as "sign in needed" and never open a browser or register a client.
  const oauthHits: string[] = [];
  const oauthServer = http.createServer((req, res) => {
    const origin = `http://127.0.0.1:${(oauthServer.address() as AddressInfo).port}`;
    oauthHits.push(`${req.method} ${req.url}`);
    const json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.url?.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (req.url?.startsWith("/.well-known/oauth-authorization-server")) return json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"] });
    req.resume();
    res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`, "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
  });
  await new Promise<void>((resolve) => oauthServer.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(oauthServer.address() as AddressInfo).port}/mcp`;
    await f(`btnLike('Add MCP Server').click(); await until(dialog);
      setValue(dialog().querySelector('#mcp-name'), 'oauth-fixture');
      [...dialog().querySelectorAll('[role="radio"]')].find(b => b.textContent.includes('Streamable')).click(); await until(() => dialog().querySelector('#mcp-url'));
      setValue(dialog().querySelector('#mcp-url'), ${JSON.stringify(url)});
      [...dialog().querySelectorAll('[role="radio"]')].find(b => b.textContent.trim() === 'OAuth').click(); await wait(150);
      btn('Test connection').click(); await until(() => dialog().querySelector('.mcp-failure'), 20000);`);
    const oauthFailure = await f<string>("return dialog().querySelector('.mcp-failure').innerText");
    check(/sign.?in|authori[sz]|login|OAuth/i.test(oauthFailure), `OAuth failure was not classified as needing sign-in: ${oauthFailure.slice(0, 300)}`);
    // The metadata walk (protected resource, authorization server, dynamic registration, PKCE) runs at Sign in and is covered against a fixture by core/integrations/mcpRemote.test.ts.
    check(oauthHits.length >= 1 && oauthHits.every((h) => h.startsWith("POST /mcp") || h.startsWith("GET /mcp")), `a Test run should only knock on the MCP endpoint: ${oauthHits.join(", ")}`);
    check(!oauthHits.some((h) => h.includes("/register") || h.includes("/authorize") || h.includes("/token")), `a test run must not register a client or authorize: ${oauthHits.join(", ")}`);
    await shot("mcp-oauth");
    steps.push("mcp-oauth-needs-signin");
    await f(`btn('Cancel', dialog()).click(); await until(() => !dialog(), 4000);`);
  } finally { oauthServer.closeAllConnections(); await new Promise((resolve) => oauthServer.close(resolve)); }
  await closeSettings();

  // 5. Personas: new built-ins exist in the Settings list and the chat persona list; hiding one removes it from the picker.
  const personasMessage = () => [...hooks.messages].reverse().find((m) => Array.isArray((m as { personas?: unknown[] })?.personas)) as { personas: { id: string }[] } | undefined;
  await until("persona list message", () => personasMessage());
  const ids = (personasMessage()?.personas ?? []).map((persona) => persona.id);
  check(ids.includes("ai-researcher") && ids.includes("developer"), `new personas missing from the chat list: ${ids.join(",")}`);
  await openSection("personas", "AI Researcher");
  await shot("personas");
  await f(`document.querySelector('button[aria-label="Hide Developer in the persona picker"]').click();`);
  await until("Developer to leave the chat persona list", () => !(personasMessage()?.personas ?? []).some((persona) => persona.id === "developer"), 10000);
  await f(`document.querySelector('button[aria-label="Show Developer in the persona picker"]').click();`);
  await until("Developer back in the chat persona list", () => (personasMessage()?.personas ?? []).some((persona) => persona.id === "developer"), 10000);
  steps.push("personas");
  await closeSettings();

  // 6. @ mentions of skills, plugins and MCP servers (SPEC7): menu, pills, what the model receives, the disabled-server confirmation and queueing.
  // Plugins live under OPENCURSOR_HOME, which a smoke run leaves at ~/.opencursor: point it into the throwaway root first.
  process.env.OPENCURSOR_HOME = path.join(hooks.dataRoot, "home");
  const MENTION_SKILL = "MENTION-SKILL-MARKER-91c2", MENTION_PLUGIN = "MENTION-PLUGIN-DESC-2b7c", MCP_INSTRUCTIONS = "SMOKE-MCP-INSTRUCTIONS-5d1e", MCP_SECRET = "mention-secret-9911";
  const mentionSkillDir = path.join(contentDir, "skills", "mention-skill");
  await fs.mkdir(path.join(mentionSkillDir, "scripts"), { recursive: true });
  await fs.writeFile(path.join(mentionSkillDir, "SKILL.md"), `---\nname: mention-skill\ndescription: Skill mentioned by the smoke test\n---\n# Mention skill\n${MENTION_SKILL}. Run scripts/run.sh.\n`);
  await fs.writeFile(path.join(mentionSkillDir, "scripts", "run.sh"), "echo mention\n");
  const pluginSource = path.join(tmp, "mention-plugin-src");
  await fs.mkdir(path.join(pluginSource, ".codex-plugin"), { recursive: true });
  await fs.mkdir(path.join(pluginSource, "skills", "helper"), { recursive: true });
  await fs.writeFile(path.join(pluginSource, ".codex-plugin", "plugin.json"), JSON.stringify({ name: "mention-plugin", displayName: "Mention Plugin", version: "1.0.0", description: MENTION_PLUGIN, skills: "skills" }));
  await fs.writeFile(path.join(pluginSource, "skills", "helper", "SKILL.md"), "---\nname: helper\ndescription: Plugin helper skill\n---\nPlugin helper body.\n");
  await new LocalPluginManager().install(pluginSource);
  check(await exists(path.join(hooks.dataRoot, "home", "plugins", "registry.json")), "the plugin fixture was not installed inside the throwaway data root");
  const mentionServer = (name: string, enabled: boolean) => ({ name, transport: "stdio" as const, command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1", MENTION_SECRET: MCP_SECRET }, enabled, description: "Mention fixture" });
  await hooks.features.set({ mcpServers: [mentionServer("mention-live", true), mentionServer("mention-off", false), mentionServer("mention-off2", false)] });
  await mcpManager.sync(hooks.features.get().mcpServers);
  await mcpManager.whenSettled(20000);
  await until("the live MCP fixture to connect", () => mcpManager.status().find((s) => s.name === "mention-live" && s.connected && s.instructions === MCP_INSTRUCTIONS));
  steps.push("mention-fixtures");

  const focusEditor = async () => { await chat(`const c = await until(() => document.querySelector('.composer .editor')); c.focus();`); win.webContents.focus(); };
  const popupNames = () => chat<string[]>(`return [...document.querySelectorAll('.mention-popup .mention-item .mi-name')].map(e => e.textContent);`);
  const pressEnter = () => chat(`document.querySelector('.composer .editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));`);
  const pillCount = () => chat<number>(`return document.querySelectorAll('.composer .editor .mention').length;`);
  const clearEditor = async () => {
    await chat(`const c = document.querySelector('.composer .editor'); c.focus(); document.execCommand('selectAll'); document.execCommand('delete'); await wait(200);`);
    await until("an empty composer", async () => (await pillCount()) === 0 && await chat<boolean>(`return (document.querySelector('.composer .editor').textContent || '').trim() === '' && !document.querySelector('.mention-popup');`), 5000);
  };
  const pick = async (typed: string, expected: string) => {
    const before = await pillCount();
    await win.webContents.insertText(typed);
    await until(`menu entry ${expected}`, async () => (await popupNames()).includes(expected));
    await pressEnter();
    await until(`pill for ${expected}`, async () => (await pillCount()) === before + 1);
  };
  const idle = () => until("the run to finish", () => chat<boolean>(`return !document.querySelector('button[aria-label="Stop"]');`), 40000);
  const press = (label: string) => chat<boolean>(`const b = await until(() => { const s = document.querySelector('button[aria-label="Send"], button[aria-label="Queue message"]'); return s && !s.disabled ? s : null; }); if (!b) return false; b.click(); return true;`).then((ok) => check(ok, `could not press Send (${label})`));
  const chatRequests = () => mock.requests.filter((candidate) => candidate.body.stream !== false);
  const requestWith = (needle: string) => chatRequests().find((candidate) => JSON.stringify(candidate.body.messages ?? []).includes(needle));
  await idle();

  // The @ menu: the three new categories, then grouped quick results with headers, a dimmed disabled server.
  await focusEditor();
  await win.webContents.insertText("@");
  const categories = await until("the @ menu", async () => { const rows = await chat<string[]>(`return [...document.querySelectorAll('.mention-popup .mention-item.cat .mi-name')].map(e => e.textContent);`); return rows.length ? rows : null; });
  check(JSON.stringify(categories.slice(0, 4)) === JSON.stringify(["Files & Folders", "Skills", "Plugins", "MCP Servers"]), `@ menu categories: ${categories.join(" | ")}`);
  await shot("mention-menu");
  await win.webContents.insertText("mention");
  const quick = await until("grouped quick results", async () => {
    const info = await chat<{ heads: string[]; items: string[]; disabled: string[] }>(`return { heads: [...document.querySelectorAll('.mention-popup .mention-group')].map(e => e.textContent.trim()), items: [...document.querySelectorAll('.mention-popup .mention-item:not(.cat) .mi-name')].map(e => e.textContent), disabled: [...document.querySelectorAll('.mention-popup .mention-item.is-disabled .mi-name')].map(e => e.textContent) };`);
    return info.heads.includes("MCP servers") ? info : null;
  });
  check(JSON.stringify(quick.heads) === JSON.stringify(["Skills", "Plugins", "MCP servers"]), `quick result groups: ${quick.heads.join(" | ")}`);
  check(quick.items.includes("mention-skill") && quick.items.includes("Mention Plugin") && quick.items.includes("mention-live") && quick.items.includes("mention-off"), `quick results: ${quick.items.join(" | ")}`);
  check(quick.disabled.includes("mention-off") && !quick.disabled.includes("mention-live"), `disabled marking: ${quick.disabled.join(" | ")}`);
  await shot("mention-quick");
  await clearEditor();
  await win.webContents.insertText("@mcp:");
  await until("the MCP category", async () => (await popupNames()).includes("mention-live"));
  const mcpRows = await chat<string[]>(`return [...document.querySelectorAll('.mention-popup .mention-item')].map(e => e.innerText.replace(/\\s+/g, ' ').trim());`);
  check(mcpRows.some((row) => /mention-live.*connected - 1 tool/.test(row)) && mcpRows.some((row) => /mention-off .*disabled/.test(row)), `MCP rows: ${mcpRows.join(" | ")}`);
  await shot("mention-mcp-category");
  await clearEditor();
  steps.push("mention-menu");

  // One message with a skill, a plugin and a live MCP server: pills, then the model receives all three expansions.
  await focusEditor();
  await win.webContents.insertText("Please use ");
  await pick("@skill:mention-skill", "mention-skill");
  await win.webContents.insertText("and ");
  await pick("@plugin:mention", "Mention Plugin");
  await win.webContents.insertText("and ");
  await pick("@mcp:mention-live", "mention-live");
  await win.webContents.insertText("now");
  const pills = await chat<string[]>(`return [...document.querySelectorAll('.composer .editor .mention')].map(e => e.dataset.kind + ':' + e.dataset.path);`);
  check(JSON.stringify(pills) === JSON.stringify(["skill:mention-skill", "plugin:mention-plugin", "mcp:mention-live"]), `composer pills: ${pills.join(", ")}`);
  await shot("mention-composed");
  await press("skill, plugin and MCP");
  const mentionRequest = await until("the request with the mentions", () => requestWith(MENTION_SKILL), 30000);
  const body = JSON.stringify(mentionRequest.body.messages ?? []);
  const has = (needle: string, label: string) => check(body.includes(needle), `the model request lacks ${label}`);
  has('<attached type=\\"skill\\" title=\\"mention-skill\\" content=\\"mention-skill\\" />', "the skill tag");
  has('<attached_skill name=\\"mention-skill\\" origin=\\"user\\"', "the skill block");
  has("scripts/", "the skill's file listing");
  has("Follow its instructions", "the skill instruction line");
  has('<attached_plugin id=\\"mention-plugin\\" name=\\"Mention Plugin\\" version=\\"1.0.0\\" enabled=\\"true\\">', "the plugin block");
  has(MENTION_PLUGIN, "the plugin description");
  has("mention-plugin:helper", "the plugin's skill");
  check(!body.includes("Plugin helper body."), "a plugin mention inlined a skill body");
  has('<attached_mcp_server name=\\"mention-live\\" status=\\"connected\\"', "the MCP block");
  has("mcp__mention-live__echo", "the MCP tool name");
  has("[read-only]", "the read-only hint");
  has(MCP_INSTRUCTIONS, "the MCP server instructions");
  check(!body.includes(MCP_SECRET) && !body.includes("ELECTRON_RUN_AS_NODE"), "an MCP environment value reached the model");
  check(hooks.messages.some((m) => (m as { type?: string }).type === "mentionCheckResult"), "the composer never asked the host about disabled servers");
  steps.push("mention-expanded-for-model");
  await idle();
  const bubble = await until("the sent message with its pills", async () => {
    const info = await chat<string[]>(`return [...document.querySelectorAll('.markdown-content .mention')].map(e => e.dataset.kind + ':' + e.textContent);`);
    return info.length >= 3 ? info : null;
  });
  check(["skill:mention-skill", "plugin:Mention Plugin", "mcp:mention-live"].every((pill) => bubble.includes(pill)), `bubble pills: ${bubble.join(", ")}`);
  await shot("mention-bubble");
  steps.push("mention-bubble");

  // A disabled server asks first; "Enable and send" persists the change and the server is live for that very request.
  await focusEditor();
  await win.webContents.insertText("Check ");
  await pick("@mcp:mention-off", "mention-off");
  await press("disabled MCP server");
  const consent = await until("the consent strip", () => chat<string>(`const s = document.querySelector('.mention-consent'); return s ? s.innerText.replace(/\\s+/g, ' ') : '';`), 10000);
  check(/mention-off is disabled/.test(consent) && /Enable and send/.test(consent) && /Send without it/.test(consent) && /Cancel/.test(consent), `consent strip: ${consent}`);
  check(!requestWith("Check <attached"), "a disabled server was sent before the user answered");
  await shot("mention-consent");
  await chat(`[...document.querySelectorAll('.mention-consent button')].find(b => b.textContent.trim() === 'Enable and send').click();`);
  const enabledRequest = await until("the request after enabling", () => requestWith("Check <attached"), 40000);
  const enabledBody = JSON.stringify(enabledRequest.body.messages ?? []);
  check(enabledBody.includes('<attached_mcp_server name=\\"mention-off\\" status=\\"connected\\"') && enabledBody.includes("mcp__mention-off__echo"), "the enabled server was not live in the request");
  check(hooks.features.get().mcpServers.find((s) => s.name === "mention-off")?.enabled === true, "enabling did not persist");
  check(!hooks.features.get().mcpServers.find((s) => s.name === "mention-off2")?.enabled, "another server was enabled too");
  steps.push("mention-enable-and-send");
  await idle();

  // A message queued behind a running turn never prompts; a disabled server is then sent as disabled and stays disabled.
  await focusEditor();
  await win.webContents.insertText("SLOW-LONG keep running");
  await press("slow run");
  await until("the run to start", () => chat<boolean>(`return !!document.querySelector('button[aria-label="Stop"]');`), 15000);
  const checksBefore = hooks.messages.filter((m) => (m as { type?: string }).type === "mentionCheckResult").length;
  await focusEditor();
  await win.webContents.insertText("Later ");
  await pick("@mcp:mention-off2", "mention-off2");
  await press("queued mention");
  const queueRow = await until("the queued row", () => chat<string>(`const q = document.querySelector('.queue-item'); return q ? q.innerText.replace(/\\s+/g, ' ') : '';`), 10000).catch(async (error: Error) => { await shot("mention-queue-debug"); throw new Error(`${error.message} | page: ${await chat<string>("return document.body.innerText.replace(/[ \\n]+/g, ' ').slice(-700)")}`); });
  check(queueRow.includes("@mention-off2"), `queue row text: ${queueRow}`);
  check(await chat<boolean>(`return !document.querySelector('.mention-consent');`), "a queued message showed the consent strip");
  check(hooks.messages.filter((m) => (m as { type?: string }).type === "mentionCheckResult").length === checksBefore, "a queued message asked the host about disabled servers");
  await shot("mention-queue");
  const queuedRequest = await until("the queued request", () => requestWith("Later <attached"), 60000);
  const queuedBody = JSON.stringify(queuedRequest.body.messages ?? []);
  check(queuedBody.includes('<attached_mcp_server name=\\"mention-off2\\" status=\\"disabled\\"'), "the queued request did not mark the server disabled");
  check(!hooks.features.get().mcpServers.find((s) => s.name === "mention-off2")?.enabled, "a queued message enabled a server");
  steps.push("mention-queued-never-prompts");
  await idle();

  check(hooks.windows() === 1, "an extra window opened");
  fsSync.rmSync(tmp, { recursive: true, force: true });
  return { steps, windows: hooks.windows(), contentDir };
}
