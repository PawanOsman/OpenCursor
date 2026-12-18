/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface SshBinaryInfo { path: string; version: string; override: boolean }

function exe(name: string): string { return process.platform === "win32" ? `${name}.exe` : name; }

function candidates(name: string, override?: string): { file: string; override: boolean }[] {
	const out: { file: string; override: boolean }[] = [];
	if (override) out.push({ file: override, override: true });
	if (process.platform === "win32") {
		const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
		out.push({ file: path.join(root, "System32", "OpenSSH", exe(name)), override: false });
	}
	for (const dir of (process.env.PATH || "").split(path.delimiter)) {
		if (dir) out.push({ file: path.join(dir, exe(name)), override: false });
	}
	return out;
}

/** Find an executable: explicit override > System32\OpenSSH (Windows) > PATH. Never throws. */
export function locateBinary(name: "ssh" | "ssh-keygen" | "ssh-keyscan" | "scp" | "sftp", override?: string): { file: string; override: boolean } | undefined {
	for (const c of candidates(name, name === "ssh" ? override : undefined)) {
		// A script override needs the app's executable to act as Node, which the packaged app no longer does (its Electron
		// fuses are off): there it is skipped, not started as a second copy of the app.
		if (c.override && isScript(c.file) && packagedApp()) continue;
		try { if (fs.statSync(c.file).isFile()) return c; } catch { /* next */ }
	}
	return undefined;
}

const isScript = (file: string): boolean => /\.(c|m)?js$/i.test(file);
/** The main process of a packaged Electron app (not `electron .`, not the VS Code extension host, not a test). */
export function packagedApp(proc: { versions: Record<string, string | undefined>; type?: string; defaultApp?: boolean } = process as never): boolean {
	return !!proc.versions.electron && proc.type === "browser" && !proc.defaultApp;
}

/** The node override is for the smoke test and unit tests only; a normal app run ignores the variable. */
function testHarness(): boolean { return process.argv.includes("--smoke-test") || !!process.env.VITEST; }

export interface SshLauncher { cmd: string; prefix: string[]; env: Record<string, string> }

/** Script overrides (.js/.cjs/.mjs, used by tests and wrappers) run through the current node/electron binary. */
export function launcherFor(file: string): SshLauncher {
	// electron.exe is a GUI-subsystem program without a console, so under a Windows pty (ConPTY) it prints nothing:
	// the smoke test names a real node.exe (OPENCURSOR_FAKE_SSH_NODE) for terminal runs.
	if (/\.(c|m)?js$/i.test(file)) return { cmd: (testHarness() && process.env.OPENCURSOR_FAKE_SSH_NODE) || process.execPath, prefix: [file], env: { ELECTRON_RUN_AS_NODE: "1" } };
	return { cmd: file, prefix: [], env: {} };
}

/** `ssh -V` prints to stderr, e.g. "OpenSSH_9.5p1, OpenSSL 3.0.2". */
export function probeVersion(file: string, timeoutMs = 5000): Promise<string> {
	return new Promise((resolve) => {
		const l = launcherFor(file);
		execFile(l.cmd, [...l.prefix, "-V"], { timeout: timeoutMs, windowsHide: true, env: { ...process.env, ...l.env } }, (_err, stdout, stderr) => {
			resolve(`${stderr || ""}${stdout || ""}`.trim().split(/\r?\n/)[0] || "");
		});
	});
}

export async function detectSsh(override?: string): Promise<SshBinaryInfo | undefined> {
	const found = locateBinary("ssh", override);
	if (!found) return undefined;
	return { path: found.file, version: await probeVersion(found.file), override: found.override };
}
