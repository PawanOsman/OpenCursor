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
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ showInputBox: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined), showWarningMessage: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined) }));
vi.mock("@opencursor/host", () => ({ window: { showOpenDialog: async () => undefined, showInputBox: host.showInputBox, showWarningMessage: host.showWarningMessage }, Uri: { file: (p: string) => ({ fsPath: p }) }, workspace: {} }));

import type { ClassifiedPrompt } from "./askpass";
import type { PromptPort } from "./connection";
import { hostPromptPort } from "./prompts";
import { RemoteRuntime, isPrivateOwnDirectory } from "./runtime";
import { SshError } from "./types";
import { runConnectionTest } from "./testConnection";
import { handleSshMessage } from "./settingsMessages";
import type { SshReply } from "./messages";
import { RemoteFs } from "./fs";
import { makeRig, posix, type Rig } from "./testSupport/helpers";

vi.setConfig({ testTimeout: 90_000 });
let rig: Rig | undefined;
afterEach(async () => { await rig?.cleanup(); rig = undefined; });

const HOST = "cfg:fakehost";
const answers = (map: Partial<Record<ClassifiedPrompt["kind"], string | undefined>>, seen: ClassifiedPrompt[] = []): PromptPort => ({
	async answer(p) { seen.push(p); return map[p.kind]; },
});
const calls = (r: Rig) => fs.readFileSync(path.join(r.state, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("HostConnection with the fake ssh", () => {
	it("connects, probes the server and runs commands with cwd, env and stdin", async () => {
		rig = await makeRig();
		const state = await rig.rt.connect(HOST);
		expect(state.status).toBe("connected");
		expect(state.serverInfo).toMatchObject({ caps: { find: true } });
		expect(state.serverInfo!.os.length).toBeGreaterThan(0);
		const conn = rig.rt.connection(HOST);
		const dir = posix(rig.remoteRoot);
		const r = await conn.run('pwd; echo "$FOO"; cat', { cwd: dir, env: { FOO: "bar baz" }, stdin: "from-stdin" });
		expect(r.code).toBe(0);
		expect(r.stdout.toString()).toContain("bar baz");
		expect(r.stdout.toString()).toContain("from-stdin");
		expect((await conn.run("exit 7")).code).toBe(7);
	});

	it("uses hardened non-interactive args for background commands (BatchMode, no forwards)", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		await rig.rt.connection(HOST).run("true");
		const all = calls(rig);
		const probe = all.find((c) => String(c.command).includes("uname"))!;
		const exec = all[all.length - 1];
		expect(exec.argv).toContain("BatchMode=yes");
		expect(probe.argv).not.toContain("BatchMode=yes");
		expect(exec.argv.join(" ")).toContain("ClearAllForwardings=yes");
		expect(exec.argv).toContain("--");
		expect(exec.argv.join(" ")).toContain("ssh_config"); // -F override
		expect(JSON.stringify(all)).not.toContain(".ssh");
	});

	it("caps output and flags truncation", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		const r = await rig.rt.connection(HOST).run("head -c 200000 /dev/zero", { maxBytes: 1000 });
		expect(r.truncated).toBe(true);
		expect(r.stdout.length).toBeLessThanOrEqual(1000);
	});

	it.each([
		["refused", "refused"], ["dns", "dns"], ["timeout", "timeout"], ["unreachable", "unreachable"], ["auth-fail", "auth"], ["hostkey-changed", "hostkey-changed"],
	])("classifies %s on connect", async (mode, kind) => {
		rig = await makeRig(mode);
		const state = await rig.rt.connect(HOST);
		expect(state.status).toBe("failed");
		expect(state.error?.kind).toBe(kind);
		expect(state.error?.hint).toBeTruthy();
	});

	it("asks the in-window prompt for an unknown host key and trusts on yes", async () => {
		const seen: ClassifiedPrompt[] = [];
		rig = await makeRig("hostkey-unknown", {}, answers({ hostkey: "yes" }, seen));
		const state = await rig.rt.connect(HOST);
		expect(state.status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "hostkey", host: expect.stringContaining("fakehost"), fingerprint: expect.stringMatching(/^SHA256:/), keyType: "ED25519" });
	});

	it("fails with hostkey-unknown when the user declines, and background runs never prompt", async () => {
		const seen: ClassifiedPrompt[] = [];
		rig = await makeRig("hostkey-unknown", {}, answers({ hostkey: "no" }, seen));
		const state = await rig.rt.connect(HOST);
		expect(state.status).toBe("failed");
		expect(state.error?.kind).toBe("hostkey-unknown");
		const before = seen.length;
		await expect(rig.rt.connection(HOST).run("true")).rejects.toBeInstanceOf(SshError);
		expect(seen.length).toBe(before);
	});

	it("password hosts: prompts, accepts the right password, rejects cancel, and only caches in memory when allowed", async () => {
		const seen: ClassifiedPrompt[] = [];
		rig = await makeRig("password", { FAKE_SSH_PASSWORD: "s3cret" }, answers({ password: "s3cret" }, seen));
		expect((await rig.rt.connect(HOST)).status).toBe("connected");
		expect(seen.some((p) => p.kind === "password" && p.secret)).toBe(true);
		expect(fs.readdirSync(rig.rt.sshDir).join("|")).not.toContain("s3cret");
		for (const f of fs.readdirSync(rig.rt.sshDir)) { const p = path.join(rig.rt.sshDir, f); if (fs.statSync(p).isFile()) expect(fs.readFileSync(p, "utf8")).not.toContain("s3cret"); }
		await rig.rt.disconnect(HOST);

		const wrong = await makeRig("password", { FAKE_SSH_PASSWORD: "s3cret" }, answers({ password: undefined }));
		await rig.cleanup(); rig = wrong;
		const failed = await rig.rt.connect(HOST);
		expect(failed.status).toBe("failed");
		expect(failed.error?.kind).toBe("auth");
	});

	it("remembers a password for the app run only when enabled (background commands then succeed)", async () => {
		rig = await makeRig("password", { FAKE_SSH_PASSWORD: "pw1" }, answers({ password: "pw1" }));
		rig.rt.updateSettings({ rememberPassphrase: true });
		expect((await rig.rt.connect(HOST)).status).toBe("connected");
		expect((await rig.rt.connection(HOST).run("echo ok")).stdout.toString().trim()).toBe("ok");
		await rig.rt.disconnect(HOST);
		// cache is cleared on disconnect: a background call must fail rather than prompt
		await expect(rig.rt.connection(HOST).run("echo ok")).rejects.toBeInstanceOf(SshError);
	});

	it("reports a dropped connection, reconnects with backoff when it returns, never replays", async () => {
		rig = await makeRig();
		const conn = (await rig.rt.connect(HOST), rig.rt.connection(HOST));
		const states: string[] = [];
		conn.on("state", (s) => states.push(s.status));
		fs.writeFileSync(path.join(rig.state, "drop"), "1");
		const err = await conn.run("echo hi").catch((e) => e);
		expect(err).toBeInstanceOf(SshError);
		expect(err.code).toBe("ECONNRESET");
		expect(err.message).toMatch(/lost; reconnecting/);
		expect(conn.state.status).toBe("reconnecting");
		fs.unlinkSync(path.join(rig.state, "drop"));
		await new Promise<void>((resolve, reject) => { const t = setTimeout(() => reject(new Error("no reconnect")), 4000); conn.on("state", (s) => { if (s.status === "connected") { clearTimeout(t); resolve(); } }); });
		expect(states).toContain("reconnecting");
		expect((await conn.run("echo back")).stdout.toString().trim()).toBe("back");
	});

	it("goes to failed instead of looping when reconnecting needs a login", async () => {
		rig = await makeRig("ok");
		const conn = (await rig.rt.connect(HOST), rig.rt.connection(HOST));
		fs.writeFileSync(path.join(rig.state, "drop"), "1");
		await conn.run("true").catch(() => {});
		fs.unlinkSync(path.join(rig.state, "drop"));
		// switch the fake server to demand auth from now on
		(rig.rt as any).init.extraEnv.FAKE_SSH_MODE = "auth-fail";
		await new Promise<void>((resolve) => { const t = setInterval(() => { if (conn.state.status === "failed") { clearInterval(t); resolve(); } }, 20); });
		expect(conn.state.error?.kind).toBe("auth");
		expect(conn.state.error?.hint).toMatch(/Reconnect/);
	});

	it("limits concurrent children per host and queues the rest FIFO", async () => {
		rig = await makeRig();
		rig.rt.updateSettings({ maxConcurrent: 2 });
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const marker = posix(path.join(rig.remoteRoot, "order"));
		await Promise.all([1, 2, 3, 4].map((n) => conn.run(`echo s${n} >> ${marker}; sleep 1; echo e${n} >> ${marker}`)));
		// No timing assumptions: replay the log and check that at most two commands were ever running, and that they started in order.
		const events = fs.readFileSync(path.join(rig.remoteRoot, "order"), "utf8").trim().split(/\s+/);
		let running = 0, peak = 0;
		for (const e of events) { running += e[0] === "s" ? 1 : -1; peak = Math.max(peak, running); }
		expect(peak).toBeLessThanOrEqual(2);
		const starts = events.filter((e) => e[0] === "s");
		expect(starts.slice(0, 2).sort()).toEqual(["s1", "s2"]); // the first two run concurrently, so their spawn order is a race
		expect(starts.slice(2).sort()).toEqual(["s3", "s4"]); // the queued pair is released as the first two end together, so their spawn order is a race too
		// With a single slot nothing overlaps, so the commands start in exactly the order they were queued.
		rig.rt.updateSettings({ maxConcurrent: 1 });
		const serial = posix(path.join(rig.remoteRoot, "serial"));
		await Promise.all([1, 2, 3].map((n) => conn.run(`echo q${n} >> ${serial}`)));
		expect(fs.readFileSync(path.join(rig.remoteRoot, "serial"), "utf8").trim().split(/\s+/)).toEqual(["q1", "q2", "q3"]);
	});

	it("disconnect kills running children and rejects new work", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const pending = conn.run("sleep 30").catch((e) => e);
		await new Promise((r) => setTimeout(r, 400));
		await conn.disconnect();
		const result = await pending;
		expect(result instanceof Error || (result && "code" in result)).toBe(true);
		expect(conn.state.status).toBe("disconnected");
		await expect(conn.run("true")).rejects.toBeInstanceOf(SshError);
	});

	it("aborts a running command via AbortSignal", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		const ac = new AbortController();
		const p = rig.rt.connection(HOST).run("sleep 30", { signal: ac.signal }).catch((e) => e);
		setTimeout(() => ac.abort(), 300);
		const e = await p;
		expect(e.name).toBe("AbortError");
	});

	it("streams a spawned job with the pid header stripped and can kill the remote tree on cancel", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const dir = posix(rig.remoteRoot);
		const proc = conn.spawn(`echo out; echo err >&2; echo $$ > ${dir}/pid; sleep 30`, { cwd: dir });
		let out = "", err = "";
		proc.stdout!.on("data", (d) => (out += d));
		proc.stderr!.on("data", (d) => (err += d));
		await new Promise<void>((resolve, reject) => { const t0 = Date.now(); const t = setInterval(() => { if (out.includes("out") && err.includes("err")) { clearInterval(t); resolve(); } else if (Date.now() - t0 > 8000) { clearInterval(t); reject(new Error(`no output: ${out}|${err}`)); } }, 30); });
		expect(err).not.toContain("__OC_PID__");
		expect(err.trim()).toBe("err");
		const remotePid = Number(fs.readFileSync(path.join(rig.remoteRoot, "pid"), "utf8").trim());
		expect(remotePid).toBeGreaterThan(0);
		const closed = new Promise((r) => proc.once("close", r));
		const killed = conn.killRemote(proc);
		proc.kill();
		expect(await killed).toBe(true);
		await closed;
		expect(proc.exitCode !== 0 || proc.signalCode !== null).toBe(true);
	}, 30_000);
});

