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
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { BrowserWindow } from "electron";

/**
 * Remote / SSH check, driven through the real UI of the built app. The "SSH host" is a fake ssh executable
 * (core/remote/testSupport/fake-ssh.cjs) that runs commands in a local shell: nothing here touches the network,
 * a real key, ~/.ssh or any real host. Needs OPENCURSOR_SSH_BINARY / OPENCURSOR_SSH_CONFIG / FAKE_SSH_* (set by
 * scripts/ssh-smoke.cjs), an isolated OPENCURSOR_DATA_DIR and a scripted local model.
 */
export interface SshSmokeHooks {
  settings: { setProviderKey(id: string, key: string): Promise<unknown> };
  features: { set(patch: Record<string, unknown>): Promise<unknown> };
  dataRoot: string;
  remoteRoot: string;
  posixRoot: string;
  shots?: string;
  windows(): number;
}

type ToolCall = { name: string; args: Record<string, unknown> };
interface Scripted { baseUrl: string; requests: { messages: { role: string; content: unknown }[]; tools?: unknown[] }[]; script(calls: ToolCall[], final: string): void; close(): Promise<void> }

/** An OpenAI-compatible endpoint that answers each chat with the scripted tool calls (one per turn) and then a final text. */
function startScriptedProvider(): Promise<Scripted> {
  const requests: Scripted["requests"] = [];
  let queue: ToolCall[] = [];
  let final = "done";
  let counter = 0;
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(chunk as Buffer));
      request.on("end", () => {
        const url = request.url ?? "";
        if (request.method === "GET" && url.endsWith("/models")) { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] })); return; }
        if (request.method !== "POST" || !url.endsWith("/chat/completions")) { response.writeHead(404).end(); return; }
        let body: { stream?: boolean; messages?: { role: string; content: unknown }[]; tools?: unknown[] } = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* empty */ }
        const base = { id: `mock-${++counter}`, object: "chat.completion.chunk", created: 1, model: "mock-model" };
        if (body.stream === false) { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Remote smoke" }, finish_reason: "stop" }] })); return; }
        requests.push({ messages: body.messages ?? [], tools: body.tools });
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (value: unknown) => response.write(`data: ${JSON.stringify(value)}\n\n`);
        const next = queue.shift();
        if (next) {
          send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${counter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: null }] });
          send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } });
        } else {
          send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: final }, finish_reason: null }] });
          send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } });
        }
        response.end("data: [DONE]\n\n");
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ baseUrl: `http://127.0.0.1:${port}/v1`, requests, script: (calls, text) => { queue = [...calls]; final = text; }, close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) });
    });
  });
}

