/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { AskpassServer, ClassifiedPrompt } from "./askpass";
import { buildSshArgs, withCommand, type HostTarget } from "./argv";
import { classifySshFailure, trimLog } from "./classify";
import { shq, viaSh } from "./quote";
import { launcherFor } from "./sshBinary";
import { SshError, type ConnectionState, type ExecResult, type RunOptions, type ServerInfo, type SshErrorInfo, type WorkspaceExec } from "./types";

/** Answers interactive ssh prompts (password, passphrase, host key). Implemented with the in-window prompt host. */
export interface PromptPort {
	answer(prompt: ClassifiedPrompt, hostLabel: string): Promise<string | undefined>;
}

export interface ConnectionDeps {
	sshPath(): string | undefined;
	configPath(): string | undefined;
	appKnownHosts: string;
	controlDir?: string;
	askpass?: AskpassServer;
	port?: PromptPort;
	platform?: NodeJS.Platform;
	/** Extra environment for every ssh child (tests isolate HOME/SSH_AUTH_SOCK here). */
	extraEnv?(): Record<string, string>;
	rememberSecrets?(): boolean;
	maxConcurrent?(): number;
	/** Completes a host-key prompt whose text lost its fingerprint lines. */
	fingerprintLookup?(host: string, port: number): Promise<{ keyType?: string; fingerprint?: string } | undefined>;
	/** Identity files ssh offers for a config alias (from `ssh -G`); a saved host's own IdentityFile and the default ~/.ssh/id_* names are always included. */
	identityFiles?(target: HostTarget): Promise<string[]>;
	healthIntervalMs?: number;
	backoffMs?: number[];
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const PID_MARK = "__OC_PID__";
/** Scripts longer than this are sent on stdin (`sh -s`) rather than as one argv element. */
const LONG_COMMAND = 8000;

export const PROBE_SCRIPT = [
	'printf "%s\\n" "$HOME"',
	"uname -s",
	'printf "%s\\n" "${SHELL:-sh}"',
	"for c in rg git find bash; do command -v $c >/dev/null 2>&1 && echo \"has:$c\"; done",
	"stat -c %F / >/dev/null 2>&1 && echo has:gnustat",
	"true",
].join("; ");

export function parseProbe(stdout: string): ServerInfo {
	const lines = stdout.split(/\r?\n/);
	const has = new Set(lines.filter((l) => l.startsWith("has:")).map((l) => l.slice(4)));
	return {
		home: lines[0] || "/",
		os: lines[1] || "unknown",
		shell: lines[2] || "sh",
		caps: { gnuStat: has.has("gnustat"), rg: has.has("rg"), git: has.has("git"), find: has.has("find"), bash: has.has("bash") },
	};
}

export class HostConnection extends EventEmitter implements WorkspaceExec {
	state: ConnectionState = { status: "disconnected", since: Date.now() };
	private children = new Set<ChildProcess>();
	private active = 0;
	private queue: { wake(): void; reject(e: unknown): void }[] = [];
	private reconnectTimer: NodeJS.Timeout | undefined;
	private healthTimer: NodeJS.Timeout | undefined;
	private lastOk = 0;
	private secrets = new Map<string, string>();
	private jobs = new WeakMap<ChildProcess, { pid?: number; settled: boolean }>();
	private disposed = false;

	constructor(readonly target: HostTarget, private readonly deps: ConnectionDeps) { super(); }

	get label(): string {
		const s = this.target.saved;
		return `${s?.user ? s.user + "@" : ""}${this.target.alias}`;
	}

	private set(next: Partial<ConnectionState> & { status: ConnectionState["status"] }): void {
		this.state = { ...this.state, error: undefined, ...next, since: next.status === this.state.status ? this.state.since : Date.now() };
		this.emit("state", this.state);
	}

	private launch(args: string[], env: Record<string, string>): ChildProcess {
		const bin = this.deps.sshPath();
		if (!bin) {
			const err = Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" });
			throw new SshError(classifySshFailure("", { spawnError: err.message }));
		}
		const l = launcherFor(bin);
		return spawn(l.cmd, [...l.prefix, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...l.env, ...(this.deps.extraEnv?.() ?? {}), ...env } });
	}

	private hasCachedSecrets(): boolean { return this.secrets.size > 0; }