describe("connection test flow", () => {
	it("streams log lines and phases and returns server info", async () => {
		rig = await makeRig("hostkey-unknown", {}, answers({ hostkey: "yes" }));
		const events: { phase: string; name?: string; line?: string }[] = [];
		const result = await runConnectionTest(rig.rt, { id: HOST }, (e) => events.push(e));
		expect(result.ok).toBe(true);
		expect(result.serverInfo).toBeTruthy();
		expect(result.latencyMs).toBeGreaterThanOrEqual(0);
		const phases = events.filter((e) => e.phase === "phase").map((e) => e.name);
		expect(phases).toEqual(expect.arrayContaining(["resolve", "tcp", "kex", "auth", "exec"]));
		expect(events.some((e) => e.phase === "log" && /Connection established/.test(e.line ?? ""))).toBe(true);
		expect(result.log).not.toMatch(/OC_ASKPASS_TOKEN/);
	});

	it("tests an unsaved draft without storing it", async () => {
		rig = await makeRig("refused");
		const result = await runConnectionTest(rig.rt, { host: { alias: "draft", hostName: "10.9.9.9", user: "me" } }, () => {});
		expect(result.ok).toBe(false);
		expect(result.error?.kind).toBe("refused");
		expect(rig.rt.hostStore.list()).toEqual([]);
		const argv = calls(rig).at(-1).argv.join(" ");
		expect(argv).toContain("HostName=10.9.9.9");
	});

	it("returns the fingerprint for an untrusted host when the user declines", async () => {
		rig = await makeRig("hostkey-unknown", {}, answers({ hostkey: "no" }));
		const result = await runConnectionTest(rig.rt, { id: HOST }, () => {});
		expect(result.ok).toBe(false);
		expect(result.error?.kind).toBe("hostkey-unknown");
	});

	it("can be cancelled", async () => {
		rig = await makeRig("ok", { FAKE_SSH_DELAY_MS: "3000" });
		const ac = new AbortController();
		setTimeout(() => ac.abort(), 400);
		const result = await runConnectionTest(rig.rt, { id: HOST }, () => {}, ac.signal);
		expect(result.ok).toBe(false);
		expect(result.error?.kind).toBe("cancelled");
	});

	it("reports a missing ssh binary without spawning anything", async () => {
		rig = await makeRig();
		(rig.rt as any).getBinary = async () => undefined;
		const result = await runConnectionTest(rig.rt, { id: HOST }, () => {});
		expect(result).toMatchObject({ ok: false, error: { kind: "no-ssh" } });
	});
});

