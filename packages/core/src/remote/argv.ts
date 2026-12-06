/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "node:path";
import type { SavedSshHost } from "./types";
import { ALIAS_RE, EXTRA_OPTION_ALLOWLIST } from "./hostStore";

/** A host to connect to: a config alias (ssh resolves it itself) or an app-saved host. */
export interface HostTarget { id: string; alias: string; saved?: SavedSshHost }

export type SshPurpose = "exec" | "tty" | "probe" | "test";

export interface ArgvOptions {
	purpose: SshPurpose;
	/** BatchMode=yes: never prompt. */
	batch: boolean;
	/** Verbose (test purpose) */
	verbose?: boolean;
	platform?: NodeJS.Platform;
	appKnownHosts?: string;
	controlDir?: string;
	controlPersistMinutes?: number;
	configPath?: string;
	connectTimeoutSec?: number;
}

/**
 * ssh splits an -o value on whitespace, so paths are emitted double-quoted (ssh_config quoting) when needed.
 * Windows paths use forward slashes (accepted by Win32-OpenSSH) so no backslash escapes are involved.
 */
export function sshOptValue(value: string, platform: NodeJS.Platform = process.platform): string {
	const v = platform === "win32" ? value.replace(/\\/g, "/") : value;
	if (!/[\s"\\]/.test(v)) return v;
	return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

export function assertSafeAlias(alias: string): string {
	if (!ALIAS_RE.test(alias) || alias.startsWith("-")) throw new Error(`Invalid host alias: ${alias}`);
	return alias;
}

/** Build the ssh argv (without the remote command). Use `["--", alias, command]` afterwards via `withCommand`. */
export function buildSshArgs(host: HostTarget, o: ArgvOptions): string[] {
	const platform = o.platform ?? process.platform;
	const s = host.saved;
	const args: string[] = [];
	if (o.configPath) args.push("-F", o.configPath);
	args.push(o.purpose === "tty" ? "-tt" : "-T");
	if (o.verbose || o.purpose === "test") args.push("-vvv");
	args.push("-o", "ClearAllForwardings=yes", "-o", "ForwardX11=no", "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none");
	args.push("-o", `ServerAliveInterval=${s?.serverAliveInterval ?? 15}`, "-o", "ServerAliveCountMax=3");
	args.push("-o", `ConnectTimeout=${o.connectTimeoutSec ?? s?.connectTimeoutSec ?? 15}`);
	if (!o.verbose && o.purpose !== "test") args.push("-o", "LogLevel=ERROR");
	if (o.batch) args.push("-o", "BatchMode=yes");
	if (s) {
		args.push("-o", `StrictHostKeyChecking=${s.hostKeyPolicy === "strict" ? "yes" : "ask"}`);
		if (s.knownHostsMode === "app" && o.appKnownHosts) args.push("-o", `UserKnownHostsFile=${sshOptValue(o.appKnownHosts, platform)}`);
		args.push("-o", `HostName=${s.hostName}`);
		if (s.port) args.push("-o", `Port=${s.port}`);
		if (s.user) args.push("-o", `User=${s.user}`);
		if (s.identityFile && s.auth !== "password") args.push("-o", `IdentityFile=${sshOptValue(s.identityFile, platform)}`);
		if (s.identitiesOnly || (s.identityFile && s.auth === "key")) args.push("-o", "IdentitiesOnly=yes");
		if (s.proxyJump) args.push("-o", `ProxyJump=${s.proxyJump}`);
		if (s.auth === "password") args.push("-o", "PreferredAuthentications=keyboard-interactive,password", "-o", "PubkeyAuthentication=no");
		for (const [k, v] of Object.entries(s.extraOptions ?? {})) {
			const rule = EXTRA_OPTION_ALLOWLIST[k];
			if (rule?.test(v)) args.push("-o", `${k}=${v}`);
		}
	}
	// ControlMaster is not supported by Windows OpenSSH; per-call connections are used there.
	if (platform !== "win32" && o.controlDir && o.purpose !== "tty") {
		args.push("-o", "ControlMaster=auto", "-o", `ControlPath=${sshOptValue(path.join(o.controlDir, "%C"), platform)}`, "-o", `ControlPersist=${o.controlPersistMinutes ?? 10}m`);
	}
	return args;
}

/** Append the alias and the (single, already quoted) remote command. */
export function withCommand(args: string[], alias: string, command?: string): string[] {
	const out = [...args, "--", assertSafeAlias(alias)];
	if (command !== undefined) out.push(command);
	return out;
}

/** Human readable equivalent command (preview in the Add host dialog). Never executed. */
export function previewCommand(host: HostTarget, o: Partial<ArgvOptions> = {}): string {
	const args = buildSshArgs(host, { purpose: "exec", batch: false, platform: o.platform, appKnownHosts: o.appKnownHosts, configPath: o.configPath });
	const keep: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "-o") {
			const v = args[++i];
			if (/^(HostName|Port|User|IdentityFile|ProxyJump|IdentitiesOnly|StrictHostKeyChecking|UserKnownHostsFile|PreferredAuthentications|PubkeyAuthentication)=/.test(v)) keep.push(`-o ${v}`);
		}
	}
	return ["ssh", ...keep, host.alias].join(" ");
}
