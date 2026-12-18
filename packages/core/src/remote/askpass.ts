/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { AsyncResource } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

export type PromptKind = "hostkey" | "password" | "passphrase" | "keyboard" | "unknown";
export interface ClassifiedPrompt { kind: PromptKind; text: string; host?: string; user?: string; keyPath?: string; fingerprint?: string; keyType?: string; secret: boolean }

/** Classify the prompt text OpenSSH hands to SSH_ASKPASS as argv[1]. */
export function classifyPrompt(text: string): ClassifiedPrompt {
	const t = text.trim();
	// OpenSSH prefixes every keyboard-interactive prompt with "(user@host) ": that text is chosen by the server, so it is never
	// a local passphrase/password/host-key prompt (the dialog title, the hidden raw text and the secret cache all follow the kind).
	if (/^\([^)\s]+@[^)\s]+\)\s/.test(t)) return { kind: "keyboard", text: t, secret: true };
	if (/continue connecting \(yes\/no/i.test(t) || /authenticity of host/i.test(t)) {
		const host = /authenticity of host '([^']+)'/i.exec(t)?.[1];
		const fp = /(ED25519|ECDSA|RSA|DSA)(?:-SK)? key fingerprint is (SHA256:[A-Za-z0-9+/=]+|MD5:[0-9a-f:]+)/i.exec(t);
		return { kind: "hostkey", text: t, host, keyType: fp?.[1], fingerprint: fp?.[2], secret: false };
	}
	const pass = /^enter passphrase for(?: key)? '?(.+?)'?:?\s*$/i.exec(t);
	if (pass) return { kind: "passphrase", text: t, keyPath: pass[1], secret: true };
	const pw = /^(?:(\S+)@(\S+)'s )?password(?: for (\S+?)@(\S+?))?:?\s*$/i.exec(t) ?? /^(\S+)@(\S+)'s password:?/i.exec(t);
	if (pw || /password/i.test(t)) {
		const m = /(\S+)@([^\s']+)/.exec(t);
		return { kind: "password", text: t, user: m?.[1], host: m?.[2], secret: true };
	}
	if (/verification code|one-time|otp|token|pin|passcode/i.test(t)) return { kind: "keyboard", text: t, secret: !/verification code/i.test(t) ? true : false };
	return { kind: "unknown", text: t, secret: false };
}

export interface AskpassAttempt {
	hostId: string;
	/** Called per prompt. Return undefined to cancel (ssh fails that attempt). */
	ask(prompt: ClassifiedPrompt): Promise<string | undefined>;
	maxPrompts?: number;
}

/**
 * True when `a` (the raw first argument node was started with) is plainly a local script path rather than a prompt.
 * A prompt is free text from ssh or the server; a script path is one local path token with a JS extension.
 * This function is embedded into HELPER_JS through Function.prototype.toString(), so the helper and the tests run the
 * same code: keep it self-contained (no imports, no closures, no inner functions, no `require`; the file system is passed in).
 */
export function isPlainScriptArg(a: string, statSync: (file: string) => { isFile(): boolean }): boolean {
	if (/^[\\/]{2}/.test(a)) return false; // UNC / network path
	if (/(^|[\\/])\.\.([\\/]|$)/.test(a)) return false; // any ".." segment
	if (/[\s'"():]/.test(a.replace(/^[A-Za-z]:/, ""))) return false; // prompts contain spaces, quotes, parens or colons
	if (!/\.(?:c|m)?js$/i.test(a)) return false;
	try { return statSync(a).isFile(); } catch (e) { return false; }
}

/**
 * How ssh reaches the prompt bridge.
 *  - "node": SSH_ASKPASS runs a small script (askpass.cjs) with a node runtime. Used with a real node (tests), with the VS Code
 *    extension host and with an unpackaged Electron, whose stock binary still honours ELECTRON_RUN_AS_NODE.
 *  - "app": the packaged desktop app, whose Electron fuses runAsNode and enableNodeOptionsEnvironmentVariable are off, so its
 *    executable cannot act as node. No script file, no NODE_OPTIONS, no ELECTRON_RUN_AS_NODE:
 *      Windows: ssh starts oc-askpass.exe, a tiny program shipped beside the app (apps/desktop/src/askpass/OcAskpass.cs).
 *        The app executable cannot answer there: every Electron main process on Windows prints a line break before any
 *        JavaScript runs, and ssh keeps only the first line its askpass program prints.
 *      elsewhere: a sh launcher starts the app executable in a helper mode that asks the bridge and exits before the app
 *        starts (apps/desktop/src/askpassHelper.ts).
 */
export type AskpassLauncherKind = "node" | "app";

/** Command-line switch that puts the desktop executable into askpass helper mode (added by the POSIX launcher script). */
export const ASKPASS_SWITCH = "--opencursor-askpass";

/** Where the packaged Windows app keeps oc-askpass.exe ("extraResources" in apps/desktop/package.json). */
export function nativeHelperPath(proc: { resourcesPath?: string } = process as never): string | undefined {
	return proc.resourcesPath ? path.join(proc.resourcesPath, "askpass", "oc-askpass.exe") : undefined;
}

/** "app" only inside the main process of a packaged Electron app; everything else can run askpass.cjs with its own runtime. */
export function defaultLauncherKind(proc: { versions: Record<string, string | undefined>; type?: string; defaultApp?: boolean } = process as never): AskpassLauncherKind {
	return proc.versions.electron && proc.type === "browser" && !proc.defaultApp ? "app" : "node";
}

/** True for a pipe/socket path this module creates. The helper connects nowhere else, whatever its environment says. */
export function isAskpassPipePath(value: unknown, platform: NodeJS.Platform = process.platform): value is string {
	if (typeof value !== "string") return false;
	if (platform === "win32") return /^\\\\\.\\pipe\\oc-askpass-[0-9a-f]{12}$/.test(value);
	return /^\/(?:[^/\0]+\/)*oc-ap-[0-9a-f]{12}\.sock$/.test(value) && !/(?:^|\/)\.\.?(?:\/|$)/.test(value);
}

/** True for a token made by `AskpassServer.register`. */
export function isAskpassToken(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{36}$/.test(value); }

/**
 * The POSIX launcher for "app" mode. ssh passes the prompt (free text, partly chosen by the server) as $1: it is copied into
 * an environment variable by a plain assignment (no word splitting, no globbing, no eval) and never reaches the app's command
 * line, where Chromium would read a leading "--" as one of its own switches. The fixed switches keep the short-lived helper
 * from needing a display.
 */
export function appLauncherScript(): string {
	return `#!/bin/sh\nOC_ASKPASS_PROMPT=$1\nexport OC_ASKPASS_PROMPT\nexec "$OC_ASKPASS_APP" ${ASKPASS_SWITCH} --ozone-platform=headless --disable-gpu\n`;
}

const HELPER_JS = `"use strict";
// Preloaded into every node process that inherits NODE_OPTIONS (a node-based ssh/ProxyCommand): leave those alone.
// An askpass call has the prompt, never a plain local script path, as its first argument. The prompt is server-controlled
// text (keyboard-interactive), so only an argument that looks like one local .js/.cjs/.mjs path counts as a script.
const preloaded = process.env.OC_ASKPASS_PRELOAD === "1";
const isPlainScriptArg = ${isPlainScriptArg.toString()};
function realScript() {
  if (!process.argv[1]) return false;
  let raw;
  try { process.report.excludeEnv = true; raw = process.report.getReport().header.commandLine; } catch (e) { return false; }
  if (!Array.isArray(raw) || raw.length < 2) return false;
  return isPlainScriptArg(String(raw[1]), require("fs").statSync);
}
if (preloaded && realScript()) return;
if (preloaded) {
  // Node would go on to load the prompt text as a script path, so finish synchronously: run this helper in a child
  // (argv, not a shell, so the prompt is passed byte for byte) and exit with its result.
  // process.argv[1] was already resolved against the cwd by node (and "/" -> "\\", ".." collapsed), so the exact
  // prompt text is read from the diagnostic report's unmodified command line.
  let raw;
  try { process.report.excludeEnv = true; raw = process.report.getReport().header.commandLine; } catch (e) { /* unavailable */ }
  if (!Array.isArray(raw) || raw.length < 2) process.exit(1);
  const r = require("child_process").spawnSync(process.execPath, [__filename, raw.slice(1).join(" ")], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "", OC_ASKPASS_PRELOAD: "0" } });
  if (r.stdout) process.stdout.write(r.stdout);
  process.exit(typeof r.status === "number" ? r.status : 1);
}
const net = require("net");
const pipe = process.env.OC_ASKPASS_PIPE;
const token = process.env.OC_ASKPASS_TOKEN;
if (!pipe || !token) process.exit(2);
const prompt = process.argv.slice(2).join(" ");
const sock = net.connect(pipe);
let buf = "";
sock.on("connect", () => sock.write(JSON.stringify({ token, prompt }) + "\\n"));
sock.on("data", (d) => {
  buf += d.toString("utf8");
  const i = buf.indexOf("\\n");
  if (i < 0) return;
  let r; try { r = JSON.parse(buf.slice(0, i)); } catch { process.exit(1); }
  if (r && typeof r.answer === "string") { process.stdout.write(r.answer + "\\n"); process.exit(0); }
  process.exit(1);
});
sock.on("error", () => process.exit(1));
sock.on("close", () => process.exit(1));
`;

/**
 * Loopback-only prompt bridge. ssh spawns the helper (SSH_ASKPASS) which connects here with a one-time
 * token; the answer comes from the in-window prompt host and is written only to ssh's stdin pipe.
 */
export class AskpassServer {
	private server: net.Server | undefined;
	private readonly attempts = new Map<string, { attempt: AskpassAttempt; used: number }>();
	pipePath = "";
	launcher = "";

	/**
	 * `nodePath` is a node runtime ("node") or the packaged app executable ("app"). `kind` defaults to what this process is
	 * (see `defaultLauncherKind`). `helperExe` is the Windows askpass program of "app" mode (default: the one shipped with the app).
	 */
	constructor(private readonly dir: string, private readonly nodePath = process.execPath, readonly kind: AskpassLauncherKind = defaultLauncherKind(), private readonly helperExe = nativeHelperPath()) {}

	async start(): Promise<void> {
		if (this.server) return;
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const id = randomBytes(6).toString("hex");
		this.pipePath = process.platform === "win32" ? `\\\\.\\pipe\\oc-askpass-${id}` : path.join(fs.existsSync("/tmp") ? "/tmp" : os.tmpdir(), `oc-ap-${id}.sock`);
		this.writeHelpers();
		this.server = net.createServer((sock) => this.onConnection(sock));
		await new Promise<void>((resolve, reject) => {
			this.server!.once("error", reject);
			this.server!.listen(this.pipePath, () => { this.server!.off("error", reject); resolve(); });
		});
		if (process.platform !== "win32") { try { fs.chmodSync(this.pipePath, 0o600); } catch { /* best effort */ } }
	}

	private writeHelpers(): void {
		const js = path.join(this.dir, "askpass.cjs");
		const write = (file: string, content: string, mode: number) => {
			let same = false;
			try { same = fs.readFileSync(file, "utf8") === content; } catch { /* new */ }
			if (!same) fs.writeFileSync(file, content, { mode });
		};
		if (this.kind === "app") {
			// Nothing in this mode runs a script: drop the one an earlier version (or an unpackaged run on the same data folder) left.
			try { fs.unlinkSync(js); } catch { /* none */ }
			if (process.platform === "win32") {
				// A real program, started by ssh with the prompt as its only argument (no .cmd/.bat: cmd.exe would re-parse the prompt).
				// Without it ssh cannot ask anything: connections that need a password, a passphrase or a host-key answer fail.
				this.launcher = this.helperExe ?? path.join(this.dir, "oc-askpass.exe");
				if (!fs.existsSync(this.launcher)) console.error(`OpenCursor: the ssh askpass program is missing (${this.launcher}); SSH password and host-key prompts will not work.`);
			} else {
				this.launcher = path.join(this.dir, "askpass.sh");
				write(this.launcher, appLauncherScript(), 0o700);
				try { fs.chmodSync(this.launcher, 0o700); } catch { /* best effort */ }
			}
			return;
		}
		write(js, HELPER_JS, 0o700);
		if (process.platform === "win32") {
			// No .cmd/.bat launcher: the prompt text comes from the remote server and must never pass through cmd.exe
			// (metacharacters would be re-parsed). node is run directly and preloads askpass.cjs, see `register`.
			this.launcher = this.nodePath;
		} else {
			this.launcher = path.join(this.dir, "askpass.sh");
			write(this.launcher, `#!/bin/sh\nexec "$OC_NODE" "$(dirname "$0")/askpass.cjs" "$@"\n`, 0o700);
		}
	}

	private onConnection(sock: net.Socket): void {
		let buf = "";
		sock.setEncoding("utf8");
		sock.on("error", () => { /* helper died */ });
		sock.on("data", (chunk: string) => {
			buf += chunk;
			if (buf.length > 16384) { sock.destroy(); return; }
			const i = buf.indexOf("\n");
			if (i < 0) return;
			let msg: { token?: unknown; prompt?: unknown };
			try { msg = JSON.parse(buf.slice(0, i)); } catch { sock.destroy(); return; }
			buf = "";
			const entry = typeof msg.token === "string" ? this.attempts.get(msg.token) : undefined;
			if (!entry || typeof msg.prompt !== "string") { sock.end(JSON.stringify({ cancel: true }) + "\n"); return; }
			entry.used++;
			if (entry.used > (entry.attempt.maxPrompts ?? 6)) { sock.end(JSON.stringify({ cancel: true }) + "\n"); return; }
			entry.attempt.ask(classifyPrompt(msg.prompt)).then(
				(answer) => sock.end(JSON.stringify(typeof answer === "string" ? { answer } : { cancel: true }) + "\n"),
				() => sock.end(JSON.stringify({ cancel: true }) + "\n"),
			);
		});
	}

	/** Environment for one spawned ssh. Call `dispose` when that ssh exits. */
	register(attempt: AskpassAttempt): { env: Record<string, string>; dispose(): void } {
		if (!this.server) throw new Error("Askpass server is not running");
		const token = randomBytes(18).toString("hex");
		// Questions asked later (from the helper's socket) keep the async context of whoever started the connection,
		// so a test started from the Settings dialog asks inside the Settings dialog.
		const context = new AsyncResource("oc-askpass");
		this.attempts.set(token, { attempt: { ...attempt, ask: (prompt) => context.runInAsyncScope(() => attempt.ask(prompt)) }, used: 0 });
		const win = process.platform === "win32";
		const dispose = () => { this.attempts.delete(token); };
		const common = { SSH_ASKPASS: this.launcher, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || ":0", OC_ASKPASS_PIPE: this.pipePath, OC_ASKPASS_TOKEN: token };
		// Packaged app: no node runtime is involved, so nothing here asks any program to preload or run a script.
		if (this.kind === "app") return { env: { ...common, ...(win ? {} : { OC_ASKPASS_APP: this.nodePath }) }, dispose };
		return {
			env: {
				...(win ? { NODE_OPTIONS: `--require "${path.join(this.dir, "askpass.cjs").split("\\").join("/")}"`, OC_ASKPASS_PRELOAD: "1" } : {}),
				SSH_ASKPASS: this.launcher,
				SSH_ASKPASS_REQUIRE: "force",
				DISPLAY: process.env.DISPLAY || ":0",
				OC_NODE: this.nodePath,
				ELECTRON_RUN_AS_NODE: "1",
				OC_ASKPASS_PIPE: this.pipePath,
				OC_ASKPASS_TOKEN: token,
			},
			dispose,
		};
	}

	get activeAttempts(): number { return this.attempts.size; }

	async stop(): Promise<void> {
		const s = this.server;
		this.server = undefined;
		this.attempts.clear();
		if (!s) return;
		await new Promise<void>((resolve) => s.close(() => resolve()));
		if (process.platform !== "win32") { try { fs.unlinkSync(this.pipePath); } catch { /* gone */ } }
	}
}
