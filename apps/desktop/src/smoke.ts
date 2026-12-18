/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Desktop smoke test of the pane IPC and the dock UI (run by `--smoke-test`).
import { BrowserWindow, webContents } from "electron";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { getComputerHost } from "@opencursor/core/agent/computer/registry";
import { getWorkspaceRoot, hasWorkspaceFolder } from "@opencursor/core/context/workspaceUtils";

const PANES = ["files", "changes", "terminal", "browser", "tasks"] as const;
const HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(100); } };
const code = e => /\\[([A-Z_]+)\\]/.exec(String(e && e.message))?.[1] ?? "none";
const toggle = id => document.querySelector('button[data-dk-toggle="' + id + '"]');
const pane = id => document.querySelector('section.dk-pane[data-pane="' + id + '"]');`;

export interface SmokeServer { url: string; close(): Promise<void> }
export function startSmokeServer(): Promise<SmokeServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>OC Smoke</title><h1>OpenCursor smoke page</h1>");
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) });
    });
  });
}

/** The renderer-side expression the layout check evaluates (shell selectors, see SPEC 9.3). */
export const LAYOUT_EXPRESSION = `!!document.querySelector('.dk-chrome') && !!document.querySelector('.dk-titlebar') && !!document.querySelector('.dk-sidebar') && !!document.querySelector('.dk-workbench') && !document.querySelector('.dk-inspector') && !document.querySelector('.chat-header')`;

export interface SmokeResult { panes: Record<typeof PANES[number], boolean>; terminal: string; fs: boolean; git: boolean; browser: boolean; shortcut: boolean }

export async function runDesktopSmoke(win: BrowserWindow, screenshots: string | undefined): Promise<SmokeResult> {
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const shot = async (name: string) => { if (screenshots) { await fs.mkdir(screenshots, { recursive: true }); await fs.writeFile(path.join(screenshots, name), (await win.webContents.capturePage()).toPNG()); } };

  // 1. Files: pane + confined fs IPC.
  const files = await run<{ pane: boolean; entries: number; readOk: boolean; traversal: string }>(`
    toggle("files").click();
    const item = await until(() => document.querySelector('section.dk-pane[data-pane="files"] [role="treeitem"]'));
    const list = await window.desktop.fs.list({ path: "" });
    const pkg = await window.desktop.fs.read({ path: "package.json" });
    let traversal = "none"; try { await window.desktop.fs.read({ path: "../x" }); } catch (e) { traversal = code(e); }
    toggle("files").click();
    return { pane: !!item, entries: list.entries.length, readOk: pkg.text.length > 0, traversal };`);
  if (!files.pane || !files.entries || !files.readOk || files.traversal !== "BAD_PATH") throw new Error(`Desktop files smoke failed: ${JSON.stringify(files)}`);

  // 2. Git + Changes pane.
  const git = await run<{ repo: boolean; pane: boolean }>(`
    const status = await window.desktop.git.status({});
    toggle("changes").click();
    const el = await until(() => pane("changes"));
    toggle("changes").click();
    return { repo: typeof status.repo === "boolean", pane: !!el };`);
  if (!git.repo || !git.pane) throw new Error(`Desktop git smoke failed: ${JSON.stringify(git)}`);

  // 3. Terminal: a real PTY round trip (skipped when the runtime cannot be loaded, e.g. offline).
  const terminal = await run<{ skipped?: boolean; echoed?: boolean; xterm?: boolean; killed?: boolean }>(`
    let info;
    try { info = await window.desktop.terminal.create({ cols: 80, rows: 24 }); }
    catch (e) { if (code(e) === "RUNTIME_UNAVAILABLE") return { skipped: true }; throw e; }
    let out = "";
    const off = window.desktop.terminal.onData(ev => { if (ev.id === info.id) out += ev.data; });
    window.desktop.terminal.write(info.id, "echo OC_SMOKE_42\\r");
    const plain = () => out.replace(/\\u001b\\][^\\u0007]*\\u0007/g, "").replace(/\\u001b\\[[0-9;?]*[A-Za-z]/g, "");
    const echoed = await until(() => /(^|[\\r\\n])OC_SMOKE_42/.test(plain()), 12000);
    off();
    await window.desktop.terminal.kill(info.id);
    const left = (await window.desktop.terminal.list()).some(t => t.id === info.id);
    toggle("terminal").click();
    const xterm = await until(() => document.querySelector('section.dk-pane[data-pane="terminal"] .xterm'), 12000);
    return { echoed: !!echoed, xterm: !!xterm, killed: !left };`);
  if (!terminal.skipped && (!terminal.echoed || !terminal.xterm || !terminal.killed)) throw new Error(`Desktop terminal smoke failed: ${JSON.stringify(terminal)}`);
  if (!terminal.skipped) { await run(`toggle("files").click(); await until(() => pane("files")); await wait(600);`); await shot("panes.png"); await run(`toggle("files").click();`); }
  await run(`if (pane("terminal")) toggle("terminal").click();`);

  // 4. Browser: native view loads a local page and refuses non-web URLs.
  const server = await startSmokeServer();
  let browser: { loaded: boolean; codes: string[] };
  try {
    browser = await run(`
      const events = []; const off = window.desktop.browser.onEvent(e => events.push(e));
      await window.desktop.browser.create({ viewId: "smoke", url: ${JSON.stringify(server.url)} });
      const loaded = await until(() => events.find(e => e.type === "state" && e.viewId === "smoke" && !e.loading && e.title === "OC Smoke"), 12000);
      const codes = [];
      for (const url of ["javascript:alert(1)", "file:///C:/"]) { try { await window.desktop.browser.navigate("smoke", url); codes.push("none"); } catch (e) { codes.push(code(e)); } }
      await window.desktop.browser.destroy("smoke"); off();
      return { loaded: !!loaded, codes };`);
  } finally { await server.close(); }
  if (!browser.loaded || browser.codes.some(c => c !== "BLOCKED_URL")) throw new Error(`Desktop browser smoke failed: ${JSON.stringify(browser)}`);

  // 5. Every toggle mounts and unmounts its pane; Ctrl+\ closes the focused pane.
  const panes = await run<Record<string, boolean>>(`
    const out = {};
    for (const id of ${JSON.stringify(PANES)}) {
      const button = toggle(id);
      if (!button) { out[id] = false; continue; }
      let ok = true;
      for (let i = 0; i < 2; i++) {
        button.click();
        const mounted = await until(() => pane(id));
        ok = ok && !!mounted && toggle(id).getAttribute("aria-pressed") === "true";
        button.click();
        const gone = await until(() => !pane(id), 4000);
        ok = ok && !!gone && toggle(id).getAttribute("aria-pressed") === "false";
      }
      out[id] = ok;
    }
    return out;`);
  for (const id of PANES) if (!panes[id]) throw new Error(`Desktop pane toggle smoke failed: ${JSON.stringify(panes)}`);
  const shortcut = await run<boolean>(`
    toggle("tasks").click();
    const el = await until(() => pane("tasks"));
    if (!el) return false;
    (el.querySelector("button, input, [tabindex]") || el).focus();
    (document.activeElement || el).dispatchEvent(new KeyboardEvent("keydown", { key: "\\\\", code: "Backslash", ctrlKey: true, bubbles: true, cancelable: true }));
    const closed = await until(() => !pane("tasks"), 3000);
    if (!closed) toggle("tasks").click();
    return !!closed;`);
  if (!shortcut) throw new Error("Desktop Ctrl+\\ smoke failed");
  await run(`toggle("browser").click(); await until(() => pane("browser")); await wait(600);`);
  await shot("browser.png");
  await run(`if (pane("browser")) toggle("browser").click();`);

  return { panes: panes as SmokeResult["panes"], terminal: terminal.skipped ? "skipped (runtime unavailable)" : "ok", fs: true, git: true, browser: true, shortcut };
}

export interface SettingsSmokeResult { settings: boolean; modal: boolean }

/** The settings dialog: opens from the gear, Ctrl+, and the desktop API; one window only; Esc restores focus. */
/**
 * Run a script in a frame that may be going away (the settings frame is removed when its dialog closes). Electron never answers a
 * call into a frame disposed mid-call, so a poll must not wait on it: no answer within `ms` rejects, which pollers read as "not yet".
 */
function inFrame<T = unknown>(frame: { executeJavaScript(code: string): Promise<unknown> } | undefined, code: string, ms = 2000): Promise<T | undefined> {
  if (!frame) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The frame did not answer")), ms);
    frame.executeJavaScript(code).then(value => { clearTimeout(timer); resolve(value as T); }, error => { clearTimeout(timer); reject(error); });
  });
}

export async function runSettingsSmoke(win: BrowserWindow, screenshots: string | undefined): Promise<SettingsSmokeResult> {
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const dialog = `'[role="dialog"][aria-label="Settings"]'`;
  const frameText = async (): Promise<string> => {
    const frame = win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
    if (!frame) return "";
    try { return String(await inFrame(frame, "document.body.innerText")); } catch { return ""; }
  };
  const waitFrame = async (needle: string): Promise<string> => {
    for (let waited = 0; waited < 15000; waited += 200) {
      const text = await frameText();
      if (text.includes(needle)) return text;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`Settings dialog never showed "${needle}": ${(await frameText()).slice(0, 200)}`);
  };
  const settingsFrame = () => win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
  const closed = () => run<boolean>(`return !!(await until(() => !document.querySelector(${dialog}), 4000));`);

  // 1. Gear button opens the dialog in the same window.
  const opened = await run<boolean>(`document.querySelector('[data-dk="settings"]').click(); return !!(await until(() => document.querySelector(${dialog} + ' iframe')));`);
  if (!opened) throw new Error("Settings dialog did not open from the gear button");
  const text = await waitFrame("Providers");
  if (/VS Code|Keyboard Shortcuts|Editor Settings/.test(text)) throw new Error("Desktop settings still show VS Code-only options");
  if (!text.includes("Computer use")) throw new Error("Desktop settings are missing the Computer use section");
  if (BrowserWindow.getAllWindows().length !== 1) throw new Error("Settings opened an extra window");
  // The frame must not be able to reach the privileged chat window: no parent.document, no parent.desktop (different origin).
  const probe = await settingsFrame()?.executeJavaScript(`(() => { let doc = false, api = false; try { doc = !!window.parent.document.body; } catch (e) {} try { api = typeof window.parent.desktop !== "undefined"; } catch (e) {} return { doc, api, origin: location.origin, desktop: typeof window.desktop }; })()`) as { doc: boolean; api: boolean; origin: string; desktop: string } | undefined;
  if (!probe || probe.doc || probe.api || probe.desktop !== "undefined" || probe.origin.startsWith("file:")) throw new Error(`Settings frame is not isolated from the chat window: ${JSON.stringify(probe)}`);
  const aria = await run<boolean>(`const d = document.querySelector(${dialog}); return d.getAttribute("aria-modal") === "true" && !!d.closest(".modal-overlay");`);
  if (!aria) throw new Error("Settings dialog is not a modal dialog");
  if (screenshots) { await fs.mkdir(screenshots, { recursive: true }); await new Promise(resolve => setTimeout(resolve, 400)); await fs.writeFile(path.join(screenshots, "settings.png"), (await win.webContents.capturePage()).toPNG()); }

  // 2. Escape closes it and focus returns to the gear (the window must own OS focus for that, e.g. when another app was in front).
  win.focus(); await new Promise(resolve => setTimeout(resolve, 150));
  await run(`document.querySelector(${dialog}).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
  if (!await closed()) throw new Error("Escape did not close the settings dialog");
  const focused = await run<boolean>(`return !!(await until(() => document.activeElement && document.activeElement.matches('[data-dk="settings"]'), 2000));`);
  if (!focused) throw new Error("Focus did not return to the settings button");

  // 3. Ctrl+, reopens it.
  await run(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", ctrlKey: true, bubbles: true, cancelable: true }));`);
  await run(`await until(() => document.querySelector(${dialog} + ' iframe'));`);
  await waitFrame("Providers");
  await run(`document.querySelector('button[aria-label="Close settings"]').click();`);
  if (!await closed()) throw new Error("The close button did not close the settings dialog");

  // 4. The desktop API opens a given section.
  await run(`await window.desktop.settings.open("providers");`);
  await run(`await until(() => document.querySelector(${dialog} + ' iframe'));`);
  await waitFrame("Providers");
  // Escape pressed inside the settings page itself (focus in the frame) closes the dialog too.
  await settingsFrame()?.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  if (!await closed()) throw new Error("Escape inside the settings frame did not close the reopened settings dialog");
  if (BrowserWindow.getAllWindows().length !== 1) throw new Error("Settings opened an extra window");

  // 5. Save shows its progress ("Saving…" then "Saved") and then the dialog closes by itself.
  await run(`await window.desktop.settings.open("general");`);
  await run(`await until(() => document.querySelector(${dialog} + ' iframe'));`);
  await waitFrame("Defaults for new chats");
  const buttonText = async (): Promise<string> => { try { return String(await inFrame(settingsFrame(), `document.querySelector("button.btn-save")?.textContent?.trim() ?? ""`, 500) ?? ""); } catch { return ""; } };
  await settingsFrame()?.executeJavaScript(`document.querySelector("button.btn-save").click()`);
  const seen: string[] = [];
  for (let waited = 0; waited < 6000; waited += 40) {
    const text = await buttonText();
    if (text && seen[seen.length - 1] !== text) seen.push(text);
    if (text.includes("Saved") && screenshots && !seen.includes("shot")) { seen.push("shot"); await fs.mkdir(screenshots, { recursive: true }); await fs.writeFile(path.join(screenshots, "settings-saved.png"), (await win.webContents.capturePage()).toPNG()); }
    if (!await win.webContents.executeJavaScript(`!!document.querySelector(${dialog})`)) break;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  if (!seen.some(item => item.includes("Saved"))) throw new Error(`Save never showed "Saved": ${seen.join(" > ")}`);
  if (!await closed()) throw new Error("The settings dialog did not close after Save");
  return { settings: true, modal: true };
}

export interface PromptSmokeHooks {
  /** Same entry points the core uses (vscode.window.*), plus the quit confirmation request. */
  input(): Promise<string | undefined>;
  /** An input box the Settings page caused (it belongs inside the Settings dialog). */
  settingsInput(): Promise<string | undefined>;
  /** A confirmation whose message and detail are far taller than the window. */
  longConfirm(): Promise<unknown>;
  pick(): Promise<unknown>;
  view(): Promise<unknown>;
  quitConfirm(): Promise<unknown>;
}
export interface PromptSmokeResult { windows: number; mainInput: string; mainPick: boolean; viewer: boolean; settingsInput: string; chatOverSettings: boolean; longConfirm: boolean; quitConfirm: boolean; pageDialogs: boolean; devtools: boolean }

/**
 * No extra windows: in-window prompts in the main window (input, pick, viewer, quit confirmation), a prompt routed into
 * the Settings dialog while it is open, and docked DevTools. The window count must stay at the allowed one throughout.
 */
export async function runPromptSmoke(win: BrowserWindow, hooks: PromptSmokeHooks, screenshots: string | undefined): Promise<PromptSmokeResult> {
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const windows = () => BrowserWindow.getAllWindows().length;
  const assertOne = (what: string) => { if (windows() !== 1) throw new Error(`${what} opened an extra window (${windows()} windows)`); };
  const promptDialog = `'[data-host-prompt] [role="dialog"]'`;
  const settingsDialog = `'[role="dialog"][aria-label="Settings"]'`;
  /** The dialog is what the user sees at its centre (not hidden under another overlay) and its buttons are inside the window. */
  const onTop = (selector = promptDialog) => run<boolean>(`const d = document.querySelector(${selector}); if (!d) return false; const r = d.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 60)); return !!e && !!e.closest('[data-host-prompt]');`);
  const shot = async (name: string) => { if (screenshots) { await fs.mkdir(screenshots, { recursive: true }); await new Promise(resolve => setTimeout(resolve, 300)); await fs.writeFile(path.join(screenshots, name), (await win.webContents.capturePage()).toPNG()); } };

  // 1. An input box asked while Settings is closed appears in the main window.
  const input = hooks.input();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' input[type="text"]')));`)) throw new Error("The main-window input prompt did not appear");
  assertOne("An input prompt");
  const modal = await run<boolean>(`const d = document.querySelector(${promptDialog}); return d.getAttribute("aria-modal") === "true" && document.activeElement === d.querySelector("input");`);
  if (!modal) throw new Error("The main-window input prompt is not a focused modal dialog");
  await shot("prompt-input.png");
  await run(`const input = document.querySelector(${promptDialog} + ' input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "smoke-rule"); input.dispatchEvent(new Event("input", { bubbles: true })); [...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "OK").click();`);
  const mainInput = await input;
  if (mainInput !== "smoke-rule") throw new Error(`The input prompt answered ${JSON.stringify(mainInput)}`);
  if (await run<boolean>(`return !!(await until(() => !document.querySelector(${promptDialog}), 3000)) === false;`)) throw new Error("The input prompt stayed open after OK");

  // 2. A pick list: choose the second item.
  const pick = hooks.pick();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' input[type="radio"]')));`)) throw new Error("The main-window pick prompt did not appear");
  assertOne("A pick prompt");
  await run(`document.querySelectorAll(${promptDialog} + ' input[type="radio"]')[1].click(); [...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "OK").click();`);
  const picked = await pick as { label?: string } | undefined;
  const mainPick = picked?.label === "second";
  if (!mainPick) throw new Error(`The pick prompt answered ${JSON.stringify(picked)}`);

  // 3. The text viewer is a dialog, not a window.
  const view = hooks.view();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' .dk-viewer-code')));`)) throw new Error("The in-window text viewer did not appear");
  assertOne("The text viewer");
  if (!await onTop()) throw new Error("The text viewer is hidden under another layer");
  const viewer = await run<boolean>(`const d = document.querySelector(${promptDialog}); return d.querySelector("h2").textContent.length > 0 && d.querySelector(".dk-viewer-code").textContent.includes("viewer smoke line") && !!d.querySelector(".dk-viewer-gutter");`);
  if (!viewer) throw new Error("The text viewer did not show the document");
  await shot("prompt-viewer.png");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
  await view;
  if (!await run<boolean>(`return !!(await until(() => !document.querySelector(${promptDialog})));`)) throw new Error("Escape did not close the text viewer");

  // 4. The quit confirmation is an in-window dialog; Cancel keeps the app running.
  const quit = hooks.quitConfirm();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' .btn-ghost.dk-danger')));`)) throw new Error("The quit confirmation did not appear in the window");
  assertOne("The quit confirmation");
  await run(`[...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "Cancel").click();`);
  const quitConfirm = (await quit) === undefined;
  if (!quitConfirm) throw new Error("Cancel did not dismiss the quit confirmation");

  // 4b. A confirmation with a very long detail scrolls inside the card; its buttons stay inside the window and can be clicked.
  const longConfirm = hooks.longConfirm();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' .dk-prompt-body')));`)) throw new Error("The long confirmation did not appear");
  const longOk = await run<boolean>(`const body = document.querySelector(${promptDialog} + ' .dk-prompt-body'); const ok = [...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === 'Allow and run'); const r = ok.getBoundingClientRect(); return body.scrollHeight > body.clientHeight && r.bottom <= innerHeight && r.top >= 0 && getComputedStyle(body.querySelector('.dk-prompt-hint')).whiteSpace === 'pre-wrap'; `);
  if (!longOk) throw new Error("A long confirmation does not scroll inside the card, or its buttons are outside the window");
  if (!await onTop()) throw new Error("The long confirmation is hidden under another layer");
  await run(`[...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === 'Allow and run').click();`);
  if ((await longConfirm) !== "Allow and run") throw new Error("The long confirmation's button could not be clicked");

  // 5. While Settings is open, a question the Settings page caused is asked inside the Settings page, not in the main window.
  await run(`document.querySelector('[data-dk="settings"]').click(); await until(() => document.querySelector(${settingsDialog} + ' iframe'));`);
  const frame = () => win.webContents.mainFrame.frames.find(item => item.url.endsWith("settings.html"));
  for (let waited = 0; waited < 15000; waited += 200) {
    try { if (String(await inFrame(frame(), "document.body.innerText")).includes("Providers")) break; } catch { /* still loading */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const inSettings = hooks.settingsInput();
  let seen = false;
  for (let waited = 0; waited < 8000 && !seen; waited += 100) {
    try { seen = !!await inFrame(frame(), `!!document.querySelector('[role="dialog"].host-prompt input')`); } catch { /* retry */ }
    if (!seen) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!seen) throw new Error("The Settings page did not show the question");
  if (await run<boolean>(`return !!document.querySelector(${promptDialog});`)) throw new Error("A question asked while Settings is open also appeared in the main window");
  assertOne("A Settings prompt");
  await shot("prompt-settings.png");
  await frame()?.executeJavaScript(`(() => { const input = document.querySelector('[role="dialog"].host-prompt input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "from-settings"); input.dispatchEvent(new Event("input", { bubbles: true })); [...document.querySelectorAll('[role="dialog"].host-prompt button')].find(b => b.textContent.trim() === "OK").click(); })()`);
  const settingsInput = await inSettings;
  if (settingsInput !== "from-settings") throw new Error(`The Settings prompt answered ${JSON.stringify(settingsInput)}`);
  // A question the chat raises while Settings is open is shown in the main window, above Settings (not hidden inside it).
  const chatQuestion = hooks.input();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' input[type="text"]')));`)) throw new Error("A chat question raised while Settings is open did not appear in the main window");
  await run(`await wait(300);`);
  const chatOverSettings = await onTop() && await run<boolean>(`return !!document.activeElement && !!document.activeElement.closest('[data-host-prompt]');`);
  if (!chatOverSettings) throw new Error("A chat question raised while Settings is open is hidden under Settings or lost the keyboard");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
  if ((await chatQuestion) !== undefined) throw new Error("Escape did not dismiss the chat question");
  if (!await run<boolean>(`return !!document.querySelector(${settingsDialog});`)) throw new Error("Escape in the chat question also closed Settings");
  // The viewer opens above the Settings dialog and takes the keyboard.
  const viewOverSettings = hooks.view();
  if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog} + ' .dk-viewer-code')));`)) throw new Error("The text viewer did not open over the Settings dialog");
  if (!await onTop()) throw new Error("The text viewer is hidden under the Settings dialog");
  const focusInViewer = await run<boolean>(`await wait(300); return !!document.activeElement && !!document.activeElement.closest('[data-host-prompt]');`);
  if (!focusInViewer) throw new Error("The Settings dialog took the keyboard from the viewer");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
  await viewOverSettings;
  if (!await run<boolean>(`return !!document.querySelector(${settingsDialog});`)) throw new Error("Escape in the viewer also closed the Settings dialog");
  await run(`document.querySelector('button[aria-label="Close settings"]').click(); await until(() => !document.querySelector(${settingsDialog}), 4000);`);
  assertOne("Closing Settings");

  // 5b. alert/confirm/prompt of a page in the browser pane are in-window dialogs, never an OS message box.
  const page = await startSmokeServer();
  let pageDialogs = false;
  let opened = false, devtools = false;
  try {
    await run(`await window.desktop.browser.create({ viewId: "smoke-dialogs", url: ${JSON.stringify(page.url)} });`);
    let pane: Electron.WebContents | undefined;
    for (let waited = 0; waited < 10000 && !pane; waited += 100) {
      pane = webContents.getAllWebContents().find(item => item.getURL().startsWith(page.url) && !item.isLoading());
      if (!pane) await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!pane) throw new Error("The browser pane page did not load");
    const confirmed = pane.executeJavaScript("confirm('Smoke page confirm?')");
    if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog})));`)) throw new Error("A page confirm() did not open an in-window dialog");
    assertOne("A page confirm()");
    const text = await run<string>(`return document.querySelector(${promptDialog}).textContent;`);
    if (!text.includes("Smoke page confirm?")) throw new Error("The page confirm() dialog does not show the page's message");
    await run(`[...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "OK").click();`);
    if ((await confirmed) !== true) throw new Error("Pressing OK did not answer the page confirm() with true");
    // (window.prompt is not available in Electron pages, so only alert and confirm can arrive.)
    const dismissed = pane.executeJavaScript("confirm('Cancel me?')");
    await run(`await until(() => document.querySelector(${promptDialog})); [...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "Cancel").click();`);
    if ((await dismissed) !== false) throw new Error("Cancel did not answer the page confirm() with false");
    pageDialogs = windows() === 1;

    // 6. DevTools dock inside the browser pane's own view instead of opening a window, and page dialogs still arrive in the window.
    await run(`await window.desktop.browser.openDevTools("smoke-dialogs"); await wait(1200);`);
    opened = webContents.getAllWebContents().some(item => item.isDevToolsOpened());
    devtools = windows() === 1 && opened;
    const afterDevtools = pane.executeJavaScript("confirm('After DevTools?')");
    if (!await run<boolean>(`return !!(await until(() => document.querySelector(${promptDialog})));`)) throw new Error("A page confirm() after opening DevTools did not open an in-window dialog");
    await run(`[...document.querySelectorAll(${promptDialog} + ' button')].find(b => b.textContent.trim() === "OK").click();`);
    if ((await afterDevtools) !== true) throw new Error("A page confirm() after opening DevTools was not answered");
  } finally {
    await run(`await window.desktop.browser.destroy("smoke-dialogs");`).catch(() => undefined);
    await page.close();
  }
  if (!devtools) throw new Error(`DevTools did not dock in the pane (windows: ${windows()}, opened: ${opened})`);
  return { windows: windows(), mainInput, mainPick, viewer, settingsInput, chatOverSettings, longConfirm: longOk, quitConfirm, pageDialogs, devtools };
}

export interface ComputerSmokeResult { host: boolean; platform: string; displays: number; capture: string; audit: boolean; state: boolean; loopback?: import("./computerLoopback").LoopbackResult }

/** Computer use: host registered, status/displays/capture round trip, audit round trip and the runtime state API. No input is ever sent. */
export async function runComputerSmoke(win: BrowserWindow): Promise<ComputerSmokeResult> {
  const host = getComputerHost();
  if (!host) throw new Error("Computer use host was not registered");
  const status = await host.status();
  if (status.platform !== process.platform) throw new Error(`Computer use reported platform ${status.platform}`);
  const displays = await host.displays();
  let capture = "skipped (no display)";
  if (displays.length > 0) {
    try {
      const shot = await host.capture({ purpose: "view", maxEdge: 1280, quality: 70, mask: [], thumbnail: true });
      const view = shot.view;
      if (!view || shot.image.mime !== "image/jpeg") throw new Error("capture returned no view or a non-JPEG image");
      if (Math.max(shot.image.width, shot.image.height) > 1280) throw new Error(`capture exceeds maxEdge: ${shot.image.width}x${shot.image.height}`);
      if (view.physical.width < shot.image.width || view.physical.height < shot.image.height) throw new Error("capture view is smaller than its image");
      capture = `${shot.image.width}x${shot.image.height} of ${view.physical.width}x${view.physical.height}`;
    } catch (error) {
      // Headless CI sessions may have no capturable screen; the round trip must still fail loudly on real desktops.
      if (process.env.CI) capture = `skipped (${error instanceof Error ? error.message : String(error)})`;
      else throw error;
    }
  }
  host.audit.append({ at: Date.now(), action: "screenshot", summary: "smoke", result: "ok", durationMs: 1, approval: "none" });
  const listed = await host.audit.list(5);
  const audit = listed.some(entry => entry.summary === "smoke");
  await host.audit.clear();
  if (!audit || (await host.audit.list(5)).length !== 0) throw new Error("Computer use audit log round trip failed");
  const state = await win.webContents.executeJavaScript(`(async () => { const s = await window.desktop.computer.state(); return !!s && s.controlling === false; })()`);
  if (!state) throw new Error("window.desktop.computer.state() did not report idle");
  // Display scope, blind coordinates, batch and unlimited limits through the real core tool and capture, with a recording (fake) input driver.
  let loopback: ComputerSmokeResult["loopback"];
  if (displays.length > 0) {
    try {
      const { runComputerLoopback } = await import("./computerLoopback");
      loopback = await runComputerLoopback();
      // Input goes to a recording fake driver; a cursor delta only means the user moved the mouse meanwhile, so it is not a failure.
    } catch (error) {
      if (process.env.CI) loopback = undefined;
      else throw error;
    }
  }
  return { host: true, platform: status.platform, displays: displays.length, capture, audit, state: true, ...(loopback ? { loopback } : {}) };
}

export interface MockProviderRequest { path: string; body: { stream?: boolean; messages?: { role: string; content: unknown }[]; tools?: { function?: { name?: string } }[] } }
export interface MockProvider { baseUrl: string; requests: MockProviderRequest[]; close(): Promise<void> }
export const MOCK_SLOW_MS = 5000;
/** Title-generation reply: "Mock chat" plus the first words of the message, so different chats get different titles. */
const mockTitle = (messages: MockProviderRequest["body"]["messages"]): string => {
  const user = [...(messages ?? [])].reverse().find(message => message.role === "user");
  const text = (typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "")).replace(/[^A-Za-z ]+/g, " ").trim().split(/s+/).slice(0, 4).join(" ");
  return text ? `Mock chat ${text}` : "Mock chat";
};
export const MOCK_REPLY = "Mock provider reply: a monad is a monoid in the category of endofunctors.";

/** A minimal OpenAI-compatible endpoint: model list plus streamed and plain chat completions. */
export function startMockProvider(models: string[] = ["mock-model"]): Promise<MockProvider> {
  const requests: MockProviderRequest[] = [];
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(chunk as Buffer));
      request.on("end", () => {
        const url = request.url ?? "";
        if (request.method === "GET" && url.endsWith("/models")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ object: "list", data: models.map(id => ({ id, object: "model" })) }));
          return;
        }
        if (request.method === "POST" && url.endsWith("/chat/completions")) {
          let body: MockProviderRequest["body"] = {};
          try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* record an empty body */ }
          requests.push({ path: url, body });
          const base = { id: "mock-1", object: "chat.completion.chunk", created: 1, model: "mock-model" };
          if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: mockTitle(body.messages) }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }));
            return;
          }
          response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          const send = (value: unknown) => response.write(`data: ${JSON.stringify(value)}\n\n`);
          const slow = (body.messages ?? []).some(message => message.role === "user" && JSON.stringify(message.content ?? "").includes("SLOW"));
          // "SLOW-LONG" keeps it open long enough to compose and queue a follow-up (the mention smoke).
          const slowLong = (body.messages ?? []).some(message => message.role === "user" && JSON.stringify(message.content ?? "").includes("SLOW-LONG"));
          // A "SLOW" message keeps the run open for a few seconds, so the folders smoke can switch folders mid-run.
          setTimeout(() => {
            send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: MOCK_REPLY }, finish_reason: null }] });
            send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 12, total_tokens: 17 } });
            response.end("data: [DONE]\n\n");
          }, slowLong ? 12_000 : slow ? MOCK_SLOW_MS : 0);
          return;
        }
        response.writeHead(404).end();
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) });
    });
  });
}

export interface NoFolderSmokeResult { workspace: "none"; fallbackRoot: string; modal: boolean; composer: boolean; pill: string; filesPane: string; sent: boolean; tools: number; fileTools: string[] }

/**
 * Chat with no folder: the app opens straight into a usable composer (no picker, no modal), the neutral
 * directory (never the process cwd) is the root, folder panes explain themselves, and a message goes
 * through the real agent loop to a mock provider without any file or shell tool.
 */
export async function runNoFolderSmoke(win: BrowserWindow, mock: MockProvider, expectedRoot: string): Promise<NoFolderSmokeResult> {
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const root = getWorkspaceRoot();
  if (hasWorkspaceFolder() || path.resolve(root) !== path.resolve(expectedRoot)) throw new Error(`No-folder root is ${root}, expected ${expectedRoot}`);
  if (path.resolve(root) === path.resolve(process.cwd())) throw new Error("No-folder root fell back to the process cwd");

  const ui = await run<{ workspace: unknown; modal: boolean; composer: boolean; pill: string }>(`
    const state = await window.desktop.state();
    const composer = await until(() => document.querySelector('[contenteditable="true"]'));
    const pillEl = await until(() => document.querySelector('.dk-env-pills .dk-env-name'));
    return { workspace: state.workspace ?? null, modal: !!document.querySelector('.modal-overlay, [role="dialog"]'), composer: !!composer && composer.getAttribute('contenteditable') === 'true', pill: pillEl ? pillEl.textContent : '' };`);
  if (ui.workspace !== null || ui.modal || !ui.composer || ui.pill !== "No folder") throw new Error(`No-folder UI smoke failed: ${JSON.stringify(ui)}`);

  const filesPane = await run<string>(`
    toggle("files").click();
    const el = await until(() => pane("files") && pane("files").querySelector('[data-dk="no-folder"]'));
    const text = el ? el.textContent : '';
    toggle("files").click();
    return text;`);
  if (!filesPane.includes("No folder open") || !filesPane.includes("Open folder")) throw new Error(`No-folder Files pane smoke failed: ${filesPane}`);

  // Type like a user: focus the composer, insert text, press Send.
  await run(`document.querySelector('[contenteditable="true"]').focus();`);
  win.webContents.focus();
  await win.webContents.insertText("What is a monad?");
  const clicked = await run<boolean>(`
    const send = await until(() => { const b = document.querySelector('button[aria-label="Send"]'); return b && !b.disabled ? b : null; });
    if (!send) return false;
    send.click();
    return true;`);
  if (!clicked) throw new Error("No-folder smoke could not press Send");
  const replied = await run<boolean>(`return !!(await until(() => document.body.innerText.includes(${JSON.stringify(MOCK_REPLY)}), 20000));`);
  const chat = mock.requests.find(request => request.body.stream !== false);
  if (!replied || !chat) throw new Error(`No-folder smoke got no reply (reply shown: ${replied}, provider requests: ${mock.requests.length})`);
  const names = (chat.body.tools ?? []).map(tool => tool.function?.name ?? "");
  // No tool is withheld for a missing folder: the agent keeps the file, search and terminal tools (it uses absolute paths).
  const fileTools = names.filter(name => ["Read", "Write", "StrReplace", "Delete", "Glob", "Grep", "ListDir", "SemanticSearch", "Shell"].includes(name));
  const prompt = JSON.stringify(chat.body.messages ?? []);
  if (fileTools.length < 9 || !prompt.includes("No working folder is open")) throw new Error(`No-folder run dropped tools (kept ${JSON.stringify(fileTools)}) or lacked the no-folder notice`);
  return { workspace: "none", fallbackRoot: root, modal: false, composer: true, pill: ui.pill, filesPane: "empty-state", sent: true, tools: names.length, fileTools };
}

export interface FoldersSmokeHooks {
  /** Manifest the launcher wrote next to the seeded data root (folders, store keys, seeded sessions). */
  manifestPath: string;
  /** Folder the next "Open folder" picker returns instead of showing the OS dialog. */
  queuePick(folder: string): void;
  windows(): number;
  /** Number of `app.relaunch()` calls seen (must stay 0). */
  relaunched(): number;
  /** Delivers a message to the provider as if the webview had posted it. */
  post(message: unknown): void;
  /** Everything the provider posted to the webview, oldest first. */
  messages: unknown[];
}
interface SeededSession { id: string; title: string; text: string }
interface FoldersManifest {
  root: string; A: string; B: string; C: string; L: string;
  keys: Record<"A" | "B" | "L" | "U" | "N", string>;
  sessions: Record<"a1" | "a2" | "b1" | "l1" | "u1" | "n1", SeededSession>;
}
export interface FoldersSmokeResult { pid: number; relaunches: number; windows: number; steps: string[] }

/**
 * Live folder switching in one process: sessions of every folder are listed and grouped by folder, clicking a
 * session in another folder switches the app to that folder (same pid, no relaunch), a run keeps its own folder when
 * the user moves on, and new chat / delete / fork / search / picker / no-folder all work without restarting.
 * The launcher (folders-smoke.cjs) seeds an isolated data root first; nothing here touches the real profile.
 */
export async function runFoldersSmoke(win: BrowserWindow, mock: MockProvider, hooks: FoldersSmokeHooks): Promise<FoldersSmokeResult> {
  const manifest = JSON.parse(await fs.readFile(hooks.manifestPath, "utf8")) as FoldersManifest;
  const { A, B, C, L, keys, sessions } = manifest;
  const pid = process.pid;
  const steps: string[] = [];
  const consoleErrors: string[] = [];
  win.webContents.on("console-message", (event: { level?: string; message?: string }) => { if ((event.level === "error" || event.level === "warning") && consoleErrors.length < 20) consoleErrors.push(String(event.message).slice(0, 300)); });
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(`Folders smoke: ${message}`); };
  const until = async <T>(label: string, fn: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 20000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const value = await fn();
      if (value) return value as T;
      if (Date.now() - start > ms) throw new Error(`Folders smoke: timed out waiting for ${label}`);
      await wait(150);
    }
  };
  const norm = (value: string | undefined | null) => (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const sameDir = (a: string | undefined | null, b: string | undefined | null) => norm(a) === norm(b);
  const state = () => run<{ workspace?: string }>("return await window.desktop.state();");
  const lastOf = <T extends { type: string }>(type: string): T | undefined => {
    for (let index = hooks.messages.length - 1; index >= 0; index--) { const message = hooks.messages[index] as T; if (message?.type === type) return message; }
    return undefined;
  };
  interface ListMessage { type: string; list: { id: string; title: string; folderId?: string; archivedAt?: number; forkedFrom?: string; pinnedAt?: number }[]; folders?: { id: string; name: string; kind: string; path?: string; count: number; current: boolean; exists?: boolean }[]; currentFolderId?: string; runningConvIds?: string[] }
  const listing = () => lastOf<ListMessage>("conversations");
  const headers = () => run<{ name: string; title: string; count: string; missing: boolean; current: boolean }[]>(`
    return [...document.querySelectorAll('.dk-folder-head')].map(h => ({ name: (h.querySelector('.dk-folder-title, .dk-folder-name') || {}).textContent || '', title: (h.querySelector('.dk-folder-label') || h).getAttribute('title') || '', count: (h.querySelector('.dk-group-count') || {}).textContent || '', missing: h.classList.contains('missing'), current: h.classList.contains('current') }));`);
  // Titles change after the first message (the mock names the chat), so rows are found by their session id: current title + folder group.
  const rowOf = (id: string) => {
    const l = listing();
    const item = l?.list.find(entry => entry.id === id);
    const folder = l?.folders?.find(entry => entry.id === item?.folderId);
    return { title: item?.title ?? "", group: folder?.name ?? "" };
  };
  const rowScript = (id: string, action: string) => {
    const { title, group } = rowOf(id);
    return `
    const section = [...document.querySelectorAll('section.dk-group')].find(s => s.getAttribute('aria-label') === ${JSON.stringify(group)}) || document;
    const row = [...section.querySelectorAll('.dk-thread')].find(b => (b.querySelector('.dk-thread-title') || {}).textContent === ${JSON.stringify(title)});
    ${action}`;
  };
  const clickSession = (id: string) => run<boolean>(rowScript(id, "if (!row) return false; row.click(); return true;"));
  const rowSpinning = (id: string) => run<boolean>(rowScript(id, "return !!row && !!row.querySelector('[role=\"status\"][aria-label=\"Running\"]');"));
  const bodyText = () => run<string>("return document.body.innerText;");
  const sendText = async (text: string) => {
    // The renderer drops submits while its folder-switch lock is still on (it lags the host's "done" message).
    await until("the composer lock to clear", () => run<boolean>(`return !document.querySelector('.dk-chat[data-switching]');`));
    await run(`const c = await until(() => document.querySelector('[contenteditable="true"]')); c.focus();`);
    win.webContents.focus();
    await win.webContents.insertText(text);
    const clicked = await run<boolean>(`
      const send = await until(() => { const b = document.querySelector('button[aria-label="Send"]'); return b && !b.disabled ? b : null; });
      if (!send) return false; send.click(); return true;`);
    check(clicked, `could not press Send for "${text}"`);
  };
  const storeFiles = async (key: string): Promise<string> => {
    const dir = path.join(hooks.manifestPath, "..", "workspaces", key);
    let text = await fs.readFile(path.join(dir, "workspace-state.json"), "utf8").catch(() => "");
    for (const file of await fs.readdir(path.join(dir, "conversations")).catch(() => [] as string[])) text += await fs.readFile(path.join(dir, "conversations", file), "utf8").catch(() => "");
    return text;
  };
  const noDialog = async () => check(!(await run<boolean>(`return !!document.querySelector('.modal-overlay, [role="dialog"][aria-modal="true"], [role="alertdialog"]');`)), "a confirm dialog appeared while switching folders");
  const switchedTo = (folder: string | undefined, label: string) => until(label, async () => { const s = await state(); return (folder === undefined ? s.workspace === undefined : sameDir(s.workspace, folder)) ? s : undefined; });
  const aliveChecks = (label: string) => { check(process.pid === pid, `pid changed ${label}`); check(hooks.relaunched() === 0, `app.relaunch was called ${label}`); check(hooks.windows() === 1, `window count is ${hooks.windows()} ${label}`); };

  // 1. Everything is listed, grouped by folder, current folder first, unknown last.
  const first = await until("the folder-grouped session list", async () => { const l = listing(); return l?.folders && l.list.length >= 6 ? l : undefined; });
  check(first.list.length === 6, `expected 6 sessions across folders, saw ${first.list.length}`);
  const byId = (id: string) => first.folders!.find(folder => folder.id === first.list.find(item => item.id === id)?.folderId);
  check(byId(sessions.a1.id)?.current && byId(sessions.a1.id)?.count === 2, "A should be the current folder with 2 sessions");
  check(byId(sessions.b1.id)?.path && sameDir(byId(sessions.b1.id)?.path, B), "B's sessions should carry B's path");
  check(byId(sessions.n1.id)?.kind === "none", "the no-folder session should be in the none group");
  check(byId(sessions.l1.id)?.name === path.basename(L), `the legacy folder should be named from recents, got ${byId(sessions.l1.id)?.name}`);
  check(byId(sessions.u1.id)?.kind === "unknown" && byId(sessions.u1.id)?.name?.startsWith("Unknown folder"), "the unmatched store should be Unknown folder");
  const heads = await until("folder headers in the sidebar", async () => { const h = await headers(); return h.length >= 5 ? h : undefined; });
  check(heads[0].name === path.basename(A) && heads[0].current, `A should be the first header, got ${JSON.stringify(heads.map(h => h.name))}`);
  check(heads[heads.length - 1].name.startsWith("Unknown folder"), "Unknown folder should be last");
  check(sameDir(heads[0].title.split("\n")[0], A) && heads[0].count === "2", `A header title/count wrong: ${JSON.stringify(heads[0])}`);
  check(heads.some(h => h.name === path.basename(B) && sameDir(h.title.split("\n")[0], B) && h.count === "1"), "B header should carry its full path and a count of 1");
  check(heads.some(h => h.name === "No folder"), "a No folder header is missing");
  steps.push("grouped list");

  // 2. Click B's session: live switch, same process, B's files and terminal, persisted.
  check(await clickSession(sessions.b1.id), "B's session row was not clickable");
  await switchedTo(B, "workspace B after clicking its session");
  aliveChecks("after switching to B");
  await noDialog();
  const filesOfB = await run<string[]>(`const list = await window.desktop.fs.list({ path: "" }); return list.entries.map(e => e.name);`);
  check(filesOfB.includes("marker-b.txt") && !filesOfB.includes("marker-a.txt"), `Files should list B, got ${JSON.stringify(filesOfB)}`);
  const terminal = await run<{ skipped?: boolean; cwd?: string }>(`
    try { const t = await window.desktop.terminal.create({ cols: 80, rows: 24 }); const cwd = t.cwd; await window.desktop.terminal.kill(t.id); return { cwd }; }
    catch (e) { if (code(e) === "RUNTIME_UNAVAILABLE") return { skipped: true }; throw e; }`);
  check(terminal.skipped || sameDir(terminal.cwd, B), `a new terminal should start in B, got ${terminal.cwd}`);
  const userData = path.dirname(hooks.manifestPath);
  // workspace.json and the recents are written at the end of the switch, just after the state flips.
  await until("workspace.json to name B", async () => sameDir(JSON.parse(await fs.readFile(path.join(userData, "workspace.json"), "utf8")).workspace, B));
  await until("recent-folders.json to list B first", async () => sameDir((JSON.parse(await fs.readFile(path.join(userData, "recent-folders.json"), "utf8")).folders as { path: string }[])[0]?.path, B));
  await until("B's transcript in the chat", async () => (await bodyText()).includes(sessions.b1.text));
  steps.push("switch to B");

  // 3. A run in B survives the user moving on to A.
  await sendText("SLOW from B");
  await until("B's session to be running", () => listing()?.runningConvIds?.includes(sessions.b1.id));
  check(await clickSession(sessions.a1.id), "A's session row was not clickable mid-run");
  await switchedTo(A, "workspace A while B's run is active");
  aliveChecks("after leaving a running folder");
  await until("the running indicator on B's session", () => rowSpinning(sessions.b1.id), 8000).catch(async error => { throw new Error(`${(error as Error).message}; running=${JSON.stringify(listing()?.runningConvIds)} rows=${(await run<string>(`return document.querySelector(".dk-threads").innerText.slice(0, 600) + " | " + document.querySelectorAll(".dk-thread-spin").length;`))}`); });
  await until("B's run to finish in B's store", async () => (await storeFiles(keys.B)).includes(MOCK_REPLY) && (await storeFiles(keys.B)).includes("SLOW from B"), 40000);
  check(!(await storeFiles(keys.A)).includes("SLOW from B"), "A's store received B's run");
  const bRequest = mock.requests.find(request => request.body.stream !== false && JSON.stringify(request.body.messages ?? []).includes("SLOW from B"));
  const escapedB = JSON.stringify(B).slice(1, -1);
  const promptB = JSON.stringify(bRequest?.body.messages ?? []);
  check(bRequest && promptB.includes(escapedB) && !promptB.includes(JSON.stringify(A).slice(1, -1)), `B's run should have used B as its working folder, not A (request ${!!bRequest}, hasB ${promptB.includes(escapedB)}, hasA ${promptB.includes(JSON.stringify(A).slice(1, -1))}, ${promptB.slice(0, 300)}, ${[...promptB.matchAll(/orking (?:folder|directory)[^"]{0,160}/gi)].slice(0, 3).map(m => m[0]).join(" | ")})`);
  steps.push("run survives a switch");

  // 4. A no-folder run survives a switch to a folder (B -> none -> B).
  check(await clickSession(sessions.n1.id), "the no-folder session row was not clickable");
  await switchedTo(undefined, "no folder after clicking a no-folder session");
  aliveChecks("after switching to no folder");
  await sendText("SLOW from none");
  await until("the no-folder session to be running", () => listing()?.runningConvIds?.includes(sessions.n1.id)).catch(async error => { throw new Error(`${(error as Error).message}; running=${JSON.stringify(listing()?.runningConvIds)} mockSaw=${mock.requests.some(request => JSON.stringify(request.body.messages ?? []).includes("SLOW from none"))} recent=${hooks.messages.slice(-12).map(message => (message as { type?: string }).type).join(",")} body=${(await bodyText()).slice(-300).replace(/s+/g, " ")}`); });
  check(await clickSession(sessions.b1.id), "B's session was not clickable after the no-folder send");
  await switchedTo(B, "workspace B while the no-folder run is active");
  await until("the no-folder run to finish", async () => (await storeFiles(keys.N)).includes("SLOW from none") && (await storeFiles(keys.N)).split(MOCK_REPLY).length > 1, 40000);
  const nRequest = mock.requests.find(request => request.body.stream !== false && JSON.stringify(request.body.messages ?? []).includes("SLOW from none"));
  const nTools = (nRequest?.body.tools ?? []).map(tool => tool.function?.name ?? "");
  // No-folder scope now shows only in the prompt notice (no tool is stripped): the file and terminal tools stay offered.
  check(nRequest && JSON.stringify(nRequest.body.messages).includes("No working folder is open") && ["Read", "Write", "Grep", "Shell"].every(name => nTools.includes(name)), "the no-folder run lost its no-folder notice or tools after the switch");
  steps.push("no-folder run survives a switch");

  // 5. Group by: Date shows flat date buckets, Folder restores, the choice survives a renderer reload.
  const openGroupBy = async (label: string) => run<boolean>(`
    document.querySelector('button[aria-label="Filter and sort"]').click();
    const rowIn = text => [...document.querySelectorAll('.dk-menu')].reverse().flatMap(menu => [...menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]')]).find(i => ((i.querySelector('.dk-menu-text') || i).textContent || '').trim() === text);
    const parent = await until(() => rowIn('Group by'));
    if (!parent) return false; parent.click();
    const item = await until(() => rowIn(${JSON.stringify(label)}));
    if (!item) return false; item.click(); return true;`);
  check(await openGroupBy("Date"), "Group by Date was not offered");
  await until("date buckets without folder headers", async () => (await headers()).length === 0);
  check(await openGroupBy("Folder"), "Group by Folder was not offered");
  await until("folder headers again", async () => (await headers()).length >= 5);
  check(await openGroupBy("Date"), "Group by Date (second time) was not offered");
  await until("date buckets before reload", async () => (await headers()).length === 0);
  win.webContents.reload();
  await until("the app after a reload", async () => (await run<boolean>(`return !!document.querySelector('.dk-sidebar') && !!document.querySelector('.dk-thread');`)), 30000).catch(() => { throw new Error("Folders smoke: sidebar did not come back after reload"); });
  await wait(800);
  check((await headers()).length === 0, "the Date grouping did not persist across a reload");
  check(await openGroupBy("Folder"), "Group by Folder was not offered after reload");
  await until("folder headers after restoring Folder", async () => (await headers()).length >= 5);
  steps.push("group by");

  // 5b. Pinned group, stable group order and the fork tree (we are in B here, so B is the current folder).
  const sections = () => run<{ label: string; rows: { title: string; depth: number; kids: string; chip: string; pinIcon: boolean }[] }[]>(`
    return [...document.querySelectorAll('section.dk-group')].map(s => ({ label: s.getAttribute('aria-label') || '', rows: [...s.querySelectorAll('.dk-thread-wrap')].map(w => ({
      title: (w.querySelector('.dk-thread-title') || {}).textContent || '', depth: Number(w.getAttribute('data-depth') || 0),
      kids: (w.querySelector('.dk-thread-kids') || {}).textContent || '', chip: (w.querySelector('.dk-thread-chip') || {}).textContent || '',
      pinIcon: !!w.querySelector('.dk-thread-pin.on') })) }));`);
  const titleOf = (id: string) => listing()?.list.find(item => item.id === id)?.title ?? "";
  const shotDir = process.env.OPENCURSOR_SMOKE_SHOTS;
  const shot = async (name: string) => {
    if (!shotDir) return;
    // A hidden window paints lazily: let two frames land so the capture is not one step behind.
    await run(`await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));`);
    await wait(500);
    await fs.mkdir(shotDir, { recursive: true });
    await fs.writeFile(path.join(shotDir, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // Filter and sort is hierarchical: click through the submenu rows (a row's text starts with its label, a hint may follow), then pick the leaf.
  const menuPath = (...labels: string[]) => run<boolean>(`
    document.querySelector('button[aria-label="Filter and sort"]').click();
    const labels = ${JSON.stringify(labels)};
    for (const [index, label] of labels.entries()) {
      const item = await until(() => [...document.querySelectorAll('.dk-menu')].reverse().flatMap(menu => [...menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="menuitemcheckbox"]')]).find(i => ((i.querySelector('.dk-menu-text') || i).textContent || '').trim() === label));
      if (!item) return false;
      item.click();
      if (index < labels.length - 1) await wait(80);
    }
    return true;`);
  const menuPick = (label: string) => menuPath(label === "As separate chats" || label === "Nested under parent" ? "Forks" : "Group by", label);
  const pinnedOf = (id: string) => listing()?.list.find(item => item.id === id);
  const headOrder = async () => (await headers()).map(h => h.name);
  const beforeOrder = await headOrder();
  check((await headers()).find(h => h.current)?.name === path.basename(B), "B should be the current folder here");
  // Pin a session of another folder through the protocol, one in the current folder through the hover button.
  hooks.post({ type: "pinConversation", id: sessions.l1.id, pinned: true });
  await until("l1 to carry pinnedAt", () => pinnedOf(sessions.l1.id)?.pinnedAt);
  await until("the Pinned group at the top with l1 and its folder label", async () => { const s = await sections(); return s[0]?.label === "Pinned" && s[0].rows.some(r => r.title === titleOf(sessions.l1.id) && r.chip === path.basename(L)) ? s : undefined; });
  check(!(await headers()).some(h => h.name === path.basename(L)), "a folder whose only session is pinned should lose its group");
  await wait(20);
  check(await run<boolean>(rowScript(sessions.a2.id, "if (!row) return false; row.parentElement.querySelector('.dk-thread-pin').click(); return true;")), "a2's hover pin button was not found");
  await until("a2 to carry pinnedAt", () => pinnedOf(sessions.a2.id)?.pinnedAt);
  const pinnedNow = await until("a2 first in Pinned, nowhere else", async () => { const s = await sections(); return s[0]?.label === "Pinned" && s[0].rows[0]?.title === titleOf(sessions.a2.id) ? s : undefined; });
  check(pinnedNow[0].rows.length === 2 && pinnedNow[0].rows.every(r => r.pinIcon) && pinnedNow.slice(1).every(s => s.rows.every(r => r.title !== titleOf(sessions.a2.id) && r.title !== titleOf(sessions.l1.id))), `pinned sessions should show only in Pinned: ${JSON.stringify(pinnedNow)}`);
  check(pinnedNow[0].rows[0].chip === path.basename(A), `a2 should be labelled with its folder, got ${pinnedNow[0].rows[0].chip}`);
  check(JSON.stringify(await headOrder()) === JSON.stringify(beforeOrder.filter(name => name !== path.basename(L))), `pinning must not reorder the folder groups: ${JSON.stringify(await headOrder())}`);
  // Persisted in the session metadata and the sidecar index of the owning folder.
  await until("the pin in A's sidecar index", async () => { const sidecar = JSON.parse(await fs.readFile(path.join(hooks.manifestPath, "..", "workspaces", keys.A, "sessions.json"), "utf8").catch(() => "{}") || "{}"); return sidecar.sessions?.some((entry: { id: string; pinnedAt?: number }) => entry.id === sessions.a2.id && entry.pinnedAt); });
  await shot("1-pinned-group");
  // Pinned stays first in every grouping.
  for (const [label, groupBy] of [["Date", "date"], ["Status", "status"], ["None", "none"]] as const) {
    check(await menuPick(label), `Group by ${label} was not offered`);
    await until(`Pinned first when grouping by ${groupBy}`, async () => (await sections())[0]?.label === "Pinned");
  }
  await shot("2-pinned-group-by-none");
  check(await menuPick("Folder"), "Group by Folder was not offered");
  await until("folder headers back", async () => (await headers()).length >= 4);
  // Unpin both again so the rest of the run sees the seeded layout.
  hooks.post({ type: "pinConversation", id: sessions.l1.id, pinned: false });
  hooks.post({ type: "pinConversation", id: sessions.a2.id, pinned: false });
  await until("both unpinned", async () => !pinnedOf(sessions.l1.id)?.pinnedAt && !pinnedOf(sessions.a2.id)?.pinnedAt && (await sections())[0]?.label !== "Pinned");
  steps.push("pinned group");

  // Fork tree: fork the open session of B twice deep.
  hooks.post({ type: "forkConversation", id: sessions.b1.id });
  const child = await until("a fork of b1 in the list", () => listing()?.list.find(item => item.forkedFrom === sessions.b1.id));
  hooks.post({ type: "forkConversation", id: child.id });
  const grand = await until("a fork of the fork in the list", () => listing()?.list.find(item => item.forkedFrom === child.id));
  const bSection = async () => (await sections()).find(s => s.label === path.basename(B))?.rows ?? [];
  const tree = await until("the fork tree under b1", async () => { const rows = await bSection(); const i = rows.findIndex(r => r.title === titleOf(sessions.b1.id)); return i >= 0 && rows[i].kids === "1" && rows[i + 1]?.depth === 1 && rows[i + 2]?.depth === 2 ? rows : undefined; });
  check(tree.find(r => r.title === titleOf(child.id))?.kids === "1", "the first fork should carry a fork count of 1");
  await shot("3-fork-tree");
  // Collapse from the count on the parent: persisted, children hidden, then shown again.
  const clickKids = (id: string) => run<boolean>(rowScript(id, "const k = row && row.querySelector('.dk-thread-kids'); if (!k) return false; k.click(); return true;"));
  check(await clickKids(sessions.b1.id), "the fork count of b1 was not clickable");
  await until("the forks to fold away", async () => (await bSection()).every(r => r.depth === 0));
  await wait(400);
  const stored = await run<string | null>(`return localStorage.getItem("oc.desktop.sidebar.v2.v1");`);
  check(stored && JSON.parse(stored).collapsedForks?.includes(sessions.b1.id), `collapsed forks were not persisted: ${stored}`);
  await shot("4-fork-tree-collapsed");
  check(await clickKids(sessions.b1.id), "b1's fork count was not clickable again");
  await until("the forks to unfold", async () => (await bSection()).some(r => r.depth === 2));
  // Setting: as separate chats, then nested again.
  check(await menuPick("As separate chats"), "Forks: As separate chats was not offered");
  await until("flat fork rows", async () => { const rows = await bSection(); return rows.length >= 3 && rows.every(r => r.depth === 0 && !r.kids) ? rows : undefined; });
  await shot("5-forks-separate");
  check(await menuPick("Nested under parent"), "Forks: Nested under parent was not offered");
  await until("the tree back", async () => (await bSection()).some(r => r.depth === 2));
  // Archiving a parent promotes its forks instead of losing them; restoring nests them again.
  hooks.post({ type: "archiveConversation", id: child.id });
  await until("the grandchild promoted to top level", async () => { const rows = await bSection(); return rows.some(r => r.title === titleOf(grand.id) && r.depth === 0) && !rows.some(r => r.title === titleOf(child.id)); });
  hooks.post({ type: "archiveConversation", id: child.id, archived: false });
  await until("the grandchild nested again", async () => (await bSection()).some(r => r.title === titleOf(grand.id) && r.depth === 2));
  // Deleting a parent promotes too; then remove the rest of the test forks.
  hooks.post({ type: "deleteConversation", id: child.id });
  await until("the grandchild promoted after its parent was deleted", async () => (await bSection()).some(r => r.title === titleOf(grand.id) && r.depth === 0));
  hooks.post({ type: "deleteConversation", id: grand.id });
  await until("the test forks to be gone", () => listing()?.list.every(item => item.id !== grand.id && item.id !== child.id));
  // Selecting a session in A makes A current, and still does not reorder the groups.
  check(await clickSession(sessions.a1.id), "A's session was not clickable after the fork tree");
  await switchedTo(A, "workspace A after the fork tree");
  await until("A to be the current folder", async () => (await headers()).find(h => h.current)?.name === path.basename(A));
  check(JSON.stringify(await headOrder()) === JSON.stringify(beforeOrder), `switching the current folder must not reorder groups: ${JSON.stringify(beforeOrder)} -> ${JSON.stringify(await headOrder())}`);
  await shot("6-after-switch-same-order");
  steps.push("fork tree");

  // 6. New chat in folder B while in A: switches, starts empty, and the first message lands in B's store.
  check(await clickSession(sessions.a1.id), "A's session was not clickable");
  await switchedTo(A, "workspace A");
  const added = await run<boolean>(`
    const head = [...document.querySelectorAll('.dk-folder-head')].find(h => (h.querySelector('.dk-folder-title, .dk-folder-name') || {}).textContent === ${JSON.stringify(path.basename(B))});
    const add = head && head.querySelector('.dk-folder-add'); if (!add) return false; add.click(); return true;`);
  check(added, "the new-chat-in-folder button of B is missing");
  await switchedTo(B, "workspace B after New chat in folder");
  check(!(await bodyText()).includes(sessions.b1.text), "a new chat in B should be empty");
  await sendText("hello from a new chat in B");
  await until("the new chat to be saved in B's store", async () => (await storeFiles(keys.B)).includes("hello from a new chat in B"), 30000);
  check(!(await storeFiles(keys.A)).includes("hello from a new chat in B"), "the new chat leaked into A's store");
  steps.push("new chat in folder");

  // 7. Protocol-level cross-folder actions on sessions of folders that are not current.
  // Search spans folders: by title and by transcript text.
  hooks.post({ type: "searchConversations", requestId: "smoke-title", query: sessions.l1.title, archived: false });
  hooks.post({ type: "searchConversations", requestId: "smoke-text", query: sessions.u1.text, archived: false });
  const results = (id: string) => hooks.messages.filter(message => (message as { type?: string; requestId?: string }).type === "conversationSearchResults" && (message as { requestId?: string }).requestId === id) as { list: { id: string }[]; partial?: boolean }[];
  await until("a title match in another folder", () => results("smoke-title").some(r => r.list.some(item => item.id === sessions.l1.id)));
  await until("a transcript match in another folder", () => results("smoke-text").some(r => r.list.some(item => item.id === sessions.u1.id)));
  // Archive and delete work on any folder's session; fork lands in the owner's store.
  hooks.post({ type: "archiveConversation", id: sessions.u1.id });
  await until("the unknown-folder session to be archived", () => listing()?.list.every(item => item.id !== sessions.u1.id));
  hooks.post({ type: "archiveConversation", id: sessions.u1.id, archived: false });
  await until("the unknown-folder session to be restored", () => listing()?.list.some(item => item.id === sessions.u1.id));
  hooks.post({ type: "deleteConversation", id: sessions.u1.id });
  await until("the unknown-folder session to be deleted", () => listing()?.list.every(item => item.id !== sessions.u1.id));
  hooks.post({ type: "forkConversation", id: sessions.l1.id });
  await switchedTo(L, "workspace L after forking its session");
  await until("the fork in the legacy folder's store", async () => ((await storeFiles(keys.L)).split(sessions.l1.title).length - 1) >= 2 || (listing()?.list.filter(item => item.title.includes(sessions.l1.title)).length ?? 0) >= 2);
  aliveChecks("after cross-folder actions");
  steps.push("search, archive, delete, fork");

  // 8. A deleted folder stays listed, dimmed and view-only.
  await switchedTo(L, "workspace L");
  check(await clickSession(sessions.a1.id), "A's session was not clickable");
  await switchedTo(A, "workspace A");
  await fs.rm(B, { recursive: true, force: true });
  // Folder existence is re-checked after every switch (answers are cached for 5 s): wait that out, then leave and come back.
  await wait(5600);
  check(await clickSession(sessions.l1.id), "the legacy session was not clickable");
  await switchedTo(L, "workspace L");
  check(await clickSession(sessions.a1.id), "A's session was not clickable");
  await switchedTo(A, "workspace A");
  await until("B to be marked missing", async () => (await headers()).some(h => h.name === path.basename(B) && h.missing), 30000)
    .catch(async error => { throw new Error(`${(error as Error).message}; folders=${JSON.stringify(listing()?.folders?.map(f => [f.name, f.exists]))} headers=${JSON.stringify(await headers())}`); });
  const before = mock.requests.length;
  check(await clickSession(sessions.b1.id), "B's session was not clickable while missing");
  await wait(1500);
  check(sameDir((await state()).workspace, A), "selecting a missing folder's session must not switch folders");
  await until("the missing folder's transcript to load", async () => (await bodyText()).includes(sessions.b1.text)).catch(async error => { throw new Error(`${(error as Error).message}; last=${JSON.stringify(hooks.messages.slice(-6).map(m => (m as { type?: string }).type))} text=${(await bodyText()).slice(0, 500)} console=${JSON.stringify(consoleErrors)} html=${await run<string>("return document.body.innerHTML.slice(0, 1500);")}`); });
  await sendText("should be rejected");
  await wait(1500);
  check(mock.requests.length === before, "a message was sent into a folder that no longer exists");
  steps.push("missing folder is view-only");

  // 9. Picker and no-folder switch live, with no confirm dialog.
  hooks.queuePick(C);
  await run(`await window.desktop.selectWorkspace();`);
  await switchedTo(C, "workspace C from the folder picker");
  await noDialog();
  await run(`await window.desktop.closeWorkspace();`);
  await switchedTo(undefined, "no folder after choosing No folder");
  await noDialog();
  await until("workspace.json to record no folder", async () => JSON.parse(await fs.readFile(path.join(userData, "workspace.json"), "utf8")).workspace === null);
  aliveChecks("at the end");
  steps.push("picker and no folder");
  return { pid, relaunches: hooks.relaunched(), windows: hooks.windows(), steps };
}
