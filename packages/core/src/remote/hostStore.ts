/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { SavedSshHost } from "./types";

export const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HOST_RE = /^[A-Za-z0-9._:%\[\]-]{1,255}$/;
const USER_RE = /^[A-Za-z0-9._][A-Za-z0-9._@\\-]{0,63}$/;
const JUMP_RE = /^[A-Za-z0-9._@][A-Za-z0-9._@:%\[\]-]*(,[A-Za-z0-9._@][A-Za-z0-9._@:%\[\]-]*)*$/;

/** Options allowed in the "advanced" bag. Anything that can run commands is deliberately absent. */
export const EXTRA_OPTION_ALLOWLIST: Record<string, RegExp> = {
	Compression: /^(yes|no)$/,
	ForwardAgent: /^no$/,
	IPQoS: /^[A-Za-z0-9 ]{1,40}$/,
	TCPKeepAlive: /^(yes|no)$/,
	ServerAliveCountMax: /^[0-9]{1,3}$/,
	PreferredAuthentications: /^[a-z,-]{1,100}$/,
	PubkeyAuthentication: /^(yes|no)$/,
	HostKeyAlgorithms: /^[A-Za-z0-9@.,+^-]{1,300}$/,
	AddressFamily: /^(any|inet|inet6)$/,
	ConnectionAttempts: /^[1-9]$/,
};

export class HostValidationError extends Error {
	constructor(public field: string, message: string) { super(message); this.name = "HostValidationError"; }
}

export function validateAlias(alias: unknown): string {
	if (typeof alias !== "string" || !ALIAS_RE.test(alias)) throw new HostValidationError("alias", "Alias may use letters, digits, . _ - and must not start with a symbol");
	return alias;
}

export function validateProxyJump(v: unknown): string | undefined {
	if (v === undefined || v === null || v === "") return undefined;
	if (typeof v !== "string" || !JUMP_RE.test(v)) throw new HostValidationError("proxyJump", "ProxyJump must look like [user@]host[:port][,next]");
	return v;
}

function optInt(v: unknown, field: string, min: number, max: number): number | undefined {
	if (v === undefined || v === null || v === "") return undefined;
	const n = Number(v);
	if (!Number.isInteger(n) || n < min || n > max) throw new HostValidationError(field, `${field} must be an integer from ${min} to ${max}`);
	return n;
}