describe("settings messages", () => {
	const collect = (rt: Rig["rt"]) => {
		const out: SshReply[] = [];
		return { out, send: (m: Parameters<typeof handleSshMessage>[0]) => handleSshMessage(m, (r) => out.push(r), rt) };
	};

	it("lists config + saved hosts and the binary", async () => {
		rig = await makeRig();
		const { out, send } = collect(rig.rt);
		await send({ type: "sshHosts" });
		const data = out[0] as Extract<SshReply, { type: "sshHostsData" }>;
		expect(data.binary?.version).toContain("OpenSSH_fake");
		const h = data.config.find((c) => c.alias === "fakehost")!;
		expect(h).toMatchObject({ id: "cfg:fakehost", hostName: "fakehost", user: "fakeuser", port: 22 });
	});

	it("saves, validates, deletes and rejects config-alias collisions", async () => {
		rig = await makeRig();
		const { out, send } = collect(rig.rt);
		await send({ type: "sshSaveHost", host: { alias: "new", hostName: "h.example", user: "u" }, requestId: "r1" });
		expect(out.find((r) => r.type === "sshSaved")).toBeTruthy();
		await send({ type: "sshSaveHost", host: { alias: "fakehost", hostName: "x" } });
		expect(out.some((r) => r.type === "sshError" && /SSH config/.test(r.message))).toBe(true);
		await send({ type: "sshSaveHost", host: { alias: "bad alias", hostName: "x" } });
		expect(out.some((r) => r.type === "sshError" && r.field === "alias")).toBe(true);
		const id = rig.rt.hostStore.list()[0].id;
		await send({ type: "sshDeleteHost", id });
		expect(rig.rt.hostStore.list()).toEqual([]);
	});

	it("runs and cancels tests and reports unavailability without a runtime", async () => {
		rig = await makeRig("refused");
		const { out, send } = collect(rig.rt);
		await send({ type: "sshTest", requestId: "t1", id: HOST });
		const done = out.find((r) => r.type === "sshTestEvent" && r.phase === "done") as Extract<SshReply, { type: "sshTestEvent" }>;
		expect(done.result?.error?.kind).toBe("refused");
		const none: SshReply[] = [];
		await handleSshMessage({ type: "sshHosts" }, (r) => none.push(r), null);
		expect(none[0]).toMatchObject({ type: "sshUnavailable" });
	});

	it("persists settings under the data dir and sanitises them", async () => {
		rig = await makeRig();
		const { send } = collect(rig.rt);
		await send({ type: "sshSetSettings", settings: { maxConcurrent: 99, rememberPassphrase: true, defaultHostKeyMode: "bogus" as never } });
		expect(rig.rt.settings.maxConcurrent).toBe(16);
		expect(rig.rt.settings.defaultHostKeyMode).toBe("ask");
		expect(JSON.parse(fs.readFileSync(path.join(rig.rt.sshDir, "settings.json"), "utf8")).rememberPassphrase).toBe(true);
	});
});

