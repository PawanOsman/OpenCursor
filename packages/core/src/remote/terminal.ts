/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { buildSshArgs, withCommand } from "./argv";
import { shq, viaSh } from "./quote";
import { launcherFor } from "./sshBinary";
import { HOST_HOME_PATH, parseRemoteRef } from "./ref";
import type { RemoteRuntime } from "./runtime";
import { SshError } from "./types";

export interface RemoteTerminalSpawn { file: string; args: string[]; env: Record<string, string>; label: string; id: string }

/** What to open: a folder on a host (`ssh://...` ref), or a host's home directory with no folder / session (`{ hostId }`). */
export type RemoteTerminalTarget = string | { hostId: string };

/**
 * Spawn description for an interactive terminal on a remote host: `ssh -tt <host> 'cd <dir> && exec $SHELL -l'`
 * (a host terminal starts in `$HOME`). The caller attaches it to a local pty, so password / host-key prompts appear in
 * the terminal itself.
 */
export async function buildTerminalSpawn(rt: RemoteRuntime, target: RemoteTerminalTarget): Promise<RemoteTerminalSpawn> {
	const ref = typeof target === "string" ? parseRemoteRef(target) : { hostId: target.hostId, path: undefined };
	if (!ref) throw new SshError({ kind: "unknown", message: "Not a remote workspace" });
	// "ssh://host/~" (a host with no folder chosen) opens in the home directory, like a host terminal.
	const parsed = { hostId: ref.hostId, path: ref.path === HOST_HOME_PATH ? undefined : ref.path };
	const host = rt.targetFor(parsed.hostId);
	if (!host) throw new SshError({ kind: "unknown", message: "Unknown SSH host. Locate it from the connection chip or add it in Settings > Remote / SSH." });
	const bin = await rt.getBinary();
	if (!bin) throw new SshError({ kind: "no-ssh", message: "The ssh program was not found." });
	const l = launcherFor(bin.path);
	const base = buildSshArgs(host, { purpose: "tty", batch: false, appKnownHosts: rt.hostStore.appKnownHosts, configPath: rt.configOverride, controlDir: undefined });
	const login = `exec "\${SHELL:-/bin/sh}" -l`;
	const command = viaSh(parsed.path === undefined ? `cd 2>/dev/null; ${login}` : `cd -- ${shq(parsed.path)} && ${login}`);
	const s = host.saved;
	return {
		file: l.cmd,
		args: [...l.prefix, ...withCommand(base, host.alias, command)],
		env: { ...l.env, ...(rt.init.extraEnv ?? {}) },
		label: `${s?.user ? s.user + "@" : ""}${host.alias}`,
		id: `ssh:${parsed.hostId}`,
	};
}