/** Validate and normalise untrusted input (UI message or file contents) into a SavedSshHost. */
export function validateSavedHost(input: any, now = Date.now()): SavedSshHost {
	if (!input || typeof input !== "object") throw new HostValidationError("host", "Invalid host");
	const alias = validateAlias(input.alias);
	const hostName = typeof input.hostName === "string" ? input.hostName.trim() : "";
	if (!HOST_RE.test(hostName) || hostName.startsWith("-")) throw new HostValidationError("hostName", "Hostname or IP is required (letters, digits, . : - only)");
	const user = typeof input.user === "string" && input.user.trim() ? input.user.trim() : undefined;
	if (user !== undefined && !USER_RE.test(user)) throw new HostValidationError("user", "User name contains invalid characters");
	const identityFile = typeof input.identityFile === "string" && input.identityFile.trim() ? input.identityFile.trim() : undefined;
	if (identityFile && (/[\0\r\n"]/.test(identityFile) || identityFile.startsWith("-") || identityFile.length > 1024)) throw new HostValidationError("identityFile", "Invalid identity file path");
	const defaultFolder = typeof input.defaultFolder === "string" && input.defaultFolder.trim() ? input.defaultFolder.trim() : undefined;
	if (defaultFolder && (!defaultFolder.startsWith("/") && !defaultFolder.startsWith("~") || defaultFolder.includes("\0"))) throw new HostValidationError("defaultFolder", "Default folder must be an absolute path or start with ~");
	const extra: Record<string, string> = {};
	if (input.extraOptions && typeof input.extraOptions === "object") {
		for (const [k, v] of Object.entries(input.extraOptions as Record<string, unknown>)) {
			const rule = EXTRA_OPTION_ALLOWLIST[k];
			if (!rule) throw new HostValidationError("extraOptions", `Option ${k} is not allowed`);
			if (typeof v !== "string" || !rule.test(v)) throw new HostValidationError("extraOptions", `Invalid value for ${k}`);
			extra[k] = v;
		}
	}
	const auth = input.auth === "agent" || input.auth === "password" ? input.auth : "key";
	const id = typeof input.id === "string" && /^saved:[A-Za-z0-9-]{8,64}$/.test(input.id) ? input.id : `saved:${randomUUID()}`;
	return {
		id,
		alias,
		hostName,
		port: optInt(input.port, "port", 1, 65535),
		user,
		identityFile,
		identitiesOnly: input.identitiesOnly === true ? true : undefined,
		proxyJump: validateProxyJump(input.proxyJump),
		auth,
		hostKeyPolicy: input.hostKeyPolicy === "strict" ? "strict" : "ask",
		knownHostsMode: input.knownHostsMode === "app" ? "app" : "user",
		serverAliveInterval: optInt(input.serverAliveInterval, "serverAliveInterval", 0, 3600),
		connectTimeoutSec: optInt(input.connectTimeoutSec, "connectTimeoutSec", 1, 600),
		defaultFolder,
		extraOptions: Object.keys(extra).length ? extra : undefined,
		createdAt: typeof input.createdAt === "number" ? input.createdAt : now,
		updatedAt: now,
	};
}

/** App-saved hosts in `<dataDir>/ssh/hosts.json` (atomic writes, corrupt files are set aside). */
export class HostStore {
	private hosts: SavedSshHost[] = [];
	private loaded = false;
	constructor(private readonly dir: string) {}

	get file(): string { return path.join(this.dir, "hosts.json"); }
	get appKnownHosts(): string { return path.join(this.dir, "known_hosts"); }

	private load(): void {
		if (this.loaded) return;
		this.loaded = true;
		let text: string;
		try { text = fs.readFileSync(this.file, "utf8"); } catch { return; }
		try {
			const parsed = JSON.parse(text);
			const list: unknown[] = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
			const out: SavedSshHost[] = [];
			for (const raw of list) {
				try { const h = validateSavedHost(raw, (raw as any)?.updatedAt ?? Date.now()); h.updatedAt = (raw as any)?.updatedAt ?? h.updatedAt; out.push(h); } catch { /* drop invalid entry */ }
			}
			this.hosts = out;
		} catch {
			try { fs.renameSync(this.file, `${this.file}.bad-${Date.now()}`); } catch { /* ignore */ }
			this.hosts = [];
		}
	}

	private persist(): void {
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		const tmp = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ version: 1, hosts: this.hosts }, null, 2), { mode: 0o600 });
		fs.renameSync(tmp, this.file);
	}

	list(): SavedSshHost[] { this.load(); return this.hosts.map((h) => ({ ...h })); }
	get(id: string): SavedSshHost | undefined { this.load(); const h = this.hosts.find((x) => x.id === id); return h ? { ...h } : undefined; }

	/** Insert or update. `reservedAliases` are config-file aliases the saved alias must not collide with. */
	save(input: unknown, reservedAliases: readonly string[] = []): SavedSshHost {
		this.load();
		const draft = validateSavedHost(input);
		const existing = this.hosts.find((h) => h.id === draft.id);
		if (reservedAliases.includes(draft.alias)) throw new HostValidationError("alias", `Alias "${draft.alias}" is already defined in your SSH config`);
		if (this.hosts.some((h) => h.alias === draft.alias && h.id !== draft.id)) throw new HostValidationError("alias", `Alias "${draft.alias}" is already saved`);
		if (existing) { draft.createdAt = existing.createdAt; this.hosts = this.hosts.map((h) => (h.id === draft.id ? draft : h)); }
		else this.hosts.push(draft);
		this.persist();
		return { ...draft };
	}

	remove(id: string): boolean {
		this.load();
		const before = this.hosts.length;
		this.hosts = this.hosts.filter((h) => h.id !== id);
		if (this.hosts.length === before) return false;
		this.persist();
		return true;
	}
}