describe("RemoteFs through the fake ssh", () => {
	it("reads and writes via the scope and confines nothing by itself", async () => {
		rig = await makeRig();
		const scope = rig.rt.scopeFor(HOST, posix(rig.remoteRoot));
		const f = new RemoteFs(scope.exec);
		const p = posix(path.join(rig.remoteRoot, "via ssh.txt"));
		await f.writeFile(p, "over the wire");
		expect(fs.readFileSync(path.join(rig.remoteRoot, "via ssh.txt"), "utf8")).toBe("over the wire");
		expect(await f.readFile(p, "utf8")).toBe("over the wire");
		expect(rig.rt.statuses()[HOST].status).toBe("connected"); // first op connected lazily
	});

	it("folder browser lists directories first, resolves symlinks to dirs and creates folders", async () => {
		rig = await makeRig();
		const dir = posix(rig.remoteRoot);
		fs.mkdirSync(path.join(rig.remoteRoot, "zdir"));
		fs.mkdirSync(path.join(rig.remoteRoot, "adir"));
		fs.writeFileSync(path.join(rig.remoteRoot, "file.txt"), "12345");
		const dirsOnly = await rig.rt.list(HOST, dir);
		expect(dirsOnly.entries.map((e) => e.name)).toEqual(["adir", "zdir"]);
		const all = await rig.rt.list(HOST, dir, { files: true });
		expect(all.entries.map((e) => e.name)).toEqual(["adir", "zdir", "file.txt"]);
		expect(all.entries[2]).toMatchObject({ dir: false, size: 5 });
		expect(all.parent).toBeTruthy();
		await rig.rt.mkdir(HOST, `${dir}/made/deep`);
		expect(fs.existsSync(path.join(rig.remoteRoot, "made", "deep"))).toBe(true);
		await expect(rig.rt.list(HOST, `${dir}/missing`)).rejects.toMatchObject({ code: "ENOENT" });
		expect((await rig.rt.home(HOST)).roots).toContain("/");
	});
});

