/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * REAL protocol coverage: the real OpenSSH client (`ssh`) against a throwaway ssh2 server on 127.0.0.1.
 * Everything is isolated: temp HOME / ssh_config / keys / known_hosts, no agent, nothing under ~/.ssh.
 * Skipped (not failed) when no ssh client exists on the machine.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@opencursor/host", () => ({ window: { showOpenDialog: async () => undefined, showInputBox: async () => undefined, showWarningMessage: async () => undefined }, Uri: { file: (p: string) => ({ fsPath: p }) }, workspace: {} }));

import type { ClassifiedPrompt } from "./askpass";
import type { PromptPort } from "./connection";
import { spawn } from "node:child_process";
import { buildTerminalSpawn } from "./terminal";
import { disposeRemote, initRemoteRuntime, type RemoteRuntime } from "./runtime";
import { locateBinary } from "./sshBinary";
import { runConnectionTest } from "./testConnection";
import { handleSshMessage } from "./settingsMessages";
import type { SshReply } from "./messages";
import { startFakeSshd, genKeyPair, writeKey, releaseKey, type FakeSshd } from "./testSupport/fakeSshd";
import { formatRemoteRef } from "./ref";
import { posix, tmpDir } from "./testSupport/helpers";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

// Decided at collection time so a machine without OpenSSH reports these tests as SKIPPED, never as green.
// Only exercised on Windows for now: the Linux runner's OpenSSH hangs the askpass and pty flows.
const haveSsh = process.platform === "win32" && !!locateBinary("ssh");

interface World { dir: string; remote: string; rt: RemoteRuntime; sshd: FakeSshd; keyFile: string; known: string; config: string; seen: ClassifiedPrompt[]; cleanup(): Promise<void> }
let world: World | undefined;
afterEach(async () => { await world?.cleanup(); world = undefined; });

async function setup(opts: { password?: string; methods?: ("publickey" | "password" | "keyboard-interactive")[]; passphrase?: string; answers?: Partial<Record<ClassifiedPrompt["kind"], string | undefined>> } = {}): Promise<World> {
	const dir = tmpDir("oc-realssh-");
	const remote = path.join(dir, "remote");
	fs.mkdirSync(remote, { recursive: true });
	const keys = genKeyPair(opts.passphrase);
	const keyFile = writeKey(dir, "id_test", keys.private);
	const sshd = await startFakeSshd({ cwd: remote, authorizedKeys: [keys.public], password: opts.password, methods: opts.methods });
	const known = path.join(dir, "known_hosts");
	const config = path.join(dir, "ssh_config");
	const q = (p: string) => `"${p.replace(/\\/g, "/")}"`;
	fs.writeFileSync(config, [
		"Host realbox",
		"  HostName 127.0.0.1",
		`  Port ${sshd.port}`,
		"  User tester",
		`  IdentityFile ${q(keyFile)}`,
		"  IdentitiesOnly yes",
		`  UserKnownHostsFile ${q(known)}`,
		"  GlobalKnownHostsFile NUL",
		"",
		"Host otherbox",
		"  HostName 127.0.0.2",
		"",
	].join("\n"));
	const seen: ClassifiedPrompt[] = [];
	const prompts: PromptPort = { async answer(p) { seen.push(p); return opts.answers?.[p.kind]; } };
	const rt = await initRemoteRuntime({
		dataDir: path.join(dir, "data", "ssh"), prompts, healthIntervalMs: 0, backoffMs: [20, 20],
		extraEnv: { HOME: dir, USERPROFILE: dir, SSH_AUTH_SOCK: "" },
		testOverrides: { configPath: config },
	});
	const w: World = { dir, remote, rt, sshd, keyFile, known, config, seen, async cleanup() { await disposeRemote(); await w.sshd.close(); releaseKey(keyFile); fs.rmSync(dir, { recursive: true, force: true }); } };
	return w;
}

