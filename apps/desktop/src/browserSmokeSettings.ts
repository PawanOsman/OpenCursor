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
import https from "node:https";
import net from "node:net";
import path from "node:path";
import type { BrowserWindow } from "electron";
import type { BrowserHost, BrowserResult } from "@opencursor/core/agent/browser/types";
import { getBrowserView } from "./browserApi";
import { SMOKE_CERT, SMOKE_KEY } from "./browserSmokeCert";

/**
 * Real-app checks of what Settings > Browser promises, run against loopback fixtures only: a cross-process iframe, downloads (block / ask /
 * auto), certificate policies against a self-signed HTTPS server, a proxy that demands credentials (wrong and right password, encrypted
 * secret on disk), site permission prompts and DNS overrides (applied at the next launch, so the second launch of the smoke checks them).
 */
export interface SettingsSmokeContext {
  host: BrowserHost;
  win: BrowserWindow;
  run<T>(body: string): Promise<T>;
  call(input: Record<string, unknown>): Promise<BrowserResult>;
  ok(input: Record<string, unknown>, label?: string): Promise<string>;
  fail(input: Record<string, unknown>): Promise<string>;
  check(ok: unknown, message: string): void;
  wait(ms: number): Promise<void>;
  dataRoot: string;
  tmp: string;
}

const REMOTE = `<!doctype html><html><head><meta charset="utf-8"><title>remote-frame</title></head><body>
<label>Remote name <input id="n"></label> <button id="b" onclick="document.getElementById('o').textContent='clicked:'+document.getElementById('n').value">Remote button</button>
<div id="o">none</div><div style="height:1400px"></div>
<button id="far" onclick="document.getElementById('o').textContent='far-clicked'">Far button</button></body></html>`;

interface Servers {
  /** http://localhost:<port> and http://127.0.0.1:<port> are different sites. */
  port: number; httpsPort: number; proxyPort: number;
  proxy: { challenged: number; authed: number; lastCreds: string };
  setProxyCredentials(user: string, pass: string): void;
  close(): Promise<void>;
}