describe("disconnect and queued commands", () => {
	it("rejects queued commands on disconnect instead of starting new ssh children", async () => {
		rig = await makeRig();
		rig.rt.updateSettings({ maxConcurrent: 1 });
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const running = conn.run("sleep 30").catch((e) => e);
		await new Promise((r) => setTimeout(r, 300));
		const queued = conn.run("echo should-not-run").catch((e) => e);
		await new Promise((r) => setTimeout(r, 100));
		const before = calls(rig).length;
		await conn.disconnect();
		expect(await queued).toBeInstanceOf(SshError);
		await running;
		await new Promise((r) => setTimeout(r, 300));
		expect(calls(rig).filter((c) => String(c.command).includes("should-not-run"))).toHaveLength(0);
		expect(calls(rig).length).toBe(before);
	});
	it("a queued command honours its AbortSignal while waiting", async () => {
		rig = await makeRig();
		rig.rt.updateSettings({ maxConcurrent: 1 });
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const running = conn.run("sleep 3").catch((e) => e);
		await new Promise((r) => setTimeout(r, 300));
		const ac = new AbortController();
		const queued = conn.run("echo nope", { signal: ac.signal }).catch((e) => e);
		ac.abort();
		expect(((await queued) as Error).name).toBe("AbortError");
		await running;
	});
	it("sends very long scripts on stdin instead of one argv element", async () => {
		rig = await makeRig();
		await rig.rt.connect(HOST);
		const conn = rig.rt.connection(HOST);
		const pad = "# " + "x".repeat(9000);
		const r = await conn.run(`${pad}\necho long-ok`);
		expect(r.stdout.toString()).toContain("long-ok");
		expect(calls(rig).some((c) => String(c.command) === "sh -s")).toBe(true);
	});
});

