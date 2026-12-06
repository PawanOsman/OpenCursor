/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import type { ResolvedHost } from "./types";
import { launcherFor } from "./sshBinary";

/** Parse `ssh -G` output (lowercase keys, one value per line, repeated keys for lists). */
export function parseSshG(output: string): ResolvedHost {
	const raw: Record<string, string[]> = {};
	for (const line of output.split(/\r?\n/)) {
		const i = line.indexOf(" ");
		if (i <= 0) continue;
		const key = line.slice(0, i).toLowerCase();
		const value = line.slice(i + 1).trim();
		(raw[key] ??= []).push(value);
	}
	const first = (k: string): string | undefined => {
		const v = raw[k]?.[0];
		return v === undefined || v === "none" || v === "" ? undefined : v;
	};
	const port = Number(first("port"));
	return {
		hostName: first("hostname") ?? "",
		user: first("user") ?? "",
		port: Number.isInteger(port) && port > 0 ? port : 22,
		identityFiles: (raw["identityfile"] ?? []).filter((v) => v && v !== "none"),
		proxyJump: first("proxyjump"),
		proxyCommand: first("proxycommand"),
		hostKeyAlias: first("hostkeyalias"),
		identityAgent: first("identityagent"),
		strictHostKeyChecking: first("stricthostkeychecking"),
		raw,
	};
}

const cache = new Map<string, { at: number; sig: string; value: ResolvedHost }>();

export interface ResolveOptions { ssh: string; configPath?: string; timeoutMs?: number; sig?: string; extraArgs?: string[]; env?: NodeJS.ProcessEnv }

/** `ssh -G <alias>`: local, read-only, never connects. Cached 60s per alias + config signature. */
export function resolveHost(alias: string, o: ResolveOptions): Promise<ResolvedHost> {
	if (!/^[A-Za-z0-9._@-]{1,128}$/.test(alias) || alias.startsWith("-")) return Promise.reject(new Error("Invalid host alias"));
	const key = `${o.ssh}\0${o.configPath ?? ""}\0${alias}\0${(o.extraArgs ?? []).join(" ")}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < 60_000 && hit.sig === (o.sig ?? "")) return Promise.resolve(hit.value);
	const args = [...(o.configPath ? ["-F", o.configPath] : []), "-o", "PermitLocalCommand=no", ...(o.extraArgs ?? []), "-G", "--", alias];
	return new Promise((resolve, reject) => {
		const l = launcherFor(o.ssh);
		execFile(l.cmd, [...l.prefix, ...args], { timeout: o.timeoutMs ?? 5000, windowsHide: true, maxBuffer: 1 << 20, env: { ...process.env, ...l.env, ...o.env } }, (err, stdout) => {
			if (err && !stdout) { reject(err); return; }
			const value = parseSshG(stdout);
			cache.set(key, { at: Date.now(), sig: o.sig ?? "", value });
			resolve(value);
		});
	});
}
export function clearResolveCache(): void { cache.clear(); }