const CHAT_HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };
const clickText = async (text, scope = document) => { const b = await until(() => [...scope.querySelectorAll('button, [role="menuitem"], [role="option"]')].find(x => x.textContent.trim() === text && !x.disabled)); if (!b) return false; b.click(); return true; };`;

export async function runSshSmoke(win: BrowserWindow, hooks: SshSmokeHooks): Promise<Record<string, unknown>> {
  const steps: string[] = [];
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(`SSH smoke: ${message}`); };
  const until = async <T>(label: string, fn: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 20000): Promise<T> => {
    const start = Date.now();
    for (;;) { const value = await fn(); if (value) return value as T; if (Date.now() - start > ms) throw new Error(`SSH smoke: timed out waiting for ${label}`); await wait(120); }
  };
  const chat = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${CHAT_HELPERS}\n${body}\n})()`);
  const frame = () => win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
  const inFrame = async <T>(body: string): Promise<T> => {
    const target = frame();
    if (!target) throw new Error("SSH smoke: the Settings frame is not open");
    try { return await target.executeJavaScript(`(async () => { ${CHAT_HELPERS}\n${body}\n})()`) as T; }
    catch (error) { throw new Error(`SSH smoke: frame script failed (${(error as Error).message}) at ${body.trim().slice(0, 100)}`); }
  };
  const shot = async (name: string): Promise<void> => {
    if (!hooks.shots) return;
    await fs.mkdir(hooks.shots, { recursive: true });
    await win.webContents.capturePage(); win.webContents.invalidate(); await wait(400);
    await fs.writeFile(path.join(hooks.shots, `ssh-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const allowAll = { mode: "allow", allowlist: [], denylist: [] };

  const provider = await startScriptedProvider();
  try {
    await hooks.settings.setProviderKey("smoke-mock", "test-key");
    await hooks.features.set({
      providers: [{ id: "smoke-mock", name: "Smoke mock", kind: "openai", baseUrl: provider.baseUrl, hasKey: true, enabled: true }],
      approvalPolicy: { shell: allowAll, edits: allowAll, delete: allowAll, mcp: allowAll, web: allowAll, outside: { mode: "ask", allowlist: [], denylist: [] }, computer: { mode: "ask", allowlist: [], denylist: [] } },
    });

    // 1. The host list comes from the (fake) ssh config, including an Include'd file, and the binary is detected.
    const snapshot = await chat<{ config: { id: string; alias: string; hostName?: string }[]; binary: { version: string } | null }>("return await window.desktop.ssh.hosts();");
    check(snapshot.binary?.version.includes("OpenSSH_fake"), "the ssh binary override was not detected");
    check(["fakehost", "included"].every(alias => snapshot.config.some(h => h.alias === alias)), `config hosts missing: ${JSON.stringify(snapshot.config.map(h => h.alias))}`);
    steps.push("config-hosts");

    // 2. Settings > Remote / SSH shows them; Add host -> Test connection asks to trust the host key in-window.
    await chat("window.desktop.settings.open('ssh'); return true;");
    await until("the Settings frame", () => frame());
    await until("the SSH page", () => inFrame<boolean>("return !!(await until(() => document.querySelector('[aria-label=\"SSH config hosts\"]')));"));
    check(await inFrame<boolean>("return document.body.innerText.includes('fakehost') && document.body.innerText.includes('included');"), "config hosts are not listed in Settings");
    await shot("settings-page");
    check(await inFrame<boolean>("return await clickText('Add host');"), "no Add host button");
    await inFrame(`const set = (label, value) => { const el = document.querySelector('[aria-label="' + label + '"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); };
      await until(() => document.querySelector('[aria-label="Alias"]'));
      set('Alias', 'smokebox'); set('Host name or IP', 'smoke.example'); set('User', 'smoker'); set('Default remote folder', ${JSON.stringify(hooks.posixRoot)}); return true;`);
    check((await inFrame<string>("return document.querySelector('[aria-label=\"Equivalent ssh command\"]').textContent;")).includes("-o HostName=smoke.example"), "the command preview did not follow the fields");
    await inFrame("return await clickText('Test connection');");
    // The host-key question appears inside the Settings dialog (a main-window prompt would sit under it); never a new window.
    const trustShown = await until("the host-key question", () => inFrame<boolean>("return !!(await until(() => [...document.querySelectorAll('[role=\"dialog\"], .host-prompt, [data-host-prompt]')].some(d => /Trust the host key/.test(d.textContent)) || null, 500));").catch(() => false), 30000);
    check(trustShown, "no host-key confirmation was shown");
    check(hooks.windows() === 1, `extra window opened during the host-key question (${hooks.windows()})`);
    await shot("trust-host-key");
    await inFrame("return await clickText('Trust and connect');");
    await until("the test to finish", () => inFrame<boolean>("return document.body.innerText.includes('Connected') && !document.body.innerText.includes('Testing the connection');"), 40000);
    const log = await inFrame<string>("return document.querySelector('.ssh-log')?.textContent || '';");
    check(log.includes("Connection established"), "the live log did not show ssh output");
    // The verdict must be visible without scrolling the dialog body: a summary next to the Test button and the result card.
    const visible = await inFrame<{ summary: string; summaryInView: boolean; cardInView: boolean | null }>(`
      const inView = (el) => { if (!el) return null; const body = el.closest('.modal-body'); const r = el.getBoundingClientRect(), b = body.getBoundingClientRect(); return r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; };
      const summary = document.querySelector('.ssh-test-summary');
      return { summary: summary ? summary.textContent : '', summaryInView: !!inView(summary), cardInView: inView(document.querySelector('.ssh-test .computer-note')) };`);
    check(/^Connected/.test(visible.summary), `no test verdict next to the Test button: ${JSON.stringify(visible)}`);
    check(visible.summaryInView && visible.cardInView, `the test result is not visible inside the dialog: ${JSON.stringify(visible)}`);
    await shot("test-result");
    await inFrame("return await clickText('Save');");
    await until("the saved host", () => inFrame<boolean>("return !!([...document.querySelectorAll('tr')].find(r => r.textContent.includes('smokebox')));"));
    const hostsFile = path.join(hooks.dataRoot, "ssh", "hosts.json");
    const saved = JSON.parse(await fs.readFile(hostsFile, "utf8")) as { hosts: { id: string; alias: string; user: string; defaultFolder: string }[] };
    check(saved.hosts.length === 1 && saved.hosts[0].alias === "smokebox" && saved.hosts[0].user === "smoker", "hosts.json was not written to the data dir");
    check(hooks.windows() === 1, "extra window after saving a host");
    steps.push("settings-add-test-save");
    await chat(`const b = document.querySelector('button[aria-label="Close settings"]'); if (b) b.click(); return true;`);
    await until("Settings closed", () => !frame());

    // 3. Open a folder on the host: folder browser -> remote session, chip, sidebar group.
    const hostId = saved.hosts[0].id;
    await chat(`const pill = await until(() => document.querySelector('.dk-env-pill')); pill.click(); await wait(200); return true;`);
    check(await chat<boolean>("return await clickText('Remote (SSH)');"), "no Remote (SSH) submenu in the environment menu");
    check(await chat<boolean>("return await clickText('smokebox');"), "the saved host is not listed in the Remote submenu");
    // Choosing a host must NOT open the folder browser: the chat switches to the host with no folder chosen.
    await until("the remote chip", () => chat<boolean>("const c = document.querySelector('.dk-remote-chip'); return !!c && c.dataset.status === 'connected';"), 30000);
    check(await chat<boolean>("return !document.querySelector('[data-remote-browser]');"), "selecting a host opened the folder browser");
    const homeState = await chat<{ env: string; folder: string; titleFolder: string }>("await wait(300); const pills = [...document.querySelectorAll('.dk-env-pill')]; return { env: pills[0]?.innerText.trim(), folder: pills[1]?.innerText.trim(), titleFolder: document.querySelector('.dk-folder-name')?.innerText.trim() };");
    check(homeState.env.includes("smokebox"), `the environment pill should name the host: ${JSON.stringify(homeState)}`);
    check(homeState.folder === "No folder" || homeState.titleFolder === "No folder", `the folder pill should say No folder: ${JSON.stringify(homeState)}`);
    check(hooks.windows() === 1, "extra window after selecting the host");
    await shot("host-no-folder");
    const homeListing = await chat<{ entries: unknown[] }>(`return await window.desktop.fs.list({ root: ${JSON.stringify(`ssh://${encodeURIComponent(hostId)}/~`)} });`);
    check(Array.isArray(homeListing.entries), "the host's home directory could not be listed for the no-folder chat");
    steps.push("host-without-folder");
    // The mouse side buttons (Windows app-command) reach the renderer's nav listener when no browser pane is under the pointer.
    await chat("window.__navSteps = []; window.addEventListener('dk-nav-step', e => window.__navSteps.push(e.data)); return true;");
    for (const command of ["browser-backward", "browser-forward"]) win.emit("app-command", { preventDefault() { /* the real event is cancelable */ } } as never, command);
    await new Promise(resolve => setTimeout(resolve, 300));
    check(JSON.stringify(await chat<number[]>("return window.__navSteps;")) === "[-1,1]", "the side-button app-command was not relayed to the app history");
    steps.push("mouse-nav-buttons");
    // The folder pill then offers the host's folder browser.
    await chat(`const pill = await until(() => document.querySelectorAll('.dk-env-pill')[1]); pill.click(); await wait(200); return true;`);
    check(await chat<boolean>("return await clickText('Browse folders on smokebox…');"), "the folder pill has no Browse folders entry for the host");
    await until("the folder browser", () => chat<boolean>("return !!document.querySelector('[data-remote-browser]');"));
    await until("the browser listing", () => chat<boolean>("return !!document.querySelector('.dk-remote-list') && document.body.innerText.includes('Open this folder');"), 30000);
    await shot("folder-browser");
    check((await chat<string>("return document.querySelector('[aria-label=\"Remote path\"]').value;")) === hooks.posixRoot, "the browser did not start in the host's default folder");
    check(await chat<boolean>("return await clickText('Open this folder');"), "no Open button");
    await until("the remote chip", () => chat<boolean>("const c = document.querySelector('.dk-remote-chip'); return !!c && c.dataset.status === 'connected';"), 30000).catch(async (error) => { throw new Error(`${(error as Error).message}; alert: ${await chat<string>("return (document.querySelector('[role=alertdialog]') || document.body).innerText.slice(0, 300);")}`); });
    check(hooks.windows() === 1, "extra window after opening the remote folder");
    steps.push("remote-folder-session");
    await shot("remote-session");

    // 4. The Files and Changes data of the pane come from the host.
    const rootRef = `ssh://${encodeURIComponent(hostId)}/${hooks.posixRoot.replace(/^\//, "").split("/").map(encodeURIComponent).join("/")}`;
    await fs.writeFile(path.join(hooks.remoteRoot, "hello.txt"), "hello from the host\n");
    const listing = await chat<{ entries: { name: string }[] }>(`return await window.desktop.fs.list({ root: ${JSON.stringify(rootRef)} });`);
    check(listing.entries.some(e => e.name === "hello.txt"), "the Files data did not come from the host");
    const read = await chat<{ text: string }>(`return await window.desktop.fs.read({ root: ${JSON.stringify(rootRef)}, path: 'hello.txt' });`);
    check(read.text === "hello from the host\n", "reading a remote file failed");
    const bound = await chat<{ workspace?: string }>("return await window.desktop.state();");
    check(!bound.workspace || !bound.workspace.startsWith("ssh://"), "the host must stay bound to a local folder");
    steps.push("files-pane-data");

    // 5. The agent works on the host: Read, Write, StrReplace, Grep and Shell run there; an outside write asks.
    const outside = path.join(hooks.remoteRoot, "..", "outside-target.txt");
    provider.script([
      { name: "Read", args: { path: "hello.txt" } },
      { name: "Write", args: { path: "written/by-agent.txt", contents: "agent was here\n" } },
      { name: "StrReplace", args: { path: "written/by-agent.txt", old_string: "was here", new_string: "edited this" } },
      { name: "Grep", args: { pattern: "edited", output_mode: "content" } },
      { name: "Shell", args: { command: "pwd && echo shell-on-the-host && uname -s", block_until_ms: 20000 } },
    ], "All remote tools finished.");
    await chat(`const c = await until(() => document.querySelector('[contenteditable="true"]')); c.focus(); return true;`);
    win.webContents.focus();
    await win.webContents.insertText("Please work on the remote project");
    await chat(`const b = await until(() => { const s = document.querySelector('button[aria-label="Send"]'); return s && !s.disabled ? s : null; }); b.click(); return true;`);
    await until("the run to finish", async () => provider.requests.length >= 6 && await chat<boolean>("return !document.querySelector('button[aria-label=\"Stop\"]');"), 120000);
    const written = await fs.readFile(path.join(hooks.remoteRoot, "written", "by-agent.txt"), "utf8").catch(() => "");
    const digest = () => JSON.stringify((provider.requests[provider.requests.length - 1]?.messages ?? []).filter(m => m.role === "tool").map(m => String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 300))).slice(0, 2500);
    check(written === "agent edited this\n", `the agent's edit did not land on the host: ${JSON.stringify(written)} requests=${provider.requests.length} tools=${digest()}`);
    const results = JSON.stringify(provider.requests[provider.requests.length - 1].messages);
    check(results.includes("hello from the host"), "Read did not return the remote file");
    check(results.includes("shell-on-the-host"), "Shell output from the host is missing");
    check(provider.requests[0].messages.some(m => m.role === "system" && JSON.stringify(m.content).includes("remote_workspace")), "the system prompt does not describe the remote workspace");
    check(!(await fs.stat(path.join(hooks.dataRoot, "..", "written")).then(() => true, () => false)), "a remote write leaked onto the local disk");
    steps.push("agent-tools-on-host");

    // 6. Writes outside the remote folder still need approval (same policy as local).
    provider.script([{ name: "Write", args: { path: "/tmp/ssh-smoke-outside.txt", contents: "x" } }], "should not be reached");
    await chat(`const c = await until(() => document.querySelector('[contenteditable="true"]')); c.focus(); return true;`);
    await win.webContents.insertText("Write outside the project");
    await chat(`const b = await until(() => { const s = document.querySelector('button[aria-label="Send"]'); return s && !s.disabled ? s : null; }); b.click(); return true;`);
    const approvalShown = await until("an approval request", () => chat<boolean>("return /allow|approve|always|decline|deny/i.test([...document.querySelectorAll('button')].map(b => b.textContent).join(' ')) && !!document.querySelector('button[aria-label=\"Stop\"]');"), 30000);
    check(approvalShown, "an outside write did not ask for approval");
    await chat(`const s = document.querySelector('button[aria-label="Stop"]'); if (s) s.click(); return true;`);
    await wait(800);
    void outside;
    steps.push("outside-write-asks");

    // 7. Terminal pane: a real pty running ssh -tt to the host.
    const terminal = await chat<{ id: string; title: string; profile: string }>(`return await window.desktop.terminal.create({ root: ${JSON.stringify(rootRef)}, cols: 80, rows: 24 });`);
    // The pty spawns the (fake) ssh -tt with the remote folder and the host's alias; the fake has no tty, so only the spawn is checked.
    check(terminal.title === "smoker@smokebox" && terminal.profile.startsWith("ssh:"), `unexpected terminal info: ${JSON.stringify(terminal)}`);
    const readCalls = async () => (await fs.readFile(path.join(hooks.dataRoot, "..", "state", "calls.jsonl"), "utf8")).trim().split(String.fromCharCode(10)).map(line => JSON.parse(line.trim()) as { argv: string[]; command?: string });
    const tty = await until("the ssh -tt call", async () => (await readCalls()).find(call => call.argv.includes("-tt")), 20000).catch(() => undefined);
    check(tty && tty.argv.includes("smokebox") && !!tty.command && tty.command.includes(hooks.posixRoot) && tty.command.includes("exec"), `the terminal did not start ssh -tt in the remote folder: ${JSON.stringify(tty)}`);
    // Typing works: keystrokes go through the pty to the (fake) ssh session, whose shell executes them and answers.
    const attachBuffer = (id: string) => chat<string>(`return (await window.desktop.terminal.attach({ id: ${JSON.stringify(id)}, cols: 80, rows: 24 })).buffer;`);
    await wait(1500);
    await chat(`window.desktop.terminal.write(${JSON.stringify(terminal.id)}, "echo typed-$((6*7))-on-host" + String.fromCharCode(13)); return true;`);
    const typed = await until("typed output from the remote terminal", async () => { const b = await attachBuffer(terminal.id); return /typed-42-on-host/.test(b) ? b : undefined; }, 30000).catch(async (error) => { throw new Error(`${(error as Error).message}; buffer=${JSON.stringify((await attachBuffer(terminal.id)).slice(-400))}`); });
    check(typed.includes("fake-ssh tty session"), "the remote terminal banner is missing");
    await chat(`await window.desktop.terminal.kill(${JSON.stringify(terminal.id)}); return true;`);
    steps.push("remote-terminal");

    // 7b. Host terminal (no folder): a shell in the host's home directory, not tied to a session or folder.
    const hostTerminal = await chat<{ id: string; title: string; profile: string }>(`return await window.desktop.terminal.create({ hostId: ${JSON.stringify(hostId)}, cols: 80, rows: 24 });`);
    check(hostTerminal.title === "smoker@smokebox" && hostTerminal.profile === `ssh:${hostId}`, `unexpected host terminal info: ${JSON.stringify(hostTerminal)}`);
    const homeCall = await until("the host-terminal ssh call", async () => (await readCalls()).find(call => call.argv.includes("-tt") && !!call.command && call.command.includes("cd 2>/dev/null")), 20000).catch(() => undefined);
    check(homeCall && !homeCall.command!.includes(hooks.posixRoot), `the host terminal should start in $HOME, not the project: ${JSON.stringify(homeCall)}`);
    await wait(1500);
    await chat(`window.desktop.terminal.write(${JSON.stringify(hostTerminal.id)}, "echo home-$((20+22))-shell" + String.fromCharCode(13)); return true;`);
    await until("typed output from the host terminal", async () => /home-42-shell/.test(await attachBuffer(hostTerminal.id)), 30000);
    const rejected = await chat<string>(`return await window.desktop.terminal.create({ hostId: 'saved:00000000-0000-4000-8000-0000000000aa', cols: 80, rows: 24 }).then(() => 'created', e => String(e.message));`);
    check(/NOT_FOUND|no longer configured/.test(rejected), `a host terminal for an unknown host must be refused: ${rejected}`);
    await chat(`await window.desktop.terminal.kill(${JSON.stringify(hostTerminal.id)}); return true;`);
    steps.push("host-terminal-no-folder");

    // 7b-ui. The same through the real menu: environment pill > Remote (SSH) > Host terminal (no folder) > host. No folder is picked.
    const countBefore = await chat<number>("return (await window.desktop.terminal.list()).length;");
    // The environment pills only show on an empty chat: start a new one first (Ctrl+Shift+O).
    await chat('document.querySelector("[data-dk=menu]").click(); await wait(200); return true;');
    check(await chat<boolean>("return await clickText('File');"), "no File submenu in the application menu");
    check(await chat<boolean>("const b = await until(() => [...document.querySelectorAll('[role=menuitem]')].find(x => x.textContent.trim().startsWith('New chat') && !x.textContent.includes('folder'))); if (!b) return false; b.click(); return true;"), "no New chat entry in the application menu");
    await chat('await wait(400); return true;');
    await chat('const pill = await until(() => document.querySelector(".dk-env-pill")); pill.click(); await wait(200); return true;');
    check(await chat<boolean>("return await clickText('Remote (SSH)');"), "no Remote (SSH) submenu in the environment menu (host terminal)");
    check(await chat<boolean>("return await clickText('Host terminal (no folder)');"), "no Host terminal (no folder) submenu");
    await shot("host-terminal-menu");
    const picked = await chat<boolean>('await wait(200); const menus = [...document.querySelectorAll("[role=menu]")]; const last = menus[menus.length - 1]; const item = last && [...last.querySelectorAll("[role=menuitem]")].find(x => x.textContent.trim() === "smokebox"); if (!item) return false; item.click(); return true;');
    check(picked, "the host is not listed in the Host terminal submenu");
    const uiTerminal = await until("the terminal opened from the menu", () => chat<{ id: string; hostId?: string; title: string } | undefined>(`return (await window.desktop.terminal.list()).find(t => t.hostId === ${JSON.stringify(hostId)});`), 30000);
    check(uiTerminal.title === "smoker@smokebox", `unexpected menu terminal: ${JSON.stringify(uiTerminal)}`);
    check((await chat<number>("return (await window.desktop.terminal.list()).length;")) === countBefore + 1, "the menu did not create exactly one terminal");
    await until("the host terminal tab in the pane", () => chat<boolean>("return document.body.innerText.includes('smoker@smokebox');"), 15000);
    await shot("host-terminal-pane");
    await chat(`await window.desktop.terminal.kill(${JSON.stringify(uiTerminal.id)}); return true;`);
    steps.push("host-terminal-menu-ui");

    // 7c. Locate host: a workspace of a host that no longer exists is refused until it is re-linked to another host.
    const ghost = "saved:00000000-0000-4000-8000-0000000000bb";
    const ghostRef = `ssh://${encodeURIComponent(ghost)}/${hooks.posixRoot.slice(1).split("/").map(encodeURIComponent).join("/")}`;
    const before = await chat<string>(`return await window.desktop.fs.list({ root: ${JSON.stringify(ghostRef)} }).then(() => 'ok', e => String(e.message));`);
    check(/NOT_FOUND|no longer configured/.test(before), `an unknown host must be refused before Locate: ${before}`);
    const refusedRelink = await chat<string>(`return await window.desktop.ssh.relink(${JSON.stringify(hostId)}, 'cfg:fakehost').then(() => 'relinked', e => String(e.message));`);
    check(refusedRelink !== "relinked", "a live host id must not be re-linkable");
    const links = await chat<Record<string, string>>(`return await window.desktop.ssh.relink(${JSON.stringify(ghost)}, ${JSON.stringify(hostId)});`);
    check(links[ghost] === hostId, `relink did not record the mapping: ${JSON.stringify(links)}`);
    const afterLink = await chat<{ entries: { name: string }[] }>(`return await window.desktop.fs.list({ root: ${JSON.stringify(ghostRef)} });`);
    check(afterLink.entries.some(e => e.name === "hello.txt"), "the re-linked workspace does not list the host's files");
    const stored = JSON.parse(await fs.readFile(path.join(hooks.dataRoot, "ssh", "relink.json"), "utf8")) as { links: Record<string, string> };
    check(stored.links[ghost] === hostId, "relink.json was not written to the data dir");
    steps.push("locate-host-relink");

    // 8. Connection drop: the chip degrades and tools report it; recovery works.
    await fs.writeFile(path.join(hooks.dataRoot, "..", "state", "drop"), "1");
    const failedStatus = await chat<string>(`const r = await window.desktop.fs.list({ root: ${JSON.stringify(rootRef)} }).then(() => 'ok', e => String(e.message)); return r;`);
    check(/SSH_|lost|reconnect|closed/i.test(failedStatus), `a dropped connection was not reported: ${failedStatus}`);
    await until("a degraded chip", () => chat<boolean>("const c = document.querySelector('.dk-remote-chip'); return !!c && c.dataset.status !== 'connected';"), 15000);
    await shot("dropped");
    await fs.unlink(path.join(hooks.dataRoot, "..", "state", "drop"));
    await until("the chip to recover", () => chat<boolean>("const c = document.querySelector('.dk-remote-chip'); return !!c && c.dataset.status === 'connected';"), 40000);
    steps.push("drop-and-reconnect");

    // 9. Local sessions are unaffected and the host stayed bound to its own folder.
    check(hooks.windows() === 1, "window count changed");
    steps.push("one-window");
    return { steps, requests: provider.requests.length, windows: hooks.windows() };
  } finally {
    await provider.close();
  }
}