describe("prompts the server writes cannot pass as local prompts", () => {
	const SERVER_TEXT = "(tester@fake.example) Enter passphrase for key 'C:\\Users\\x\\.ssh\\id_ed25519': ";
	/** A rig whose fake ssh asks `prompt` once through SSH_ASKPASS. `prompt` may be set after the rig exists (it needs the rig's HOME). */
	async function promptRig(prompt: string | ((home: string) => string), seen: ClassifiedPrompt[]) {
		rig = await makeRig("prompt", { FAKE_SSH_PASSWORD: "pw", FAKE_SSH_PROMPT: typeof prompt === "string" ? prompt : "" }, answers({ keyboard: "pw", passphrase: "pw" }, seen));
		if (typeof prompt === "function") rig.rt.init.extraEnv!.FAKE_SSH_PROMPT = prompt(rig.dir);
		rig.rt.updateSettings({ rememberPassphrase: true });
		return rig;
	}
	const background = (r: Rig) => r.rt.connection(HOST).run("echo ok");

	it("shows keyboard-interactive text that imitates a key passphrase as a keyboard prompt and never remembers or replays the answer", async () => {
		const seen: ClassifiedPrompt[] = [];
		const r = await promptRig(SERVER_TEXT, seen);
		expect((await r.rt.connect(HOST)).status).toBe("connected");
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ kind: "keyboard", secret: true, text: SERVER_TEXT.trim() });
		expect(seen[0].keyPath).toBeUndefined();
		// Nothing was cached: a background call (BatchMode, no dialog) gets no answer from a cache and fails.
		await expect(background(r)).rejects.toBeInstanceOf(SshError);
	});

	it("downgrades a passphrase prompt for a key this connection does not offer", async () => {
		const seen: ClassifiedPrompt[] = [];
		const r = await promptRig(`Enter passphrase for key '${path.join(path.parse(process.cwd()).root, "somewhere", "else", "id_rsa")}': `, seen);
		expect((await r.rt.connect(HOST)).status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "keyboard" });
		expect(seen[0].keyPath).toBeUndefined();
		await expect(background(r)).rejects.toBeInstanceOf(SshError);
	});

	it("keeps a passphrase prompt for ssh's default key as a real passphrase prompt, remembered for the app run", async () => {
		const seen: ClassifiedPrompt[] = [];
		const r = await promptRig((home) => `Enter passphrase for key '${path.join(home, ".ssh", "id_ed25519")}': `, seen);
		expect((await r.rt.connect(HOST)).status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "passphrase", secret: true });
		expect((await background(r)).stdout.toString().trim()).toBe("ok");
	});

	it("offers the IdentityFile the ssh config names (ssh -G) and a saved host's own identity file", async () => {
		const seen: ClassifiedPrompt[] = [];
		const r = await promptRig((home) => `Enter passphrase for key '${path.join(home, ".ssh", "id_fake")}': `, seen); // the fake `ssh -G` reports ~/.ssh/id_fake
		expect((await r.rt.connect(HOST)).status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "passphrase" });
		await r.rt.disconnect(HOST);

		const own = path.join(r.dir, "keys", "work key");
		const saved = r.rt.hostStore.save({ alias: "mine", hostName: "mine.example", identityFile: own, auth: "key", hostKeyPolicy: "ask", knownHostsMode: "user" }, r.rt.configAliases());
		r.rt.init.extraEnv!.FAKE_SSH_PROMPT = `Enter passphrase for key '${own}': `;
		seen.length = 0;
		expect((await r.rt.connect(saved.id)).status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "passphrase", keyPath: own });
		r.rt.init.extraEnv!.FAKE_SSH_PROMPT = `Enter passphrase for key '${path.join(r.dir, "keys", "other")}': `;
		await r.rt.disconnect(saved.id);
		seen.length = 0;
		expect((await r.rt.connect(saved.id)).status).toBe("connected");
		expect(seen[0]).toMatchObject({ kind: "keyboard" });
	});

	it("titles a server prompt as one and keeps the local titles for local prompts", async () => {
		const port = hostPromptPort();
		host.showInputBox.mockClear();
		host.showInputBox.mockResolvedValue("typed");
		await port.answer({ kind: "keyboard", text: SERVER_TEXT.trim(), secret: true }, "tester@box");
		expect(host.showInputBox).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Server prompt from tester@box", prompt: SERVER_TEXT.trim(), password: true }));
		await port.answer({ kind: "passphrase", text: "Enter passphrase for key '/k':", keyPath: "/k", secret: true }, "tester@box");
		expect(host.showInputBox).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Key passphrase (/k)" }));
		await port.answer({ kind: "password", text: "bob@h's password:", user: "bob", host: "h", secret: true }, "tester@box");
		expect(host.showInputBox).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Password for bob@h" }));
		const titles = host.showInputBox.mock.calls.map((c) => (c[0] as { title: string }).title);
		expect(titles[0]).not.toMatch(/Key passphrase|Password for/);
		host.showInputBox.mockReset();
		host.showInputBox.mockResolvedValue(undefined);
	});
});

