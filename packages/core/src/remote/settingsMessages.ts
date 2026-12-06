/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "@opencursor/host";
import { HostValidationError } from "./hostStore";
import { SSH_REQUEST_TYPES, type SshReply, type SshRequest, type SshSettings } from "./messages";
import { resolveHost } from "./resolve";
import { getRemoteRuntime, type RemoteRuntime } from "./runtime";
import { locateBinary } from "./sshBinary";
import { runConnectionTest } from "./testConnection";

export function isSshRequest(message: unknown): message is SshRequest {
	return !!message && typeof (message as { type?: unknown }).type === "string" && SSH_REQUEST_TYPES.includes((message as { type: string }).type);
}

const tests = new Map<string, AbortController>();

export async function hostsReply(rt: RemoteRuntime): Promise<SshReply> {
	const { config, saved } = await rt.listHosts();
	const bin = await rt.getBinary();
	return { type: "sshHostsData", config, saved, binary: bin ?? null, configPath: rt.configPath, settings: rt.settings, status: rt.statuses(), platform: process.platform, recent: rt.recentRemotes(), relinks: rt.relinks() };
}

const rid = (m: { requestId?: unknown }): string | undefined => (typeof m.requestId === "string" ? m.requestId.slice(0, 64) : undefined);

async function pick(options: { files?: boolean; title: string; filters?: Record<string, string[]> }): Promise<string | undefined> {
	const result = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, title: options.title, defaultUri: vscode.Uri.file(path.join(os.homedir(), ".ssh")), filters: options.filters } as never);
	return result?.[0]?.fsPath;
}

/**
 * `binaryPath` (the program that gets run as ssh) and `configPath` (the config ssh reads, which can name ProxyCommand/LocalCommand programs)
 * choose what executes. When an incoming settings patch changes either to a new path, the user confirms it in a native dialog that names the path.
 * Returns false when it was declined (nothing is saved). Clearing a path (back to the default) needs no confirmation.
 */
async function confirmLaunchSettings(rt: RemoteRuntime, incoming: Partial<SshSettings>): Promise<boolean> {
	const next = rt.sanitizeSettings(incoming as never, rt.settings);
	for (const [field, what] of [["binaryPath", "ssh program"], ["configPath", "ssh config file"]] as const) {
		const value = next[field];
		if (value === undefined || value === rt.settings[field]) continue;
		const choice = await vscode.window.showWarningMessage(`Use this ${what}?`, { modal: true, detail: `${value}\n\nOpenCursor will run ${field === "binaryPath" ? "this program" : "ssh with this config file"} on your computer for every SSH connection. Only continue if you chose this path yourself.` }, "Use this path");
		if (choice !== "Use this path") return false;
	}
	return true;
}