	/** True when `keyPath` is one of the identity files this connection offers (saved IdentityFile, ssh's default key names, or the config's IdentityFile entries). */
	private async offersIdentity(keyPath: string | undefined): Promise<boolean> {
		if (!keyPath) return false;
		const env = this.deps.extraEnv?.() ?? {};
		const home = env.HOME || env.USERPROFILE || os.homedir();
		const norm = (p: string) => { const full = path.resolve(/^~(?:[\\/]|$)/.test(p) ? path.join(home, p.slice(1)) : p); return (this.deps.platform ?? process.platform) === "win32" ? full.toLowerCase() : full; };
		const offered = new Set<string>(["id_rsa", "id_ecdsa", "id_ecdsa_sk", "id_ed25519", "id_ed25519_sk", "id_dsa", "id_xmss"].map((n) => norm(path.join(home, ".ssh", n))));
		if (this.target.saved?.identityFile) offered.add(norm(this.target.saved.identityFile));
		try { for (const file of await this.deps.identityFiles?.(this.target) ?? []) offered.add(norm(file)); } catch { /* the defaults and the saved key still apply */ }
		return offered.has(norm(keyPath));
	}

	/** Start one ssh child. `interactive` children may prompt through the in-window dialogs. */
	spawnSsh(remoteCommand: string | undefined, o: { interactive: boolean; verbose?: boolean; tty?: boolean; purpose?: "exec" | "tty" | "probe" | "test" }): { proc: ChildProcess; dispose(): void } {
		const cached = this.hasCachedSecrets();
		const purpose = o.purpose ?? (o.tty ? "tty" : o.verbose ? "test" : "exec");
		const batch = !o.interactive && !cached;
		const args = withCommand(buildSshArgs(this.target, {
			purpose, batch, verbose: o.verbose, platform: this.deps.platform, appKnownHosts: this.deps.appKnownHosts,
			controlDir: this.deps.controlDir, configPath: this.deps.configPath(),
		}), this.target.alias, remoteCommand);
		let env: Record<string, string> = {};
		let dispose = () => {};
		const askpass = this.deps.askpass;
		if (askpass && (o.interactive || cached)) {
			const reg = askpass.register({
				hostId: this.target.id,
				maxPrompts: 4,
				ask: async (asked) => {
					// A passphrase prompt is only trusted when it names an identity file this connection really offers: text that merely
					// looks like one (a server's keyboard-interactive prompt) is shown as a server prompt and never remembered.
					const prompt = asked.kind === "passphrase" && !(await this.offersIdentity(asked.keyPath)) ? { ...asked, kind: "keyboard" as const, keyPath: undefined } : asked;
					// Only real passphrase/password prompts are cached or replayed.
					const cacheable = prompt.kind === "passphrase" || prompt.kind === "password";
					const key = `${prompt.kind}:${prompt.keyPath ?? prompt.text}`;
					const hit = cacheable ? this.secrets.get(key) : undefined;
					if (hit !== undefined) return hit;
					if (!o.interactive) return prompt.kind === "hostkey" ? "no" : undefined;
					// Fallback only for a saved host that connects directly (its HostName/Port are known and no jump host or
					// proxy sits in between); a config host's real endpoint is unknown here, so no fingerprint is guessed for it.
					const direct = this.target.saved && !this.target.saved.proxyJump;
					if (prompt.kind === "hostkey" && !prompt.fingerprint && this.deps.fingerprintLookup && direct) {
						const found = await this.deps.fingerprintLookup(this.target.saved!.hostName, this.target.saved!.port ?? 22).catch(() => undefined);
						if (found) { prompt.fingerprint = found.fingerprint; prompt.keyType ??= found.keyType; }
					}
					const value = await this.deps.port?.answer(prompt, this.label);
					if (cacheable && value !== undefined && prompt.secret && this.deps.rememberSecrets?.()) this.secrets.set(key, value);
					return value;
				},
			});
			env = reg.env;
			dispose = reg.dispose;
		}
		const proc = this.launch(args, env);
		this.children.add(proc);
		const done = () => { this.children.delete(proc); dispose(); };
		proc.once("close", done);
		proc.once("error", done);
		return { proc, dispose };
	}

	private acquire(signal?: AbortSignal): Promise<void> {
		const max = this.deps.maxConcurrent?.() ?? 4;
		if (this.active < max) { this.active++; return Promise.resolve(); }
		return new Promise<void>((resolve, reject) => {
			const entry = {
				wake: () => { signal?.removeEventListener("abort", onAbort); this.active++; resolve(); },
				reject: (e: unknown) => { signal?.removeEventListener("abort", onAbort); reject(e); },
			};
			const onAbort = () => { const i = this.queue.indexOf(entry); if (i >= 0) this.queue.splice(i, 1); reject(Object.assign(new Error("aborted: remote command cancelled"), { name: "AbortError" })); };
			signal?.addEventListener("abort", onAbort, { once: true });
			this.queue.push(entry);
		});
	}
	private release(): void {
		this.active--;
		const next = this.queue.shift();
		if (next) next.wake();
	}