describe("ssh program and config path changes need a native confirmation", () => {
	const collect = (rt: Rig["rt"]) => {
		const out: SshReply[] = [];
		return { out, send: (m: Parameters<typeof handleSshMessage>[0]) => handleSshMessage(m, (r) => out.push(r), rt) };
	};
	const NEW_BIN = path.join(path.parse(process.cwd()).root, "tools", "ssh-wrapper.exe");
	const NEW_CONFIG = path.join(path.parse(process.cwd()).root, "tools", "ssh_config");

	it("names the new path in a modal and saves nothing when it is declined", async () => {
		rig = await makeRig();
		const { out, send } = collect(rig.rt);
		const before = { binaryPath: rig.rt.settings.binaryPath, configPath: rig.rt.settings.configPath };
		host.showWarningMessage.mockReset();
		host.showWarningMessage.mockResolvedValue(undefined);
		await send({ type: "sshSetSettings", settings: { binaryPath: NEW_BIN, maxConcurrent: 2 } });
		expect(host.showWarningMessage).toHaveBeenCalledTimes(1);
		expect(host.showWarningMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ modal: true, detail: expect.stringContaining(NEW_BIN) }), "Use this path");
		expect(rig.rt.settings).toMatchObject(before);
		expect(rig.rt.settings.maxConcurrent).not.toBe(2); // the rest of the patch is dropped with it
		expect(out.at(-1)).toMatchObject({ type: "sshHostsData", settings: expect.objectContaining(before) });
		await send({ type: "sshSetSettings", settings: { configPath: NEW_CONFIG } });
		expect(host.showWarningMessage).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ detail: expect.stringContaining(NEW_CONFIG) }), "Use this path");
		expect(rig.rt.settings.configPath).toBe(before.configPath);
	});

	it("saves the new path once the user confirms, and asks nothing for unchanged or cleared paths and unrelated settings", async () => {
		rig = await makeRig();
		const { send } = collect(rig.rt);
		host.showWarningMessage.mockReset();
		host.showWarningMessage.mockResolvedValue("Use this path");
		await send({ type: "sshSetSettings", settings: { binaryPath: NEW_BIN } });
		expect(host.showWarningMessage).toHaveBeenCalledTimes(1);
		expect(rig.rt.settings.binaryPath).toBe(NEW_BIN);
		host.showWarningMessage.mockClear();
		await send({ type: "sshSetSettings", settings: { binaryPath: NEW_BIN, rememberPassphrase: true } }); // same path
		await send({ type: "sshSetSettings", settings: { maxConcurrent: 3 } });
		await send({ type: "sshSetSettings", settings: { binaryPath: undefined } }); // back to the default program
		expect(host.showWarningMessage).not.toHaveBeenCalled();
		expect(rig.rt.settings).toMatchObject({ binaryPath: undefined, rememberPassphrase: true, maxConcurrent: 3 });
	});
});

