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

	constructor(private readonly dir: string, private readonly nodePath = process.execPath) {}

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
			dispose: () => { this.attempts.delete(token); },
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
