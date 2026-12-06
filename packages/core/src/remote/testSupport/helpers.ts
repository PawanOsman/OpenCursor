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
import { spawn, type ChildProcess } from "node:child_process";
import type { ExecResult, RunOptions, WorkspaceExec } from "../types";
import { shq, viaSh } from "../quote";
import { disposeRemote, initRemoteRuntime, type RemoteRuntime } from "../runtime";

export const FAKE_SSH = path.join(__dirname, "fake-ssh.cjs");

export function findBash(): string {
	if (process.platform === "win32") {
		for (const p of ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"]) if (fs.existsSync(p)) return p;
	}
	return "bash";
}

/** C:\Users\x -> /c/Users/x on Windows (Git bash), identity elsewhere. Used to build "remote" absolute paths. */
export function posix(p: string): string {
	if (process.platform !== "win32") return p;
	return p.replace(/^([A-Za-z]):[\\/]/, (_m, d: string) => `/${d.toLowerCase()}/`).replace(/\\/g, "/");
}

export function tmpDir(prefix = "oc-remote-"): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Run a script through bash from a temp file (msys bash mangles quotes passed on a Windows command line). */
export function bashArgs(script: string): { args: string[]; cleanup(): void } {
	const file = path.join(os.tmpdir(), `oc-test-${process.pid}-${Math.random().toString(36).slice(2)}.sh`);
	fs.writeFileSync(file, script);
	return { args: [file], cleanup: () => { try { fs.unlinkSync(file); } catch { /* gone */ } } };
}

/** WorkspaceExec that runs commands in a local POSIX shell: exercises RemoteFs without any ssh at all. */
export class LocalExec implements WorkspaceExec {
	run(command: string, o: RunOptions = {}): Promise<ExecResult> {
		return new Promise((resolve, reject) => {
			const script = o.cwd ? `cd -- ${shq(o.cwd)} && { ${command}\n}` : command;
			const b = bashArgs(viaSh(script));
			const child = spawn(findBash(), b.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
			child.once("close", b.cleanup);
			const out: Buffer[] = [], err: Buffer[] = [];
			let len = 0, truncated = false;
			const max = o.maxBytes ?? 10 * 1024 * 1024;
			child.stdout.on("data", (d: Buffer) => { len += d.length; if (len > max) { truncated = true; child.kill(); } else out.push(d); });
			child.stderr.on("data", (d: Buffer) => err.push(d));
			child.stdin.on("error", () => {});
			child.stdin.end(o.stdin ?? "");
			child.on("error", reject);
			child.on("close", (code, signal) => resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err), code, signal: signal ?? undefined, truncated }));
		});
	}
	spawn(command: string, o: { cwd: string }): ChildProcess {
		const b = bashArgs(viaSh(`cd -- ${shq(o.cwd)} && ${command}`));
		const child = spawn(findBash(), b.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
		child.once("close", b.cleanup);
		return child;
	}
	async killRemote(): Promise<boolean> { return true; }
}

export interface Rig { rt: RemoteRuntime; dir: string; remoteRoot: string; state: string; cleanup(): Promise<void> }

/** A runtime wired to the fake ssh executable, with isolated env (no agent, temp HOME). */
export async function makeRig(mode = "ok", extra: Record<string, string> = {}, prompts?: import("../connection").PromptPort): Promise<Rig> {
	const dir = tmpDir();
	const state = path.join(dir, "state");
	const remoteRoot = path.join(dir, "remote");
	fs.mkdirSync(remoteRoot, { recursive: true });
	fs.mkdirSync(state, { recursive: true });
	const rt = await initRemoteRuntime({
		dataDir: path.join(dir, "data", "ssh"),
		prompts,
		extraEnv: { FAKE_SSH_MODE: mode, FAKE_SSH_STATE: state, HOME: dir, USERPROFILE: dir, SSH_AUTH_SOCK: "", ...extra },
		healthIntervalMs: 0,
		fingerprintLookup: async () => ({ keyType: "ED25519", fingerprint: "SHA256:LookedUpFingerprint0123456789abcdefghijklmn" }),
		backoffMs: [20, 20, 20],
	});
	rt.updateSettings({ binaryPath: FAKE_SSH, configPath: path.join(dir, "ssh_config") });
	fs.writeFileSync(path.join(dir, "ssh_config"), "Host fakehost\n  HostName fake.example\n  User tester\n  Port 2222\n");
	return {
		rt, dir, remoteRoot, state,
		async cleanup() { await disposeRemote(); fs.rmSync(dir, { recursive: true, force: true }); },
	};
}