describe("ControlMaster socket directory", () => {
	it("accepts only a real directory, owned by this user, that nobody else can enter", () => {
		const stat = (over: Record<string, unknown> = {}) => ({ isDirectory: () => true, isSymbolicLink: () => false, uid: 1000, mode: 0o40700, ...over }) as Parameters<typeof isPrivateOwnDirectory>[0];
		expect(isPrivateOwnDirectory(stat(), 1000)).toBe(true);
		expect(isPrivateOwnDirectory(stat({ uid: 0 }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ mode: 0o40755 }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ mode: 0o40770 }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ mode: 0o40707 }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ isSymbolicLink: () => true }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ isDirectory: () => false }), 1000)).toBe(false);
		expect(isPrivateOwnDirectory(stat({ uid: 4242 }), undefined)).toBe(true); // platforms without uids
	});

	it.skipIf(process.platform === "win32")("refuses a pre-created open directory and uses an unpredictable private temp directory when the data path is long", () => {
		const base = fs.mkdtempSync(path.join(os.tmpdir(), "oc-ctl-"));
		try {
			const shortData = path.join(base, "d");
			fs.mkdirSync(path.join(shortData, "ctl"), { recursive: true, mode: 0o777 });
			fs.chmodSync(path.join(shortData, "ctl"), 0o777);
			expect(new RemoteRuntime({ dataDir: shortData, askpass: false }).controlDir).toBeUndefined();
			fs.chmodSync(path.join(shortData, "ctl"), 0o700);
			expect(new RemoteRuntime({ dataDir: shortData, askpass: false }).controlDir).toBe(path.join(shortData, "ctl"));

			const longData = path.join(base, "x".repeat(70));
			const first = new RemoteRuntime({ dataDir: longData, askpass: false }).controlDir!;
			expect(path.basename(first)).toMatch(/^oc-ssh-[A-Za-z0-9]{6}$/);
			expect(path.basename(first)).not.toBe(`oc-ssh-${process.getuid?.()}`);
			expect(fs.statSync(first).mode & 0o077).toBe(0);
			expect(new RemoteRuntime({ dataDir: longData, askpass: false }).controlDir).toBe(first); // created once per process
			fs.rmSync(first, { recursive: true, force: true });
		} finally { fs.rmSync(base, { recursive: true, force: true }); }
	});
});