describe("real ssh client against a real ssh2 server", () => {
	it.skipIf(!haveSsh)("discovers hosts from a temp config and resolves them with ssh -G", async () => {
		world = await setup();
		const { config } = await world.rt.listHosts();
		expect(config.map((h) => h.alias)).toEqual(["realbox", "otherbox"]);
		const real = config.find((h) => h.alias === "realbox")!;
		expect(real).toMatchObject({ hostName: "127.0.0.1", user: "tester", port: world.sshd.port });
		expect(real.identityFile).toContain("id_test");
	});

	it.skipIf(!haveSsh)("host key flow: declining fails, trusting connects and records the key, a known key asks nothing", async () => {
		world = await setup({ answers: { hostkey: "no" } });
		const declined = await world.rt.connect("cfg:realbox");
		expect(declined.status).toBe("failed");
		expect(world.seen.some((p) => p.kind === "hostkey")).toBe(true);
		expect(fs.existsSync(world.known) ? fs.readFileSync(world.known, "utf8") : "").not.toContain("ssh-ed25519");

		await disposeRemote();
		world.seen.length = 0;
		const w = world;
		const rt = await initRemoteRuntime({
			dataDir: path.join(w.dir, "data2", "ssh"), healthIntervalMs: 0,
			prompts: { async answer(p) { w.seen.push(p); return p.kind === "hostkey" ? "yes" : undefined; } },
			extraEnv: { HOME: w.dir, USERPROFILE: w.dir, SSH_AUTH_SOCK: "" }, testOverrides: { configPath: w.config },
		});
		const ok = await rt.connect("cfg:realbox");
		expect(ok.status).toBe("connected");
		const hk = w.seen.find((p) => p.kind === "hostkey")!;
		expect(hk.fingerprint).toBe(w.sshd.hostFingerprint);
		expect(fs.readFileSync(w.known, "utf8")).toContain("ssh-ed25519");
		expect(ok.serverInfo!.caps.find).toBe(true);

		await rt.disconnect("cfg:realbox");
		w.seen.length = 0;
		expect((await rt.connect("cfg:realbox")).status).toBe("connected");
		expect(w.seen).toEqual([]);
	});

	it.skipIf(!haveSsh)("host key mismatch is a hard stop classified hostkey-changed", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		expect((await world.rt.connect("cfg:realbox")).status).toBe("connected");
		await world.rt.disconnect("cfg:realbox");
		const port = world.sshd.port;
		await world.sshd.close();
		const keys = genKeyPair();
		const sshd2 = await startFakeSshd({ cwd: world.remote, authorizedKeys: [], hostKey: keys.private });
		world.sshd = sshd2;
		fs.writeFileSync(world.config, fs.readFileSync(world.config, "utf8").replace(`Port ${port}`, `Port ${sshd2.port}`));
		fs.writeFileSync(world.known, fs.readFileSync(world.known, "utf8").replace(`[127.0.0.1]:${port}`, `[127.0.0.1]:${sshd2.port}`));
		const st = await world.rt.connect("cfg:realbox");
		expect(st.status).toBe("failed");
		expect(st.error?.kind).toBe("hostkey-changed");
	});

	it.skipIf(!haveSsh)("Test connection: live log lines, phases and a successful result with server info", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		const events: { phase: string; line?: string; name?: string }[] = [];
		const res = await runConnectionTest(world.rt, { id: "cfg:realbox" }, (e) => events.push(e));
		expect(res.ok).toBe(true);
		expect(res.serverInfo?.home).toBeTruthy();
		expect(events.some((e) => e.phase === "log" && (e.line ?? "").length > 0)).toBe(true);
		expect(events.filter((e) => e.phase === "phase").map((e) => e.name)).toEqual(expect.arrayContaining(["resolve", "auth"]));
		expect(res.resolved).toMatchObject({ hostName: "127.0.0.1", port: world.sshd.port });
	});

	it.skipIf(!haveSsh)("Test connection classifies a refused port", async () => {
		world = await setup();
		const res = await runConnectionTest(world.rt, { host: { alias: "dead", hostName: "127.0.0.1", port: 1, user: "tester", auth: "agent", hostKeyPolicy: "ask", knownHostsMode: "app", connectTimeoutSec: 5 } }, () => {});
		expect(res.ok).toBe(false);
		expect(res.error?.kind).toBe("refused");
	});

	it.skipIf(!haveSsh)("password auth through askpass; a wrong password fails as auth", async () => {
		world = await setup({ password: "s3cret-pw", methods: ["password"], answers: { hostkey: "yes", password: "s3cret-pw" } });
		const base = { alias: "pwbox", hostName: "127.0.0.1", port: world.sshd.port, user: "tester", auth: "password" as const, hostKeyPolicy: "ask" as const, knownHostsMode: "app" as const, connectTimeoutSec: 10 };
		const good = await runConnectionTest(world.rt, { host: base }, () => {});
		expect(good.ok).toBe(true);
		expect(world.seen.some((p) => p.kind === "password")).toBe(true);
		expect(world.sshd.authAttempts.some((a) => a.method === "password" && a.ok)).toBe(true);
		await world.cleanup();

		world = await setup({ password: "s3cret-pw", methods: ["password"], answers: { hostkey: "yes", password: "wrong" } });
		const bad = await runConnectionTest(world.rt, { host: { ...base, port: world.sshd.port } }, () => {});
		expect(bad.ok).toBe(false);
		expect(bad.error?.kind).toBe("auth");
	});

	it.skipIf(!haveSsh)("passphrase-protected key is unlocked through askpass", async () => {
		world = await setup({ passphrase: "open-sesame", answers: { hostkey: "yes", passphrase: "open-sesame" } });
		const res = await runConnectionTest(world.rt, { id: "cfg:realbox" }, () => {});
		expect(res.ok).toBe(true);
		expect(world.seen.some((p) => p.kind === "passphrase")).toBe(true);
	});

	it.skipIf(!haveSsh)("runs remote commands and file operations over the real protocol", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		expect((await world.rt.connect("cfg:realbox")).status).toBe("connected");
		const root = posix(world.remote);
		const scope = world.rt.scopeFor("cfg:realbox", root);
		const r = await scope.exec.run("pwd; echo hello $((6*7)); cat", { cwd: root, stdin: "piped-in" });
		expect(r.code).toBe(0);
		expect(r.stdout.toString()).toContain("hello 42");
		expect(r.stdout.toString()).toContain("piped-in");
		expect((await scope.exec.run("exit 3")).code).toBe(3);

		await scope.fs.mkdir(`${root}/dir sub`, { recursive: true });
		await scope.fs.writeFile(`${root}/dir sub/a b.txt`, "line1\nline2\n");
		expect(fs.readFileSync(path.join(world.remote, "dir sub", "a b.txt"), "utf8")).toBe("line1\nline2\n");
		expect(await scope.fs.readFile(`${root}/dir sub/a b.txt`, "utf8")).toBe("line1\nline2\n");
		expect((await scope.fs.stat(`${root}/dir sub/a b.txt`)).size).toBe(12);
		expect((await scope.fs.readdir(`${root}/dir sub`)) as string[]).toEqual(["a b.txt"]);
		await scope.fs.rename(`${root}/dir sub/a b.txt`, `${root}/c.txt`);
		await expect(scope.fs.stat(`${root}/dir sub/a b.txt`)).rejects.toMatchObject({ code: "ENOENT" });
		await scope.fs.rm(`${root}/dir sub`, { recursive: true });
		await scope.fs.unlink(`${root}/c.txt`);
		expect(fs.readdirSync(world.remote)).toEqual([]);
		const listed = await world.rt.list("cfg:realbox", root, { files: true });
		expect(listed.entries).toEqual([]);
		expect(world.sshd.execs.length).toBeGreaterThan(5);
	});

	it.skipIf(!haveSsh)("saved host through the settings message path: test events stream, app known_hosts stays in the data dir", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		const replies: SshReply[] = [];
		const host = { alias: "savedbox", hostName: "127.0.0.1", port: world.sshd.port, user: "tester", identityFile: world.keyFile, auth: "key", hostKeyPolicy: "ask", knownHostsMode: "app", connectTimeoutSec: 10 };
		await handleSshMessage({ type: "sshTest", requestId: "t1", host } as never, (m: SshReply) => replies.push(m), world.rt);
		const done = replies.find((r) => (r as { phase?: string }).phase === "done") as { result?: { ok: boolean } } | undefined;
		expect(done?.result?.ok).toBe(true);
		expect(replies.filter((r) => (r as { phase?: string }).phase === "log").length).toBeGreaterThan(0);
		expect(fs.readFileSync(path.join(world.dir, "data", "ssh", "known_hosts"), "utf8")).toContain("ssh-ed25519");
	});

	it.skipIf(!haveSsh)("terminal: ssh -tt to the host accepts typed input and answers (host terminal and folder terminal)", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		expect((await world.rt.connect("cfg:realbox")).status).toBe("connected");
		const run = async (target: Parameters<typeof buildTerminalSpawn>[1], input: string): Promise<string> => {
			const spec = await buildTerminalSpawn(world!.rt, target);
			const child = spawn(spec.file, spec.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ...spec.env } });
			let out = "";
			child.stdout.on("data", (d) => { out += d; });
			child.stderr.on("data", (d) => { out += d; });
			child.stdin.write(input);
			await new Promise<void>((resolve) => { const t = setTimeout(() => { child.kill(); resolve(); }, 15000); child.on("close", () => { clearTimeout(t); resolve(); }); });
			return out;
		};
		const home = await run({ hostId: "cfg:realbox" }, ["echo typed-$((6*7))-home", "exit", ""].join(String.fromCharCode(10)));
		expect(home).toContain("typed-42-home");
		const folderPath = posix(world.remote);
		const folder = await run(formatRemoteRef("cfg:realbox", folderPath), ["pwd", "echo typed-$((5*5))-folder", "exit", ""].join(String.fromCharCode(10)));
		expect(folder).toContain("typed-25-folder");
		expect(folder).toContain(folderPath);
	});

	it.skipIf(!haveSsh)("terminal through a real pty (ConPTY on Windows): real ssh accepts typed input and survives a resize", async () => {
		world = await setup({ answers: { hostkey: "yes" } });
		expect((await world.rt.connect("cfg:realbox")).status).toBe("connected");
		const pty = await import("@lydell/node-pty");
		type Step = { send: string; expect?: string } | { resize: [number, number] };
		const runPty = async (target: Parameters<typeof buildTerminalSpawn>[1], steps: Step[]): Promise<string> => {
			const spec = await buildTerminalSpawn(world!.rt, target);
			const term = pty.spawn(spec.file, spec.args, { name: "xterm-256color", cols: 80, rows: 24, cwd: world!.dir, env: { ...(process.env as Record<string, string>), ...spec.env } });
			let out = "";
			term.onData((d) => { out += d; });
			const exited = new Promise<void>((resolve) => { const t = setTimeout(() => { try { term.kill(); } catch { /* gone */ } resolve(); }, 40000); term.onExit(() => { clearTimeout(t); resolve(); }); });
			const waitFor = async (needle: string) => { const t0 = Date.now(); while (!out.includes(needle) && Date.now() - t0 < 25000) await new Promise((r) => setTimeout(r, 50)); };
			await new Promise((r) => setTimeout(r, 1500)); // let the remote shell start
			for (const step of steps) {
				if ("resize" in step) { term.resize(step.resize[0], step.resize[1]); await new Promise((r) => setTimeout(r, 300)); continue; }
				// The fake sshd gives the shell no remote tty (a real sshd turns CR into LF), so send CR LF; the stray CR is harmless.
				term.write(step.send + "\r\n");
				if (step.expect) await waitFor(step.expect);
			}
			await exited;
			return out;
		};
		const home = await runPty({ hostId: "cfg:realbox" }, [
			{ send: "echo pty-home-$((6*7))", expect: "pty-home-42" },
			{ resize: [120, 40] },
			{ send: "echo after-resize-$((7*6))", expect: "after-resize-42" },
			{ send: "exit" },
		]);
		expect(home).toContain("pty-home-42");
		expect(home).toContain("after-resize-42");
		const folderPath = posix(world.remote);
		const folder = await runPty(formatRemoteRef("cfg:realbox", folderPath), [
			{ send: "pwd", expect: folderPath },
			{ send: "echo pty-folder-$((5*5))", expect: "pty-folder-25" },
			{ send: "exit" },
		]);
		expect(folder).toContain("pty-folder-25");
		expect(folder).toContain(folderPath);
	});
});