/** Called from the settings panel for every `ssh*` message. */
export async function handleSshMessage(message: SshRequest, post: (m: SshReply) => void, runtime?: RemoteRuntime | null): Promise<void> {
	runtime = runtime === undefined ? getRemoteRuntime() : runtime;
	if (!runtime) { post({ type: "sshUnavailable", reason: "Remote SSH is available in OpenCursor Desktop only." }); return; }
	const rt = runtime;
	const fail = (error: unknown, requestId?: string) => post({ type: "sshError", requestId, field: error instanceof HostValidationError ? error.field : undefined, message: error instanceof Error ? error.message : String(error) });
	try {
		switch (message.type) {
			case "sshHosts":
				if (message.refresh) await rt.getBinary(true);
				post(await hostsReply(rt));
				break;
			case "sshSaveHost": {
				const host = rt.hostStore.save(message.host, rt.configAliases());
				post({ type: "sshSaved", requestId: rid(message), host });
				post(await hostsReply(rt));
				break;
			}
			case "sshDeleteHost":
				await rt.disconnect(message.id);
				rt.hostStore.remove(String(message.id));
				post(await hostsReply(rt));
				break;
			case "sshTest": {
				const requestId = String(message.requestId).slice(0, 64);
				tests.get(requestId)?.abort();
				const ac = new AbortController();
				tests.set(requestId, ac);
				try {
					const result = await runConnectionTest(rt, { id: message.id, host: message.host }, (e) => post({ type: "sshTestEvent", requestId, phase: e.phase, line: e.line, name: e.name }), ac.signal);
					post({ type: "sshTestEvent", requestId, phase: "done", result });
				} finally { tests.delete(requestId); }
				break;
			}
			case "sshTestCancel":
				tests.get(String(message.requestId))?.abort();
				break;
			case "sshConnect": {
				const state = await rt.connect(String(message.id));
				post({ type: "sshStatus", hostId: String(message.id), state });
				break;
			}
			case "sshDisconnect":
				await rt.disconnect(String(message.id));
				post(await hostsReply(rt));
				break;
			case "sshResolve": {
				const bin = await rt.getBinary();
				if (!bin) { post({ type: "sshResolved", alias: message.alias, error: "ssh was not found" }); break; }
				try {
					const r = await resolveHost(String(message.alias), { ssh: bin.path, configPath: rt.configOverride });
					post({ type: "sshResolved", alias: message.alias, resolved: { hostName: r.hostName, user: r.user, port: r.port, identityFiles: r.identityFiles, proxyJump: r.proxyJump } });
				} catch (e) { post({ type: "sshResolved", alias: message.alias, error: (e as Error).message }); }
				break;
			}
			case "sshPickKey":
				post({ type: "sshKeyPicked", requestId: rid(message), kind: "key", path: await pick({ title: "Choose a private key file" }) });
				break;
			case "sshPickBinary":
				post({ type: "sshKeyPicked", requestId: rid(message), kind: "binary", path: await pick({ title: "Choose the ssh program", filters: process.platform === "win32" ? { Programs: ["exe", "cmd", "bat"] } : undefined }) });
				break;
			case "sshSetSettings":
				// The page cannot pick the program or config file ssh runs with: a changed path needs a native confirmation first.
				if (!(await confirmLaunchSettings(rt, message.settings ?? {}))) { post(await hostsReply(rt)); break; }
				rt.updateSettings(message.settings ?? {});
				await rt.getBinary(true);
				post(await hostsReply(rt));
				break;
			case "sshForgetHostKey": {
				const t = rt.targetFor(String(message.id));
				const keygen = locateBinary("ssh-keygen");
				if (!t || !keygen) { post({ type: "sshForgotten", requestId: rid(message), id: message.id, ok: false, message: !keygen ? "ssh-keygen was not found" : "Unknown host" }); break; }
				const s = t.saved;
				const host = s ? (s.port && s.port !== 22 ? `[${s.hostName}]:${s.port}` : s.hostName) : t.alias;
				const file = s?.knownHostsMode === "app" ? rt.hostStore.appKnownHosts : path.join(os.homedir(), ".ssh", "known_hosts");
				const out = await new Promise<{ ok: boolean; text: string }>((resolve) => execFile(keygen.file, ["-R", host, "-f", file], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, text: String(stdout || stderr || (err as Error | null)?.message || "").trim().split("\n")[0] })));
				post({ type: "sshForgotten", requestId: rid(message), id: message.id, ok: out.ok, message: out.ok ? `Removed ${host} from ${file}` : out.text });
				break;
			}
			case "sshImportConfigHost": {
				const bin = await rt.getBinary();
				if (!bin) throw new Error("ssh was not found");
				const r = await resolveHost(String(message.alias), { ssh: bin.path, configPath: rt.configOverride });
				rt.hostStore.save({ alias: `${message.alias}-saved`, hostName: r.hostName, port: r.port, user: r.user || undefined, identityFile: r.identityFiles[0], proxyJump: r.proxyJump, hostKeyPolicy: "ask", knownHostsMode: "user" }, rt.configAliases());
				post(await hostsReply(rt));
				break;
			}
		}
	} catch (e) {
		fail(e, "requestId" in message ? rid(message as { requestId?: unknown }) : undefined);
	}
}
