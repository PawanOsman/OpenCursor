/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Smoke-test code paths (--smoke-test, OPENCURSOR_SMOKE_* switches) exist only for unpackaged runs of the project. A packaged build
// ignores the flag, so nobody can start the installed app in a mode that trusts every folder or skips the computer-use safeguards.
// Electron-free: main.ts records whether the app is packaged before anything reads the mode.
let packaged: boolean | undefined;

export function setPackaged(value: boolean): void { packaged = value; }

/** True only for `--smoke-test` on an unpackaged app. */
export function smokeEnabled(argv: readonly string[] = process.argv): boolean {
  return argv.includes("--smoke-test") && packaged !== true;
}

// Chromium on Windows also accepts -switch and /switch.
const DEBUG_SWITCH = /^(?:--?|\/)(remote-debugging-port|remote-debugging-pipe|remote-allow-origins|inspect|inspect-brk|inspect-port|inspect-publish-uid|debug|debug-brk|js-flags|no-sandbox|disable-web-security|disable-site-isolation-trials|renderer-cmd-prefix|browser-subprocess-path|gpu-launcher|utility-cmd-prefix|disable-gpu-sandbox)(?![A-Za-z0-9_-])/i;

/** The first command-line switch that would open a debugger or inspector on a packaged app, if any. */
export function forbiddenDebugSwitch(argv: readonly string[]): string | undefined {
  return argv.slice(1).find(arg => DEBUG_SWITCH.test(arg));
}
