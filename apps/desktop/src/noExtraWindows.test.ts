/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Static guard for "no new windows": the desktop app opens exactly its main window (plus the always-on-top computer-use
// indicator), and never an OS message box. Questions go through the in-window prompt host (see promptHost.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = __dirname;
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [full] : [];
  });
}
const files = sources(SRC).map(file => ({
  name: path.relative(SRC, file).replace(/\\/g, "/"),
  text: readFileSync(file, "utf8").split(/\r?\n/).filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n"),
}));
const where = (pattern: RegExp) => files.filter(file => pattern.test(file.text)).map(file => file.name).sort();

describe("the desktop app opens no windows beyond the allowed ones", () => {
  it("constructs a BrowserWindow only for the main window, the computer-use indicator and the portable unlock prompt", () => {
    // portable/unlockWindow.ts: shown before the main window, only for a passphrase-protected portable folder on a new PC.
    expect(where(/new\s+BrowserWindow\s*\(/)).toEqual(["computer/indicator.ts", "main.ts", "portable/unlockWindow.ts"]);
    expect(files.find(file => file.name === "main.ts")!.text.match(/new\s+BrowserWindow\s*\(/g)).toHaveLength(1);
  });

  it("uses native message boxes nowhere (questions are in-window dialogs)", () => {
    expect(where(/showMessageBox(Sync)?\s*\(/)).toEqual([]);
  });

  it("keeps showErrorBox for the fatal startup path in main.ts only", () => {
    expect(where(/showErrorBox\s*\(/)).toEqual(["main.ts"]);
  });

  it("uses native pickers only where the disk must be browsed", () => {
    expect(where(/dialog\.show(Open|Save)Dialog\s*\(/)).toEqual(["browserApi.ts", "computer/register.ts", "host.ts", "main.ts", "systemApi.ts"]);
  });

  it("never opens a detached DevTools window or a page window", () => {
    expect(where(/mode:\s*["'](detach|undocked)["']/)).toEqual([]);
    // The web bridge runs in the user's own browser (Remote access), never in Electron: links open there as a new tab.
    expect(where(/\bwindow\.open\s*\(/)).toEqual(["web/webBridge.ts"]);
    expect(where(/action:\s*["']allow["']/)).toEqual([]);
  });

  it("denies window.open on every web contents it creates", () => {
    for (const name of ["main.ts", "browserApi.ts", "computer/indicator.ts"]) {
      expect(files.find(file => file.name === name)!.text, name).toContain("setWindowOpenHandler");
    }
  });

  it("does not construct native notifications or print windows", () => {
    expect(where(/new\s+Notification\s*\(/)).toEqual([]);
    expect(where(/\.print\s*\(/)).toEqual([]);
    // PDF export renders to a file (webContents.printToPDF) and never opens a print window; only the browser engine does it.
    expect(where(/printToPDF/)).toEqual(["browser/engine.ts", "browser/host.ts"]);
  });

  it("intercepts alert/confirm/prompt and beforeunload of browser-pane pages instead of letting Chromium open an OS box", () => {
    const text = files.find(file => file.name === "browserApi.ts")!.text;
    expect(text).toContain("Page.javascriptDialogOpening");
    expect(text).toContain("Page.handleJavaScriptDialog");
    expect(text).toContain("will-prevent-unload");
  });

  it("routes the quit confirmation through the in-window prompt host, with a watchdog", () => {
    const text = files.find(file => file.name === "main.ts")!.text;
    expect(text).toContain("confirmQuit(");
    expect(text).toContain("render-process-gone");
  });
});