	private wrapScript(command: string, o: { cwd?: string; env?: Record<string, string> }): string {
		let script = command;
		if (o.env) script = Object.entries(o.env).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => `export ${k}=${shq(v)};`).join(" ") + " " + script;
		if (o.cwd) script = `cd -- ${shq(o.cwd)} && { ${script}\n}`;
		return script;
	}

	/** Run one command to completion (output captured, capped). Throws SshError when the connection itself fails. */
	async run(command: string, o: RunOptions = {}): Promise<ExecResult> {
		if (this.disposed) throw new SshError({ kind: "lost", message: `SSH connection to ${this.label} is closed.` }, "ECONNRESET");
		o.signal?.throwIfAborted();
		await this.acquire(o.signal);
		try {
			o.signal?.throwIfAborted();
			if (this.disposed) throw new SshError({ kind: "cancelled", message: `SSH connection to ${this.label} was closed.` }, "ECONNRESET");
			const script = this.wrapScript(command, o);
			// A very long command line can exceed the OS limit (Windows ~32K): send the script on stdin instead.
			if (script.length > LONG_COMMAND && o.stdin === undefined) return await this.runNow("sh -s", { ...o, stdin: `__oc_run() {\n${script}\n}\n__oc_run </dev/null\nexit $?\n` }, false);
			return await this.runNow(viaSh(script), o, false);
		} finally { this.release(); }
	}

	private runNow(remote: string, o: RunOptions, interactive: boolean, verbose = false): Promise<ExecResult> {
		const max = o.maxBytes ?? DEFAULT_MAX_BYTES;
		return new Promise<ExecResult>((resolve, reject) => {
			let child: ChildProcess;
			try { child = this.spawnSsh(remote, { interactive, verbose }).proc; } catch (e) { reject(e); return; }
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			let outLen = 0, errLen = 0, truncated = false, finished = false, timedOut = false, aborted = false;
			const timer = setTimeout(() => { timedOut = true; child.kill(); }, o.timeoutMs ?? 60_000);
			const onAbort = () => { aborted = true; child.kill(); };
			o.signal?.addEventListener("abort", onAbort, { once: true });
			child.stdout!.on("data", (d: Buffer) => {
				if (outLen >= max) return;
				outLen += d.length;
				if (outLen > max) { truncated = true; out.push(d.subarray(0, d.length - (outLen - max))); child.kill(); } else out.push(d);
			});
			child.stderr!.on("data", (d: Buffer) => { if (errLen < 65536) { err.push(d); errLen += d.length; } });
			child.stdin!.on("error", () => { /* remote closed early */ });
			if (o.stdin !== undefined) child.stdin!.end(o.stdin); else child.stdin!.end();
			const finish = (fn: () => void) => { if (finished) return; finished = true; clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); fn(); };
			child.once("error", (e) => finish(() => reject(new SshError(classifySshFailure("", { spawnError: String((e as any)?.message ?? e) })))));
			child.once("close", (code, signal) => finish(() => {
				const stderr = Buffer.concat(err);
				const stdout = Buffer.concat(out);
				if (aborted) { reject(Object.assign(new Error("aborted: remote command cancelled"), { name: "AbortError" })); return; }
				if (timedOut) { reject(new SshError({ kind: "timeout", message: `Remote command timed out after ${Math.round((o.timeoutMs ?? 60_000) / 1000)}s.` }, "ETIMEDOUT")); return; }
				if (code === 255 && !truncated) {
					const info = classifySshFailure(stderr.toString("utf8"));
					if (info.kind !== "unknown" || /^ssh:|Connection to .* closed/.test(stderr.toString("utf8"))) {
						this.onConnectionFailure(info);
						reject(new SshError({ ...info, message: info.kind === "lost" || info.kind === "timeout" ? `SSH connection to ${this.label} lost; reconnecting. Retry the command; files already written were not rolled back.` : info.message }, "ECONNRESET"));
						return;
					}
				}
				this.lastOk = Date.now();
				resolve({ stdout, stderr, code, signal: signal ?? undefined, truncated });
			}));
		});
	}

	/** Long-lived streaming job (Shell tool). Reports the remote pid first so cancel can kill the tree. */
	spawn(command: string, o: { cwd: string; env?: Record<string, string>; tty?: { cols: number; rows: number }; login?: boolean }): ChildProcess {
		const envPrefix = Object.entries({ TERM: o.tty ? "xterm-256color" : "dumb", ...(o.env ?? {}) }).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => `export ${k}=${shq(v)};`).join(" ");
		const script = `cd -- ${shq(o.cwd)} || exit 1; ${envPrefix} printf '${PID_MARK}%s\\n' "$$" >&2; if command -v bash >/dev/null 2>&1; then exec bash ${o.login === false ? "-c" : "-lc"} ${shq(command)}; else exec sh -c ${shq(command)}; fi`;
		const { proc } = this.spawnSsh(viaSh(script), { interactive: false, tty: !!o.tty });
		const state = { pid: undefined as number | undefined, settled: false };
		this.jobs.set(proc, state);
		// Strip the pid header off stderr and expose a clean stream.
		const clean = new PassThrough();
		let header = "";
		let seen = false;
		proc.stderr!.on("data", (d: Buffer) => {
			if (seen) { clean.write(d); return; }
			header += d.toString("utf8");
			const nl = header.indexOf("\n");
			if (nl < 0) { if (header.length > 4096) { seen = true; clean.write(header); } return; }
			seen = true;
			const first = header.slice(0, nl);
			const rest = header.slice(nl + 1);
			const m = first.startsWith(PID_MARK) ? Number(first.slice(PID_MARK.length)) : NaN;
			if (Number.isInteger(m)) { state.pid = m; if (rest) clean.write(rest); }
			else clean.write(header);
		});
		proc.stderr!.on("end", () => clean.end());
		Object.defineProperty(proc, "stderr", { value: clean, configurable: true });
		proc.once("close", (code) => {
			state.settled = true;
			if (code === 255) this.onConnectionFailure({ kind: "lost", message: "connection closed" });
			else this.lastOk = Date.now();
		});
		return proc;
	}

	/** Terminate the remote process tree behind a spawned job. No-op when the job already ended on its own. */
	async killRemote(proc: ChildProcess): Promise<boolean> {
		const job = this.jobs.get(proc);
		if (!job || !job.pid) return true;
		if (job.settled && proc.exitCode !== null && proc.exitCode !== 255 && !proc.signalCode) return true;
		const pid = job.pid;
		const script = `kill_tree() { for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done; kill -"$2" "$1" 2>/dev/null; }; kill_tree ${pid} TERM; sleep 1; kill_tree ${pid} KILL; true`;
		try {
			const r = await this.runNow(viaSh(script), { timeoutMs: 8000 }, false);
			return r.code === 0;
		} catch { return false; }
	}

	// ----------------------------------------------------------------- state machine

	async connect(): Promise<ConnectionState> {
		if (this.state.status === "connected") return this.state;
		this.disposed = false;
		this.clearTimers();
		this.set({ status: "connecting" });
		const started = Date.now();
		try {
			const r = await this.runNow(viaSh(PROBE_SCRIPT), { timeoutMs: 120_000 }, true);
			if (r.code !== 0) throw new SshError(classifySshFailure(r.stderr.toString("utf8")));
			this.lastOk = Date.now();
			this.set({ status: "connected", serverInfo: parseProbe(r.stdout.toString("utf8")), latencyMs: Date.now() - started });
			this.startHealth();
		} catch (e) {
			const info: SshErrorInfo = e instanceof SshError ? e.info : { kind: "unknown", message: String((e as Error)?.message ?? e) };
			this.set({ status: "failed", error: info });
		}
		return this.state;
	}

	private startHealth(): void {
		this.clearHealth();
		const every = this.deps.healthIntervalMs ?? 45_000;
		if (every <= 0) return;
		this.healthTimer = setInterval(() => {
			if (this.state.status !== "connected" || Date.now() - this.lastOk < every / 2) return;
			this.runNow(viaSh("true"), { timeoutMs: 10_000 }, false).catch(() => { /* onConnectionFailure already ran */ });
		}, every);
		this.healthTimer.unref?.();
	}
	private clearHealth(): void { if (this.healthTimer) clearInterval(this.healthTimer); this.healthTimer = undefined; }
	private clearTimers(): void { this.clearHealth(); if (this.reconnectTimer) clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }

	private onConnectionFailure(info: SshErrorInfo): void {
		if (this.disposed) return;
		if (this.state.status === "connected") {
			this.set({ status: "reconnecting", error: info, serverInfo: this.state.serverInfo });
			this.scheduleReconnect(0);
		}
	}

	private scheduleReconnect(attempt: number): void {
		const delays = this.deps.backoffMs ?? [1000, 2000, 4000, 8000, 15000];
		const delay = delays[Math.min(attempt, delays.length - 1)];
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = setTimeout(async () => {
			if (this.state.status !== "reconnecting") return;
			try {
				const r = await this.runNow(viaSh("true"), { timeoutMs: 12_000 }, false);
				if (r.code === 0) {
					this.lastOk = Date.now();
					this.set({ status: "connected", serverInfo: this.state.serverInfo });
					return;
				}
			} catch (e) {
				const info = e instanceof SshError ? e.info : undefined;
				if (info && (info.kind === "auth" || info.kind === "hostkey-changed" || info.kind === "hostkey-unknown" || info.kind === "key-passphrase")) {
					this.set({ status: "failed", error: { ...info, hint: "Click Reconnect to sign in again." }, serverInfo: this.state.serverInfo });
					return;
				}
			}
			if (this.state.status === "reconnecting") {
				if (attempt >= 11) this.set({ status: "failed", error: { kind: "lost", message: `Could not reconnect to ${this.label}.`, hint: "Click Reconnect to try again." }, serverInfo: this.state.serverInfo });
				else this.scheduleReconnect(attempt + 1);
			}
		}, delay);
		this.reconnectTimer.unref?.();
	}

	async disconnect(): Promise<void> {
		this.disposed = true;
		this.clearTimers();
		for (const c of this.children) { try { c.kill(); } catch { /* gone */ } }
		this.children.clear();
		for (const w of this.queue.splice(0)) w.reject(new SshError({ kind: "cancelled", message: `SSH connection to ${this.label} was closed.` }, "ECONNRESET"));
		this.secrets.clear();
		if (this.deps.controlDir && (this.deps.platform ?? process.platform) !== "win32" && this.deps.sshPath()) {
			try {
				const args = [...buildSshArgs(this.target, { purpose: "exec", batch: true, platform: this.deps.platform, appKnownHosts: this.deps.appKnownHosts, controlDir: this.deps.controlDir, configPath: this.deps.configPath() }), "-O", "exit", "--", this.target.alias];
				const l = launcherFor(this.deps.sshPath()!);
				spawn(l.cmd, [...l.prefix, ...args], { windowsHide: true, stdio: "ignore", env: { ...process.env, ...l.env } }).on("error", () => {});
			} catch { /* best effort */ }
		}
		if (this.state.status !== "disconnected") this.set({ status: "disconnected" });
	}

	/** Verbose single attempt used by the Test flow. */
	testRun(remoteCommand: string, o: { onStderrLine?: (line: string) => void; signal?: AbortSignal; timeoutMs?: number }): Promise<{ result: ExecResult; log: string }> {
		return new Promise((resolve, reject) => {
			let child: ChildProcess;
			try { child = this.spawnSsh(remoteCommand, { interactive: true, verbose: true, purpose: "test" }).proc; } catch (e) { reject(e); return; }
			const out: Buffer[] = [];
			const logParts: string[] = [];
			let buf = "";
			const flush = (final = false) => {
				const parts = buf.split(/\r?\n/);
				buf = final ? "" : parts.pop() ?? "";
				for (const line of final ? parts.concat(buf ? [buf] : []) : parts) { if (line) { logParts.push(line); o.onStderrLine?.(line); } }
			};
			const timer = setTimeout(() => child.kill(), o.timeoutMs ?? 120_000);
			const onAbort = () => child.kill();
			o.signal?.addEventListener("abort", onAbort, { once: true });
			child.stdout!.on("data", (d: Buffer) => { if (out.reduce((n, b) => n + b.length, 0) < 65536) out.push(d); });
			child.stderr!.on("data", (d: Buffer) => { buf += d.toString("utf8"); flush(); });
			child.stdin!.on("error", () => {});
			child.stdin!.end();
			child.once("error", (e) => { clearTimeout(timer); reject(new SshError(classifySshFailure("", { spawnError: String((e as any)?.message ?? e) }))); });
			child.once("close", (code, signal) => {
				clearTimeout(timer);
				o.signal?.removeEventListener("abort", onAbort);
				flush(true);
				resolve({ result: { stdout: Buffer.concat(out), stderr: Buffer.alloc(0), code, signal: signal ?? undefined, truncated: false }, log: trimLog(logParts.join("\n")) });
			});
		});
	}
}
