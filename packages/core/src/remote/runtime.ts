/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { AskpassServer } from "./askpass";
import type { HostTarget } from "./argv";
import { configSignature, defaultConfigPath, scanConfigHosts } from "./configHosts";
import { HostConnection, type PromptPort } from "./connection";
import { ALIAS_RE, HostStore } from "./hostStore";
import { DEFAULT_SSH_SETTINGS, type SshSettings } from "./messages";
import { shq } from "./quote";
import { RemoteFs, errnoFrom } from "./fs";
import { resolveHost } from "./resolve";
import { lookupFingerprint } from "./hostKeys";
import { detectSsh, locateBinary, type SshBinaryInfo } from "./sshBinary";
import { formatRemoteRef, HOST_HOME_PATH, parseRemoteRef, type RemoteHostLabel } from "./ref";
import { SshError, type ConnectionState, type ExecResult, type RemoteScope, type RunOptions, type SavedSshHost, type SshHostSummary, type WorkspaceExec } from "./types";

const HOST_ID_RE = /^(cfg|saved):[^\s\0]{1,200}$/;

/** A real directory (not a link) owned by the current user that nobody else can enter: the only place ControlMaster sockets may live. */
export function isPrivateOwnDirectory(st: Pick<fs.Stats, "isDirectory" | "isSymbolicLink" | "uid" | "mode">, uid: number | undefined): boolean {
	return st.isDirectory() && !st.isSymbolicLink() && (uid === undefined || st.uid === uid) && (st.mode & 0o077) === 0;
}

