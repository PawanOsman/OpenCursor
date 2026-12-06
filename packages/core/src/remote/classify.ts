/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { SshErrorInfo } from "./types";

/** Remove anything that could be a secret from log text shown to the user or the model. */
export function scrubLog(text: string): string {
	return text
		.replace(/(password|passphrase)(\s*[:=]\s*)\S+/gi, "$1$2***")
		.replace(/(SSH_ASKPASS_TOKEN|OC_ASKPASS_TOKEN)=\S+/g, "$1=***");
}

/** Keep the last N lines, scrubbed. */
export function trimLog(text: string, maxLines = 400): string {
	const lines = scrubLog(text).split(/\r?\n/);
	return lines.slice(-maxLines).join("\n");
}

export function parseFingerprint(text: string): { keyType?: string; fingerprint?: string } {
	const m = /(ED25519|ECDSA|RSA|DSA|ECDSA-SK|ED25519-SK) key fingerprint is (SHA256:[A-Za-z0-9+/=]+|MD5:[0-9a-f:]+)/i.exec(text);
	if (m) return { keyType: m[1], fingerprint: m[2] };
	const f = /(SHA256:[A-Za-z0-9+/=]{20,})/.exec(text);
	return f ? { fingerprint: f[1] } : {};
}

/** Map ssh stderr (any verbosity) + exit status to a user-facing classification. */
export function classifySshFailure(stderr: string, ctx: { exitCode?: number | null; spawnError?: string; timedOut?: boolean; cancelled?: boolean } = {}): SshErrorInfo {
	const t = stderr || "";
	if (ctx.cancelled) return { kind: "cancelled", message: "Cancelled." };
	if (ctx.spawnError && /ENAMETOOLONG|E2BIG/.test(ctx.spawnError)) return { kind: "protocol", message: "The command was too long to start over ssh.", hint: "Split it into smaller steps or write it to a script file first." };
	if (ctx.spawnError && /ENOENT/.test(ctx.spawnError)) return { kind: "no-ssh", message: "The ssh program was not found.", hint: "Install the OpenSSH client (Windows: Settings > Optional features > OpenSSH Client) or set the ssh path in Settings > Remote / SSH." };
	if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(t)) return { kind: "hostkey-changed", message: "The host key changed since it was last trusted.", hint: "This can mean the server was reinstalled, or that someone is intercepting the connection. Verify with the server owner, then use Forget key and connect again." };
	if (/UNPROTECTED PRIVATE KEY FILE|bad permissions/i.test(t)) return { kind: "key-perms", message: "The private key file permissions are too open.", hint: process.platform === "win32" ? "Remove inherited access from the key file (Properties > Security > Advanced) so only your user can read it." : "Run chmod 600 on the key file." };
	// A verbose log of a connection whose key WAS accepted still contains the askpass prompt text; only a failure before key exchange completed counts.
	const keyAccepted = /Permanently added|is known and matches|Authentications that can continue/i.test(t);
	if (/Host key verification failed/i.test(t) || (/authenticity of host .* can't be established/i.test(t) && !keyAccepted)) {
		const fp = parseFingerprint(t);
		return /Host key verification failed/i.test(t) && !fp.fingerprint
			? { kind: "hostkey-unknown", message: "Host key verification failed: the host is not in known_hosts.", hint: "Run Test connection and choose Trust to record the key." }
			: { kind: "hostkey-unknown", message: "The host key is not trusted yet.", hint: "Confirm the fingerprint with the server owner, then trust it.", fingerprint: fp.fingerprint };
	}
	if (/Could not resolve hostname|Name or service not known|nodename nor servname|getaddrinfo/i.test(t)) return { kind: "dns", message: "The host name could not be resolved.", hint: "Check the hostname for typos and your network/VPN." };
	if (/Connection refused/i.test(t)) return { kind: "refused", message: "The host refused the connection.", hint: "Check the port and that sshd is running on the server." };
	if (/Connection timed out|Operation timed out|timed out|ConnectTimeout/i.test(t) || ctx.timedOut) return { kind: "timeout", message: "The connection timed out.", hint: "The host is unreachable or a firewall is dropping packets. Check VPN and the port." };
	if (/No route to host|Network is unreachable/i.test(t)) return { kind: "unreachable", message: "No route to the host.", hint: "Check your network connection or VPN." };
	if (/incorrect passphrase|bad passphrase|Load key .*: (incorrect passphrase|bad)/i.test(t)) return { kind: "key-passphrase", message: "The key passphrase was incorrect.", hint: "Try again, or load the key into an SSH agent." };
	if (/agent refused operation|Pageant|communication with agent failed|Could not open a connection to your authentication agent/i.test(t)) return { kind: "agent", message: "The SSH agent could not be used.", hint: "Start the ssh-agent service and add your key with ssh-add." };
	if (/stdio forwarding failed|Could not resolve hostname.*jump|ProxyJump|ProxyCommand/i.test(t)) return { kind: "proxyjump", message: "The jump host connection failed.", hint: "Test the jump host on its own first." };
	if (/Permission denied/i.test(t)) {
		const m = /Permission denied \(([^)]+)\)/.exec(t);
		return { kind: "auth", message: `Authentication failed${m ? ` (tried: ${m[1]})` : ""}.`, hint: "Check the user name and key. For password hosts, re-enter the password." };
	}
	if (/no matching (key exchange|cipher|host key|MAC)/i.test(t)) return { kind: "protocol", message: "No compatible algorithms with the server.", hint: "The server is very old or very strict; adjust KexAlgorithms/HostKeyAlgorithms in your ssh config." };
	if (/Connection (?:to \S+ )?(?:closed|reset)|closed by remote host|broken pipe|Write failed/i.test(t)) return { kind: "lost", message: "The connection was closed.", hint: "Reconnect and retry." };
	const last = t.trim().split(/\r?\n/).filter(Boolean).pop();
	return { kind: "unknown", message: last ? scrubLog(last).slice(0, 300) : "ssh failed without an error message." };
}
