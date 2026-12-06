/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { randomUUID } from "node:crypto";
import type { HostTarget } from "./argv";
import { classifySshFailure, parseFingerprint, trimLog } from "./classify";
import { PROBE_SCRIPT, parseProbe } from "./connection";
import { validateSavedHost } from "./hostStore";
import type { SshTestResult } from "./messages";
import { resolveHost } from "./resolve";
import type { RemoteRuntime } from "./runtime";
import { SshError, type SavedSshHost, type SshErrorInfo } from "./types";
import { viaSh } from "./quote";

const PHASES: [RegExp, string][] = [
	[/Connecting to|Reading configuration data/i, "resolve"],
	[/Connection established/i, "tcp"],
	[/kex: |SSH2_MSG_KEXINIT/i, "kex"],
	[/Server host key|host key|is known and matches/i, "hostkey"],
	[/Authentications that can continue|Offering public key|Trying private key|Authenticated to|Next authentication method/i, "auth"],
	[/Sending command|Entering interactive session|channel \d+: new/i, "exec"],
];

export interface TestInput { id?: string; host?: Partial<SavedSshHost> }
export type TestEmit = (e: { phase: "log" | "phase"; line?: string; name?: string }) => void;

export function targetForTest(rt: RemoteRuntime, input: TestInput): HostTarget {
	if (input.host) {
		const saved = validateSavedHost({ ...input.host, id: undefined });
		saved.id = `saved:test-${randomUUID()}`;
		return { id: saved.id, alias: saved.alias, saved };
	}
	const t = input.id ? rt.targetFor(input.id) : undefined;
	if (!t) throw new SshError({ kind: "unknown", message: "Unknown host" });
	return t;
}

/** Verbose, cancellable connection test on a throwaway connection (does not touch the live one). */
export async function runConnectionTest(rt: RemoteRuntime, input: TestInput, emit: TestEmit, signal?: AbortSignal): Promise<SshTestResult> {
	const started = Date.now();
	let target: HostTarget;
	try { target = targetForTest(rt, input); }
	catch (e) { const info: SshErrorInfo = e instanceof SshError ? e.info : { kind: "unknown", message: (e as Error).message }; return { ok: false, error: info, log: "" }; }

	const bin = await rt.getBinary();
	if (!bin) {
		const error = classifySshFailure("", { spawnError: "ENOENT" });
		emit({ phase: "log", line: error.message });
		return { ok: false, error, log: error.message };
	}

	let resolved: SshTestResult["resolved"];
	emit({ phase: "phase", name: "resolve" });
	try {
		if (!target.saved) {
			const r = await resolveHost(target.alias, { ssh: bin.path, configPath: rt.configOverride, env: undefined });
			resolved = { hostName: r.hostName, user: r.user, port: r.port, identityFiles: r.identityFiles, proxyJump: r.proxyJump };
			emit({ phase: "log", line: `Resolved ${target.alias}: ${r.user ? r.user + "@" : ""}${r.hostName}:${r.port}${r.proxyJump ? ` via ${r.proxyJump}` : ""}` });
		} else {
			const s = target.saved;
			resolved = { hostName: s.hostName, user: s.user ?? "", port: s.port ?? 22, identityFiles: s.identityFile ? [s.identityFile] : [], proxyJump: s.proxyJump };
		}
	} catch { /* ssh -G is advisory */ }

	const conn = rt.adHocConnection(target);
	let phase = "";
	try {
		const { result, log } = await conn.testRun(viaSh(PROBE_SCRIPT), {
			signal,
			onStderrLine: (raw) => {
				const line = trimLog(raw, 1);
				emit({ phase: "log", line });
				for (const [re, name] of PHASES) if (re.test(line) && name !== phase) { phase = name; emit({ phase: "phase", name }); break; }
			},
		});
		const latencyMs = Date.now() - started;
		if (signal?.aborted) return { ok: false, error: { kind: "cancelled", message: "Test cancelled." }, log, resolved, latencyMs };
		if (result.code === 0) {
			return { ok: true, serverInfo: parseProbe(result.stdout.toString("utf8")), latencyMs, resolved, log, fingerprint: parseFingerprint(log).fingerprint };
		}
		const error = classifySshFailure(log, { exitCode: result.code });
		return { ok: false, error, log, resolved, latencyMs, fingerprint: error.fingerprint ?? parseFingerprint(log).fingerprint };
	} catch (e) {
		const error: SshErrorInfo = e instanceof SshError ? e.info : { kind: "unknown", message: String((e as Error)?.message ?? e) };
		return { ok: false, error, log: error.message, resolved, latencyMs: Date.now() - started };
	} finally {
		await conn.disconnect();
	}
}