let tempControlDir: string | undefined;
/** Created once per process with an unpredictable name (mkdtemp makes it 0700); undefined when the temp dir is not writable. */
function privateTempControlDir(): string | undefined {
	if (tempControlDir && fs.existsSync(tempControlDir)) return tempControlDir;
	try { tempControlDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-ssh-")); } catch { tempControlDir = undefined; }
	return tempControlDir;
}

export interface RuntimeInit {
	/** Directory that holds hosts.json, known_hosts, settings.json, askpass helpers. Usually `<data>/ssh`. */
	dataDir: string;
	prompts?: PromptPort;
	/** Test/CI isolation: extra env for every ssh child (HOME, SSH_AUTH_SOCK ...). */
	extraEnv?: Record<string, string>;
	platform?: NodeJS.Platform;
	healthIntervalMs?: number;
	backoffMs?: number[];
	/** Start the askpass bridge (needs a running event loop, skipped in some unit tests). Default true. */
	askpass?: boolean;
	nodePath?: string;
	/** Test/smoke only: in-memory ssh binary / config overrides. Never written to settings.json. */
	testOverrides?: { binaryPath?: string; configPath?: string };
	/** Override the ssh-keyscan based lookup (tests). */
	fingerprintLookup?: ConstructorParameters<typeof HostConnection>[1]["fingerprintLookup"];
}

let current: RemoteRuntime | undefined;
export function getRemoteRuntime(): RemoteRuntime | undefined { return current; }
export function setRemoteRuntime(rt: RemoteRuntime | undefined): void { current = rt; }

export async function initRemoteRuntime(init: RuntimeInit): Promise<RemoteRuntime> {
	if (current) await current.dispose();
	const rt = new RemoteRuntime(init);
	await rt.start();
	current = rt;
	return rt;
}
export async function disposeRemote(): Promise<void> {
	const rt = current;
	current = undefined;
	await rt?.dispose();
}

/** Only keeps the connection usable for tools: connects on first use, never pops surprise prompts afterwards. */
class ScopeExec implements WorkspaceExec {
	constructor(private readonly rt: RemoteRuntime, private readonly conn: HostConnection) {}
	private async ready(): Promise<void> { await this.rt.ensureConnected(this.conn); }
	async run(command: string, o?: RunOptions): Promise<ExecResult> { await this.ready(); return this.conn.run(command, o); }
	spawn(command: string, o: Parameters<WorkspaceExec["spawn"]>[1]): ChildProcess {
		const st = this.conn.state.status;
		// "disconnected" still spawns (non-interactive): the run start connects first; a login that needs a prompt then fails cleanly.
		if (st !== "connected" && st !== "disconnected") throw new SshError({ kind: "lost", message: `SSH host ${this.conn.label} is ${st}. Reconnect from the connection chip, then retry.` }, "ECONNRESET");
		return this.conn.spawn(command, o);
	}
	killRemote(proc: ChildProcess): Promise<boolean> { return this.conn.killRemote(proc); }
}

export class RemoteRuntime extends EventEmitter {
	readonly sshDir: string;
	readonly hostStore: HostStore;
	readonly askpass: AskpassServer;
	settings: SshSettings;
	private conns = new Map<string, HostConnection>();
	private binary: SshBinaryInfo | undefined;
	private binaryKey: string | undefined;
	private askpassStarted = false;

	constructor(readonly init: RuntimeInit) {
		super();
		this.sshDir = init.dataDir;
		this.hostStore = new HostStore(init.dataDir);
		this.askpass = new AskpassServer(path.join(init.dataDir, "askpass"), init.nodePath);
		this.settings = this.loadSettings();
	}

	async start(): Promise<void> {
		fs.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
		if (this.init.askpass !== false) { await this.askpass.start(); this.askpassStarted = true; }
	}

	get controlDir(): string | undefined {
		if ((this.init.platform ?? process.platform) === "win32") return undefined;
		let dir: string | undefined = path.join(this.sshDir, "ctl");
		// A long data dir would overflow the unix socket path limit: use one private, unpredictable temp dir per process instead.
		if (dir.length > 60) dir = privateTempControlDir();
		if (!dir) return undefined;
		try {
			fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
			// Another user could have pre-created this directory (or a link to one) to own or intercept the ControlMaster sockets.
			if (!isPrivateOwnDirectory(fs.lstatSync(dir), process.getuid?.())) return undefined;
		} catch { return undefined; }
		return dir;
	}

	// ---------------------------------------------------------------- settings
	private settingsFile(): string { return path.join(this.sshDir, "settings.json"); }
	private loadSettings(): SshSettings {
		try {
			const raw = JSON.parse(fs.readFileSync(this.settingsFile(), "utf8"));
			return this.sanitizeSettings(raw);
		} catch { return { ...DEFAULT_SSH_SETTINGS }; }
	}
	sanitizeSettings(raw: Partial<SshSettings> & Record<string, unknown>, base: SshSettings = DEFAULT_SSH_SETTINGS): SshSettings {
		const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : d);
		const str = (v: unknown) => (typeof v === "string" && v.trim() && !v.includes("\0") ? v.trim().slice(0, 1024) : undefined);
		return {
			binaryPath: "binaryPath" in raw ? str(raw.binaryPath) : base.binaryPath,
			configPath: "configPath" in raw ? str(raw.configPath) : base.configPath,
			rememberPassphrase: typeof raw.rememberPassphrase === "boolean" ? raw.rememberPassphrase : base.rememberPassphrase,
			defaultHostKeyMode: raw.defaultHostKeyMode === "strict" ? "strict" : raw.defaultHostKeyMode === "ask" ? "ask" : base.defaultHostKeyMode,
			maxConcurrent: num(raw.maxConcurrent, base.maxConcurrent, 1, 16),
			keepAliveSec: num(raw.keepAliveSec, base.keepAliveSec, 0, 600),
			controlPersistMin: num(raw.controlPersistMin, base.controlPersistMin, 1, 600),
		};
	}
	updateSettings(patch: Partial<SshSettings>): SshSettings {
		this.settings = this.sanitizeSettings(patch as never, this.settings);
		this.binaryKey = undefined;
		try {
			fs.mkdirSync(this.sshDir, { recursive: true });
			const tmp = `${this.settingsFile()}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(this.settings, null, 2), { mode: 0o600 });
			fs.renameSync(tmp, this.settingsFile());
		} catch { /* settings stay in memory */ }
		return this.settings;
	}

	// ---------------------------------------------------------------- binary / hosts
	get configPath(): string { return this.effConfig || defaultConfigPath(); }
	/** Explicit override only: the default config is read by ssh itself. */
	get configOverride(): string | undefined { return this.effConfig; }
	private get effConfig(): string | undefined { return this.init.testOverrides?.configPath ?? this.settings.configPath; }
	private get effBinary(): string | undefined { return this.init.testOverrides?.binaryPath ?? this.settings.binaryPath; }

	async getBinary(refresh = false): Promise<SshBinaryInfo | undefined> {
		const key = this.effBinary ?? "";
		if (!refresh && this.binaryKey === key) return this.binary;
		this.binary = await detectSsh(this.effBinary);
		this.binaryKey = key;
		return this.binary;
	}
	private sshPathSync(): string | undefined { return this.binary?.path ?? locateBinary("ssh", this.effBinary)?.file; }

	async listHosts(): Promise<{ config: SshHostSummary[]; saved: SavedSshHost[] }> {
		const bin = await this.getBinary();
		const entries = scanConfigHosts({ configPath: this.effConfig });
		const sig = configSignature({ configPath: this.effConfig });
		// One `ssh -G` at a time, with a pause between: starting a process blocks the host's main thread (about 0.3 s each on Windows,
		// measured), so starting one per host at once froze the window for seconds at startup.
		const config: SshHostSummary[] = [];
		const describe = async (e: (typeof entries)[number]): Promise<SshHostSummary> => {
			const base: SshHostSummary = { id: `cfg:${e.alias}`, source: "config", alias: e.alias, sourceFile: e.sourceFile, line: e.line, ...(e.system ? { system: true } : {}) };
			if (!bin) return base;
			try {
				const r = await resolveHost(e.alias, { ssh: bin.path, configPath: this.effConfig, sig, env: this.init.extraEnv });
				return { ...base, hostName: r.hostName, user: r.user, port: r.port, proxyJump: r.proxyJump, identityFile: r.identityFiles[0], ...(r.strictHostKeyChecking === "no" ? { warn: "StrictHostKeyChecking is off in your config" } : {}) };
			} catch { return base; }
		};
		for (const e of entries) {
			const started = Date.now();
			config.push(await describe(e));
			// A cached answer starts no process and needs no pause.
			if (bin && Date.now() - started > 20) await new Promise<void>((resolve) => setTimeout(resolve, 150));
		}
		return { config, saved: this.hostStore.list() };
	}

	/** Synchronous host labels for display (saved hosts with user, config aliases). */
	labelSnapshot(): RemoteHostLabel[] {
		const base: RemoteHostLabel[] = [
			...this.configAliases().map((alias) => ({ id: `cfg:${alias}`, alias })),
			...this.hostStore.list().map((h) => ({ id: h.id, alias: h.alias, user: h.user, hostName: h.hostName })),
		];
		return [...base, ...this.relinkLabels(base)];
	}
	private relinkLabels(base: RemoteHostLabel[]): RemoteHostLabel[] {
		return Object.entries(this.relinks()).flatMap(([from, to]) => { const t = base.find((b) => b.id === to); return t ? [{ ...t, id: from }] : []; });
	}

	configAliases(): string[] { return scanConfigHosts({ configPath: this.effConfig }).map((e) => e.alias); }

	/** The host a (possibly unknown) host id stands for: itself, else the host it was re-linked to. */
	targetFor(hostId: string): HostTarget | undefined {
		const direct = this.directTarget(hostId);
		if (direct) return direct;
		const to = this.relinks()[hostId];
		return to ? this.directTarget(to) : undefined;
	}

	// ---------------------------------------------------------------- re-link (unknown host -> another host)
	private relinkFile(): string { return path.join(this.sshDir, "relink.json"); }
	/** Sessions keep their `ssh://<oldHostId>/...` ref; this map says which host now serves that id. */
	relinks(): Record<string, string> {
		// Cached by file mtime/size: labelSnapshot() and targetFor() call this on every display, so no JSON read per call.
		let sig = "none";
		try { const st = fs.statSync(this.relinkFile()); sig = `${st.mtimeMs}:${st.size}`; } catch { /* no file */ }
		if (this.relinkCache?.sig === sig) return this.relinkCache.links;
		let out: Record<string, string> = {};
		try {
			const raw = JSON.parse(fs.readFileSync(this.relinkFile(), "utf8"));
			for (const [from, to] of Object.entries(raw?.links ?? {})) if (typeof to === "string" && HOST_ID_RE.test(from) && HOST_ID_RE.test(to)) out[from] = to;
		} catch { out = {}; }
		this.relinkCache = { sig, links: out };
		return out;
	}
	private relinkCache?: { sig: string; links: Record<string, string> };
	private writeRelinks(links: Record<string, string>): void {
		fs.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
		const tmp = `${this.relinkFile()}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ version: 1, links }, null, 2), { mode: 0o600 });
		fs.renameSync(tmp, this.relinkFile());
		this.relinkCache = undefined;
	}
	/** Remove a link. Refs that used the id are unknown hosts again (and can be re-linked elsewhere). */
	unlink(from: string): void {
		const links = { ...this.relinks() };
		if (!(from in links)) return;
		delete links[from];
		this.writeRelinks(links);
		this.emit("relinked", from, undefined);
	}
	/** Links whose target host no longer exists (the target was deleted after linking). */
	danglingRelinks(): string[] {
		return Object.entries(this.relinks()).filter(([, to]) => !this.directTarget(to)).map(([from]) => from);
	}
	/** Point an id that no longer names a host at an existing host. A live host id can never be re-pointed. */
	relink(from: string, to: string): void {
		if (!HOST_ID_RE.test(from) || !HOST_ID_RE.test(to)) throw new SshError({ kind: "unknown", message: "Invalid host id" });
		if (from === to) throw new SshError({ kind: "unknown", message: "Choose a different host" });
		if (this.directTarget(from)) throw new SshError({ kind: "unknown", message: "That host still exists; only unknown hosts can be re-linked" });
		if (!this.directTarget(to)) throw new SshError({ kind: "unknown", message: "The target host does not exist" });
		this.writeRelinks({ ...this.relinks(), [from]: to });
		this.emit("relinked", from, to);
	}

	private directTarget(hostId: string): HostTarget | undefined {
		if (hostId.startsWith("saved:")) {
			const s = this.hostStore.get(hostId);
			return s ? { id: s.id, alias: s.alias, saved: s } : undefined;
		}
		if (hostId.startsWith("cfg:")) {
			const alias = hostId.slice(4);
			// Only aliases that the user's own ssh config defines: an arbitrary string would be treated by ssh as a hostname.
			return ALIAS_RE.test(alias) && this.configAliases().includes(alias) ? { id: hostId, alias } : undefined;
		}
		return undefined;
	}

	/** Labels used by `remoteDisplay`. */
	async labels(): Promise<RemoteHostLabel[]> {
		const { config, saved } = await this.listHosts();
		const base = [
			...config.map((h) => ({ id: h.id, alias: h.alias, user: h.user, hostName: h.hostName })),
			...saved.map((h) => ({ id: h.id, alias: h.alias, user: h.user, hostName: h.hostName })),
		];
		return [...base, ...this.relinkLabels(base)];
	}

	// ---------------------------------------------------------------- connections
	private deps(): ConstructorParameters<typeof HostConnection>[1] {
		return {
			sshPath: () => this.sshPathSync(),
			configPath: () => this.effConfig,
			appKnownHosts: this.hostStore.appKnownHosts,
			controlDir: this.controlDir,
			askpass: this.askpassStarted ? this.askpass : undefined,
			port: this.init.prompts,
			platform: this.init.platform,
			extraEnv: () => this.init.extraEnv ?? {},
			rememberSecrets: () => this.settings.rememberPassphrase,
			maxConcurrent: () => this.settings.maxConcurrent,
			fingerprintLookup: this.init.fingerprintLookup ?? lookupFingerprint,
			identityFiles: (target) => this.configIdentityFiles(target),
			healthIntervalMs: this.init.healthIntervalMs,
			backoffMs: this.init.backoffMs,
		};
	}

	/** IdentityFile entries `ssh -G` reports for a config alias: the keys whose passphrase prompts are genuine. Saved hosts carry their own. */
	private async configIdentityFiles(target: HostTarget): Promise<string[]> {
		if (target.saved) return [];
		try {
			const bin = await this.getBinary();
			if (!bin) return [];
			return (await resolveHost(target.alias, { ssh: bin.path, configPath: this.effConfig, env: this.init.extraEnv })).identityFiles;
		} catch { return []; }
	}

	/** A connection object for an ad-hoc target (Test flow with an unsaved host). Not registered. */
	adHocConnection(target: HostTarget): HostConnection { return new HostConnection(target, this.deps()); }

	connection(hostId: string): HostConnection {
		const target = this.targetFor(hostId);
		// One connection per real host: a re-linked (ghost) id shares the target host's connection and status.
		const key = target?.id ?? hostId;
		let c = this.conns.get(key);
		if (!target) throw new SshError({ kind: "unknown", message: `Unknown SSH host (${hostId}). It may have been removed; re-select the host.` });
		// Re-create when the saved definition changed under us.
		if (c && JSON.stringify(c.target) !== JSON.stringify(target)) { void c.disconnect(); this.conns.delete(key); c = undefined; }
		if (!c) {
			c = new HostConnection(target, this.deps());
			c.on("state", (state: ConnectionState) => {
				if (state.status === "connected") this.rememberHome(key, state.serverInfo?.home);
				this.emit("status", key, state);
				for (const [ghost, to] of Object.entries(this.relinks())) if (to === key) this.emit("status", ghost, state);
			});
			this.conns.set(key, c);
		}
		return c;
	}

	async connect(hostId: string): Promise<ConnectionState> {
		await this.getBinary();
		return this.connection(hostId).connect();
	}
	async disconnect(hostId: string): Promise<void> { await this.conns.get(this.targetFor(hostId)?.id ?? hostId)?.disconnect(); }
	statuses(): Record<string, ConnectionState> {
		const out: Record<string, ConnectionState> = {};
		for (const [id, c] of this.conns) out[id] = c.state;
		for (const [ghost, to] of Object.entries(this.relinks())) if (out[to] && !(ghost in out)) out[ghost] = out[to];
		return out;
	}

	async ensureConnected(conn: HostConnection): Promise<void> {
		const st = conn.state.status;
		if (st === "connected") return;
		if (st === "disconnected") {
			await this.getBinary();
			const state = await conn.connect();
			if (state.status === "connected") return;
			throw new SshError(state.error ?? { kind: "unknown", message: `Could not connect to ${conn.label}.` }, "ECONNREFUSED");
		}
		if (st === "connecting" || st === "reconnecting") {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => { conn.off("state", on); reject(new SshError({ kind: "lost", message: `SSH connection to ${conn.label} is still ${conn.state.status}; try again shortly.` }, "ECONNRESET")); }, 30_000);
				const on = (s: ConnectionState) => {
					if (s.status === "connecting" || s.status === "reconnecting") return;
					clearTimeout(timer); conn.off("state", on);
					s.status === "connected" ? resolve() : reject(new SshError(s.error ?? { kind: "lost", message: "connection failed" }, "ECONNRESET"));
				};
				conn.on("state", on);
			});
			return;
		}
		throw new SshError({ kind: conn.state.error?.kind ?? "lost", message: `SSH connection to ${conn.label} failed: ${conn.state.error?.message ?? "not connected"}. Click Reconnect on the connection chip, then retry.` }, "ECONNRESET");
	}

	/** Synchronous scope factory (withWorkspaceRoot is synchronous); the first operation connects. */
	scopeFor(hostId: string, requestedRoot: string): RemoteScope {
		const conn = this.connection(hostId);
		const exec = new ScopeExec(this, conn);
		const self = this;
		// root is resolved lazily so a no-folder chat that starts before the first connection picks up the home once it is known.
		return { hostId, label: conn.label, get root() { return self.resolveRoot(hostId, requestedRoot); }, exec, fs: new RemoteFs(exec), get caps() { return conn.state.serverInfo?.caps; } };
	}

	scopeForRef(ref: string): RemoteScope | undefined {
		const parsed = parseRemoteRef(ref);
		return parsed ? this.scopeFor(parsed.hostId, parsed.path) : undefined;
	}

	ref(hostId: string, p: string): string { return formatRemoteRef(hostId, p); }

	// ---------------------------------------------------------------- host home (a host with no folder chosen)
	private homesFile(): string { return path.join(this.sshDir, "homes.json"); }
	private homeCache = new Map<string, string>();
	private readHomes(): Record<string, string> {
		try {
			const raw = JSON.parse(fs.readFileSync(this.homesFile(), "utf8"))?.homes;
			return raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string" && (v as string).startsWith("/"))) as Record<string, string> : {};
		} catch { return {}; }
	}
	/** Remembers the home directory a connected host reported, so a no-folder chat resolves it after a restart before the host is connected. */
	private rememberHome(hostId: string, home: string | undefined): void {
		if (!home || !home.startsWith("/") || this.homeCache.get(hostId) === home) return;
		this.homeCache.set(hostId, home);
		try {
			const homes = { ...this.readHomes(), [hostId]: home };
			fs.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
			const tmp = `${this.homesFile()}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify({ version: 1, homes }, null, 2), { mode: 0o600 });
			fs.renameSync(tmp, this.homesFile());
		} catch { /* best effort */ }
	}
	/** Home directory of a host: the live connection's, else the one remembered from the last connection. */
	knownHome(hostId: string): string | undefined {
		const key = this.targetFor(hostId)?.id ?? hostId;
		const live = this.conns.get(key)?.state.serverInfo?.home;
		if (live) { this.rememberHome(key, live); return live; }
		return this.homeCache.get(key) ?? this.readHomes()[key];
	}
	/** Turns the "host, no folder" path into the host's home directory; every other path is returned unchanged. While the home is not known yet the ref path stays "/~", which matches nothing, so scoped tools fail closed instead of running against "/". */
	resolveRoot(hostId: string, p: string): string {
		return p === HOST_HOME_PATH ? this.knownHome(hostId) ?? HOST_HOME_PATH : p;
	}

	// ---------------------------------------------------------------- recent remote folders (survive restarts)
	private recentFile(): string { return path.join(this.sshDir, "recent.json"); }
	recentRemotes(): { hostId: string; path: string }[] {
		try {
			const raw = JSON.parse(fs.readFileSync(this.recentFile(), "utf8"));
			const list: unknown[] = Array.isArray(raw?.recent) ? raw.recent : [];
			return list.filter((r): r is { hostId: string; path: string } => !!r && typeof (r as any).hostId === "string" && typeof (r as any).path === "string" && (r as any).path.startsWith("/")).slice(0, 8);
		} catch { return []; }
	}
	recordRecent(ref: string): void {
		const parsed = parseRemoteRef(ref);
		if (!parsed || parsed.path === HOST_HOME_PATH) return;
		const next = [{ hostId: parsed.hostId, path: parsed.path }, ...this.recentRemotes().filter((r) => !(r.hostId === parsed.hostId && r.path === parsed.path))].slice(0, 8);
		try {
			fs.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
			const tmp = `${this.recentFile()}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify({ version: 1, recent: next }, null, 2), { mode: 0o600 });
			fs.renameSync(tmp, this.recentFile());
		} catch { /* best effort */ }
	}

	// ---------------------------------------------------------------- folder browser
	async home(hostId: string): Promise<{ home: string; roots: string[] }> {
		const conn = this.connection(hostId);
		await this.ensureConnected(conn);
		const info = conn.state.serverInfo;
		const s = this.targetFor(hostId)?.saved;
		return { home: info?.home || "/", roots: ["/", ...(s?.defaultFolder && s.defaultFolder.startsWith("/") ? [s.defaultFolder] : [])] };
	}

	async list(hostId: string, dir: string, o: { files?: boolean } = {}): Promise<{ path: string; entries: { name: string; dir: boolean; link?: boolean; size?: number }[]; parent?: string; truncated?: boolean }> {
		const conn = this.connection(hostId);
		await this.ensureConnected(conn);
		const target = dir && dir !== "~" ? dir : conn.state.serverInfo?.home || "/";
		if (!target.startsWith("/")) throw new SshError({ kind: "unknown", message: "Remote path must be absolute" });
		const cap = 5000;
		// One `find -printf` pass where GNU find exists (flags: lstat type + resolved type); otherwise a shell loop that only measures files.
		const script = `cd -- ${shq(target)} || exit 1; pwd -P; if find . -maxdepth 0 -printf '' >/dev/null 2>&1; then find . -mindepth 1 -maxdepth 1 -printf '%y%Y\\t%s\\t%P\\0' 2>/dev/null; else n=0; for f in .[!.]* ..?* *; do { [ -e "$f" ] || [ -L "$f" ]; } || continue; if [ -L "$f" ]; then y=l; else y=f; fi; if [ -d "$f" ]; then Y=d; else Y=f; fi; if [ "$Y" = d ]; then sz=0; else sz=$(wc -c < "$f" 2>/dev/null | tr -d ' '); fi; printf '%s%s\\t%s\\t%s\\0' "$y" "$Y" "\${sz:-0}" "$f"; n=$((n+1)); [ $n -gt ${cap} ] && break; done; fi; exit 0`;
		const r = await conn.run(script, { maxBytes: 4 * 1024 * 1024 });
		if (r.code !== 0) throw errnoFrom(r.stderr.toString("utf8"), target, "scandir");
		const text = r.stdout.toString("utf8");
		const nl = text.indexOf("\n");
		const real = text.slice(0, nl).trim() || target;
		const entries: { name: string; dir: boolean; link?: boolean; size?: number }[] = [];
		for (const rec of text.slice(nl + 1).split("\0")) {
			if (!rec) continue;
			const [t, size, ...name] = rec.split("\t");
			if (!name.length) continue;
			const dirFlag = t.charAt(1) === "d";
			if (!dirFlag && !o.files) continue;
			entries.push({ name: name.join("\t"), dir: dirFlag, ...(t.charAt(0) === "l" ? { link: true } : {}), ...(dirFlag ? {} : { size: Number(size) || 0 }) });
		}
		entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
		return { path: real, entries: entries.slice(0, cap), parent: real === "/" ? undefined : path.posix.dirname(real), ...(entries.length > cap ? { truncated: true } : {}) };
	}

	async mkdir(hostId: string, dir: string): Promise<void> {
		const conn = this.connection(hostId);
		await this.ensureConnected(conn);
		const r = await conn.run(`mkdir -p -- ${shq(dir)}`);
		if (r.code !== 0) throw errnoFrom(r.stderr.toString("utf8"), dir, "mkdir");
	}

	async dispose(): Promise<void> {
		await Promise.allSettled([...this.conns.values()].map((c) => c.disconnect()));
		this.conns.clear();
		if (this.askpassStarted) { await this.askpass.stop(); this.askpassStarted = false; }
		this.removeAllListeners();
	}
}