async function startServers(): Promise<Servers> {
  const sockets = new Set<net.Socket>();
  const track = (server: net.Server) => { server.on("connection", s => { sockets.add(s); s.on("close", () => sockets.delete(s)); }); };
  let creds = "";
  const proxy = { challenged: 0, authed: 0, lastCreds: "" };
  const web = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const html = (body: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(body); };
    if (url === "/remote") return html(REMOTE);
    if (url === "/oopif") return html(`<!doctype html><html><head><title>oopif-host</title></head><body><h1>Host</h1><div style="height:90px">spacer</div><iframe id="x" title="remote" src="http://127.0.0.1:${(web.address() as net.AddressInfo).port}/remote" style="margin-left:40px;width:420px;height:220px;border:3px solid #888"></iframe></body></html>`);
    if (url === "/dl") return html(`<!doctype html><title>dl</title><a id="dl" href="/file.bin" download="file.bin">Get file</a>`);
    if (url === "/file.bin") { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="file.bin"' }); return void res.end("BINARY-CONTENT"); }
    if (url === "/perm") return html(`<!doctype html><title>perm</title><h1>perm</h1>`);
    html(`<!doctype html><title>dns-ok</title><h1>dns-ok</h1>`);
  });
  track(web);
  const secure = https.createServer({ key: SMOKE_KEY, cert: SMOKE_CERT }, (_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>secure</title><h1>secure-ok</h1>"); });
  track(secure);
  const proxyServer = http.createServer((req, res) => {
    const given = String(req.headers["proxy-authorization"] ?? "");
    const wanted = "Basic " + Buffer.from(creds).toString("base64");
    if (!creds || given !== wanted) {
      proxy.challenged++;
      res.writeHead(407, { "proxy-authenticate": 'Basic realm="smoke"', "content-type": "text/plain", connection: "close" });
      return void res.end("proxy auth required");
    }
    proxy.authed++; proxy.lastCreds = Buffer.from(given.slice(6), "base64").toString();
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Authed</title><h1>via-auth-proxy</h1>");
  });
  track(proxyServer);
  await Promise.all([new Promise<void>(r => web.listen(0, "127.0.0.1", r)), new Promise<void>(r => secure.listen(0, "127.0.0.1", r)), new Promise<void>(r => proxyServer.listen(0, "127.0.0.1", r))]);
  return {
    port: (web.address() as net.AddressInfo).port, httpsPort: (secure.address() as net.AddressInfo).port, proxyPort: (proxyServer.address() as net.AddressInfo).port,
    proxy, setProxyCredentials: (user, pass) => { creds = `${user}:${pass}`; },
    close: async () => { for (const s of sockets) s.destroy(); await Promise.all([new Promise(r => web.close(r)), new Promise(r => secure.close(r)), new Promise(r => proxyServer.close(r))]); },
  };
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

export async function runBrowserSettingsSuite(ctx: SettingsSmokeContext): Promise<Record<string, unknown>> {
  const { host, run, ok, fail, call, check, wait } = ctx;
  const servers = await startServers();
  const results: Record<string, unknown> = {};
  const update = (patch: Record<string, unknown>, proxyPassword?: string) => host.settings("update", { patch, ...(proxyPassword !== undefined ? { proxyPassword } : {}) });
  const reset = (section: string) => host.settings("reset", { section });
  const ref = (text: string, role: string, name: string): string => { const m = new RegExp(`${role} "${name}"[^\\n]*?\\[ref=([ef]\\d+)\\]`).exec(text); check(m, `no ${role} "${name}" in snapshot:\n${text.slice(0, 700)}`); return m![1]; };
  const evalText = async (expression: string, extra: Record<string, unknown> = {}): Promise<string> => (await ok({ action: "evaluate", expression, snapshot: false, ...extra })).split("\n").slice(1).join("\n").trim();
  /** Presses a button of the in-window question that mentions `contains`. */
  const answer = (contains: string, button: string) => run<boolean>(`
    const d = await until(() => [...document.querySelectorAll('.dk-prompt')].find(x => x.textContent.includes(${JSON.stringify(contains)})), 8000);
    if (!d) return false;
    const b = [...d.querySelectorAll('button')].find(x => x.textContent === ${JSON.stringify(button)});
    if (!b) return false; b.click(); await wait(150); return true;`);
  const paneNotice = () => run<string>(`const n = document.querySelector('.dk-browser-notice-text'); return n ? n.textContent : '';`);
  const untilNotice = async (needle: string): Promise<string> => { let text = ""; for (let i = 0; i < 40; i++) { text = await paneNotice(); if (text.includes(needle)) return text; await wait(100); } return text; };

  try {
    // ================================================================ cross-process iframe in the agent browser
    const top = `http://localhost:${servers.port}`;
    const snap = await ok({ action: "navigate", url: `${top}/oopif` });
    const tabId = /Tab id: (\S+)/.exec(snap)![1];
    const view = getBrowserView(tabId);
    check(view, "agent tab view not found");
    const targets = (await view!.view.webContents.debugger.sendCommand("Target.getTargets")) as { targetInfos: { type: string; url: string }[] };
    check(targets.targetInfos.some(t => t.type === "iframe" && t.url.includes("127.0.0.1")), `the cross-site iframe should live in its own process (CDP target): ${JSON.stringify(targets.targetInfos.map(t => [t.type, t.url]))}`);
    check(snap.includes("Remote button") && !snap.includes("content not accessible"), `cross-process iframe content missing from the snapshot:\n${snap.slice(0, 700)}`);
    await ok({ action: "fill", ref: ref(snap, "textbox", "Remote name"), value: "agent", snapshot: false });
    await ok({ action: "click", ref: ref(snap, "button", "Remote button"), snapshot: false });
    const remoteBtn = ref(snap, "button", "Remote button");
    check(await evalText("function(){ return this.ownerDocument.getElementById('o').textContent }", { ref: remoteBtn }) === "clicked:agent", "fill + click inside the cross-process iframe did not reach the page");
    // A button far below inside the frame: scrolled into view within the frame, then clicked at the right page coordinates.
    const again = await ok({ action: "snapshot" });
    await ok({ action: "click", ref: ref(again, "button", "Far button"), snapshot: false });
    check(await evalText("function(){ return this.ownerDocument.getElementById('o').textContent }", { ref: ref(again, "button", "Far button") }) === "far-clicked", "scrolling to and clicking a button deep inside the cross-process iframe failed");
    results.crossProcessIframe = true;

    // ================================================================ downloads: block / ask / auto
    const dlDir = path.join(ctx.tmp, "downloads");
    await fs.mkdir(dlDir, { recursive: true });
    const dlSnap = await ok({ action: "navigate", url: `${top}/dl` });
    const link = ref(dlSnap, "link", "Get file");
    await update({ downloads: { mode: "block", folder: dlDir } });
    await ok({ action: "click", ref: link, snapshot: false });
    check((await untilNotice("Downloads are blocked")).includes("Downloads are blocked"), "a blocked download should leave a notice in the Browser pane");
    check((await fs.readdir(dlDir)).length === 0 && ((await host.settings("downloads", {})) as { downloads: unknown[] }).downloads.length === 0, "block mode must not save or even record a file");
    await update({ downloads: { mode: "ask", folder: dlDir } });
    await ok({ action: "click", ref: link, snapshot: false });
    check(await answer("Download file.bin?", "Cancel"), "ask mode should show an in-window confirmation");
    await wait(500);
    check((await fs.readdir(dlDir)).length === 0, "cancelling the question must not save the file");
    await ok({ action: "click", ref: link, snapshot: false });
    check(await answer("Download file.bin?", "Download"), "ask mode second question");
    let saved: string[] = [];
    for (let i = 0; i < 40 && !saved.length; i++) { await wait(150); saved = await fs.readdir(dlDir); }
    check(saved.length === 1 && saved[0] === "file.bin" && (await fs.readFile(path.join(dlDir, "file.bin"), "utf8")) === "BINARY-CONTENT", `ask + Download should save file.bin with its content, got ${JSON.stringify(saved)} (records ${JSON.stringify(((await host.settings("downloads", {})) as { downloads: unknown[] }).downloads)})`);
    await update({ downloads: { mode: "auto", folder: dlDir } });
    await ok({ action: "click", ref: link, snapshot: false });
    for (let i = 0; i < 40 && (await fs.readdir(dlDir)).length < 2; i++) await wait(150);
    check((await fs.readdir(dlDir)).sort().join("|") === "file (1).bin|file.bin", `auto mode should save without asking and keep the first file: ${JSON.stringify(await fs.readdir(dlDir))}`);
    let list = ((await host.settings("downloads", {})) as { downloads: { state: string }[] }).downloads;
    for (let i = 0; i < 30 && list.filter(d => d.state === "completed").length < 2; i++) { await wait(100); list = ((await host.settings("downloads", {})) as { downloads: { state: string }[] }).downloads; }
    check(list.some(d => d.state === "cancelled") && list.filter(d => d.state === "completed").length === 2, `download records ${JSON.stringify(list.map(d => d.state))}`);
    await reset("downloads");
    results.downloads = { block: true, ask: true, auto: true };

    // ================================================================ certificate policies against a self-signed HTTPS server
    const secure = `https://127.0.0.1:${servers.httpsPort}/`;
    await update({ certificates: { policy: "block", allowHosts: [] } });
    check(/ERR_CERT|certificate|ERR_/i.test(await fail({ action: "navigate", url: secure, timeout: 8000 })), "policy block must refuse the self-signed certificate");
    await update({ certificates: { policy: "warn", allowHosts: [] } });
    check(/ERR_CERT|certificate|ERR_/i.test(await fail({ action: "navigate", url: `${secure}?warn`, timeout: 8000 })), "policy warn still blocks");
    check((await untilNotice("invalid certificate")).includes("invalid certificate"), "policy warn should note the blocked host in the pane");
    await update({ certificates: { policy: "block", allowHosts: ["127.0.0.1"] } });
    await ok({ action: "navigate", url: `${secure}?allowed`, timeout: 8000 });
    check((await ok({ action: "get_text" })).includes("secure-ok"), "a host on the allow list should load despite the certificate");
    await update({ certificates: { policy: "block", allowHosts: [] } });
    await host.settings("allowCertHost", { host: "localhost" });
    await ok({ action: "navigate", url: `https://localhost:${servers.httpsPort}/`, timeout: 8000 });
    check((await ok({ action: "get_text" })).includes("secure-ok"), "proceeding for one host (this run) should load it");
    await update({ certificates: { policy: "allowLocalhost", allowHosts: [] } });
    await ok({ action: "navigate", url: `https://127.0.0.1:${servers.httpsPort}/?loop`, timeout: 8000 });
    check((await ok({ action: "get_text" })).includes("secure-ok"), "the default policy should allow loopback hosts");
    await reset("certificates");
    results.certificates = { block: true, warn: true, allowHosts: true, proceedOnce: true, allowLocalhost: true };

    // ================================================================ site permission prompts
    await ok({ action: "navigate", url: `${top}/perm` });
    const askPerm = async (button: "Allow" | "Block"): Promise<string> => {
      const pending = evalText("Notification.requestPermission()");
      check(await answer("wants to use: notifications", button), `permission question for ${button} did not appear`);
      return pending;
    };
    await update({ site: { defaults: { permissions: { notifications: "ask" } } } });
    check(await askPerm("Block") === "denied", "answering Block should deny the page's request");
    check(await askPerm("Allow") === "granted", "answering Allow should grant the page's request");
    await update({ site: { defaults: { permissions: { notifications: "block" } } } });
    check(await evalText("Notification.requestPermission()") === "denied", "mode block denies without asking");
    await update({ site: { defaults: { permissions: { notifications: "block" } }, rules: [{ pattern: "localhost", permissions: { notifications: "allow" } }] } });
    check(await evalText("Notification.requestPermission()") === "granted", "a per-site rule should override the default");
    await reset("site");
    results.permissions = { ask: true, rule: true, block: true };

    // ================================================================ proxy that needs a login; the password is stored encrypted
    servers.setProxyCredentials("puser", "s3cret-pw");
    const proxyPatch = { proxy: { mode: "manual", http: { host: "127.0.0.1", port: servers.proxyPort }, bypass: [], username: "puser" } };
    await update(proxyPatch, "wrong-pw");
    const wrong = await call({ action: "navigate", url: "http://authproxied.test/?wrong", timeout: 15000 });
    check(wrong.failed || !wrong.output.includes("via-auth-proxy"), "wrong proxy credentials must not load the page");
    check(servers.proxy.authed === 0 && servers.proxy.challenged >= 1 && servers.proxy.challenged <= 6, `wrong password: challenged ${servers.proxy.challenged}, authed ${servers.proxy.authed} (retries must stop)`);
    await update({}, "s3cret-pw");
    await ok({ action: "navigate", url: "http://authproxied.test/?right", timeout: 15000 });
    check((await ok({ action: "get_text" })).includes("via-auth-proxy") && servers.proxy.authed >= 1 && servers.proxy.lastCreds === "puser:s3cret-pw", `proxy login: authed ${servers.proxy.authed} as ${servers.proxy.lastCreds}`);
    await wait(700);
    const secretFile = path.join(ctx.dataRoot, "browser", "secrets.bin");
    const settingsFile = await fs.readFile(path.join(ctx.dataRoot, "browser", "settings.json"), "utf8");
    const info = (await host.settings("get", {})) as { secretsPersistent: boolean; settings: { proxy: { hasPassword: boolean } } };
    check(info.secretsPersistent && info.settings.proxy.hasPassword, `OS encryption should be available in the smoke: ${JSON.stringify({ persistent: info.secretsPersistent })}`);
    check(await exists(secretFile) && !(await fs.readFile(secretFile)).includes("s3cret-pw") && !settingsFile.includes("s3cret-pw"), "the proxy password must be encrypted on disk and absent from settings.json");
    results.proxyAuth = { wrongStopped: true, rightLoads: true, encrypted: true, challenges: servers.proxy.challenged };

    // ================================================================ DNS overrides: written for the next launch (the second launch loads the page)
    // Leave the proxy configured (without being used) so the second launch proves the stored password still decrypts.
    await update({ proxy: { mode: "none" }, network: { dnsOverrides: [{ host: "dns-override.test", ip: "127.0.0.1" }] } });
    await wait(700);
    const startup = JSON.parse(await fs.readFile(path.join(ctx.dataRoot, "browser", "startup.json"), "utf8")) as { hostResolverRules: string };
    check(startup.hostResolverRules === "MAP dns-override.test 127.0.0.1", `startup switches ${JSON.stringify(startup)}`);
    results.dnsStartupFile = startup.hostResolverRules;
    return results;
  } finally {
    await servers.close();
  }
}

/** Second launch on the same data root: the DNS override and the stored (encrypted) proxy password must have survived the restart. */
export async function runBrowserSettingsPhase2(ctx: SettingsSmokeContext): Promise<Record<string, unknown>> {
  const { host, ok, check } = ctx;
  const servers = await startServers();
  try {
    const info = (await host.settings("get", {})) as { secretsPersistent: boolean; settings: { proxy: { hasPassword: boolean; username: string }; network: { dnsOverrides: { host: string }[] } } };
    check(info.secretsPersistent && info.settings.proxy.hasPassword && info.settings.proxy.username === "puser", `stored proxy login lost: ${JSON.stringify(info.settings.proxy)}`);
    check(info.settings.network.dnsOverrides.some(o => o.host === "dns-override.test"), "DNS override was not stored");
    // `dns-override.test` does not exist in DNS: only the host-resolver rule from the startup file can resolve it.
    await ok({ action: "navigate", url: `http://dns-override.test:${servers.port}/`, timeout: 10000 });
    check((await ok({ action: "get_text" })).includes("dns-ok"), "the DNS override was not applied after the restart");
    // The password was never supplied in this launch: the proxy only accepts it if the encrypted file decrypted.
    servers.setProxyCredentials("puser", "s3cret-pw");
    await host.settings("update", { patch: { proxy: { mode: "manual", http: { host: "127.0.0.1", port: servers.proxyPort }, bypass: [] } } });
    await ok({ action: "navigate", url: "http://authproxied.test/?after-restart", timeout: 15000 });
    check((await ok({ action: "get_text" })).includes("via-auth-proxy") && servers.proxy.lastCreds === "puser:s3cret-pw", `after a restart the stored password should still log in (authed ${servers.proxy.authed})`);
    await host.settings("update", { patch: { proxy: { mode: "none" }, network: { dnsOverrides: [] } }, proxyPassword: "" });
    await ok({ action: "close" });
    return { dnsAfterRestart: true, passwordAfterRestart: true };
  } finally {
    await servers.close();
  }
}
