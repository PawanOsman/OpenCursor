#!/usr/bin/env node
/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

"use strict";
/*
 * A drop-in stand-in for the OpenSSH client, for tests only. It never touches the network or any real key:
 * the "remote" is a local POSIX shell. Behaviour is selected with environment variables:
 *
 *   FAKE_SSH_MODE   ok | refused | dns | timeout | unreachable | auth-fail | hostkey-unknown | hostkey-changed | password | prompt
 *   FAKE_SSH_STATE  directory for call logs and trust markers (required for hostkey/password modes)
 *   FAKE_SSH_PASSWORD  expected password (modes "password" and "prompt")
 *   FAKE_SSH_PROMPT  text asked through SSH_ASKPASS (mode "prompt")
 *   FAKE_SSH_DELAY_MS  artificial connect latency
 *   FAKE_SSH_BASH   shell used to run the "remote" command
 *
 * Creating the file <FAKE_SSH_STATE>/drop makes every later call fail like a dropped connection (exit 255).
 */
const { spawnSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const argv = process.argv.slice(2);
const WITH_ARG = new Set(["-F", "-o", "-p", "-i", "-l", "-J", "-L", "-R", "-D", "-O", "-E", "-c", "-S", "-b", "-B", "-m", "-w", "-W", "-e", "-I", "-Q", "-w"]);
const opts = {};
let alias = "";
let command;
let mode = process.env.FAKE_SSH_MODE || "ok";
let tty = false, verbose = false, queryG = false, version = false, controlOp = "";
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "--") { alias = argv[i + 1] || ""; command = argv.slice(i + 2).join(" "); if (argv.length <= i + 2) command = undefined; break; }
	if (a === "-V") { version = true; continue; }
	if (a === "-G") { queryG = true; continue; }
	if (a === "-tt" || a === "-t") { tty = true; continue; }
	if (/^-v+$/.test(a)) { verbose = true; continue; }
	if (a === "-O") { controlOp = argv[++i]; continue; }
	if (a === "-o") { const kv = argv[++i] || ""; const eq = kv.indexOf("="); if (eq > 0) opts[kv.slice(0, eq).toLowerCase()] = kv.slice(eq + 1); continue; }
	if (WITH_ARG.has(a)) { i++; continue; }
	if (a.startsWith("-")) continue;
	alias = a; command = argv.slice(i + 1).join(" ") || undefined; break;
}

const stateDir = process.env.FAKE_SSH_STATE || "";
const log = (obj) => { if (!stateDir) return; try { fs.mkdirSync(stateDir, { recursive: true }); fs.appendFileSync(path.join(stateDir, "calls.jsonl"), JSON.stringify(obj) + "\n"); } catch { /* ignore */ } };
log({ argv, alias, command, mode, askpass: process.env.SSH_ASKPASS ? "yes" : "no", home: process.env.HOME || "", sock: process.env.SSH_AUTH_SOCK });

if (version) { process.stderr.write("OpenSSH_fake_9.9p1, FakeSSL 1.0\n"); process.exit(0); }
if (queryG) {
	const host = opts.hostname || alias;
	process.stdout.write([`user ${opts.user || "fakeuser"}`, `hostname ${host}`, `port ${opts.port || 22}`, `identityfile ${opts.identityfile || "~/.ssh/id_fake"}`, ...(opts.proxyjump ? [`proxyjump ${opts.proxyjump}`] : []), "stricthostkeychecking " + (opts.stricthostkeychecking || "ask")].join("\n") + "\n");
	process.exit(0);
}
if (controlOp) process.exit(0);

const host = opts.hostname || alias;
const port = opts.port || "22";
const dbg = (s) => { if (verbose) process.stderr.write(`debug1: ${s}\n`); };
const delay = Number(process.env.FAKE_SSH_DELAY_MS || 0);
if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);

dbg("Reading configuration data /fake/ssh_config");
dbg(`Connecting to ${host} [10.0.0.1] port ${port}.`);

if (stateDir && fs.existsSync(path.join(stateDir, "drop"))) { process.stderr.write(`Connection to ${host} closed by remote host.\n`); process.exit(255); }
if (mode === "refused") { process.stderr.write(`ssh: connect to host ${host} port ${port}: Connection refused\n`); process.exit(255); }
if (mode === "dns") { process.stderr.write(`ssh: Could not resolve hostname ${host}: Name or service not known\n`); process.exit(255); }
if (mode === "timeout") { process.stderr.write(`ssh: connect to host ${host} port ${port}: Connection timed out\n`); process.exit(255); }
if (mode === "unreachable") { process.stderr.write(`ssh: connect to host ${host} port ${port}: No route to host\n`); process.exit(255); }
dbg("Connection established.");
dbg("kex: algorithm: curve25519-sha256");

function askpass(prompt) {
	const prog = process.env.SSH_ASKPASS;
	if (!prog || opts.batchmode === "yes") return undefined;
	let r;
	if (/\.(c|m)?js$/.test(prog)) r = spawnSync(process.execPath, [prog, prompt], { encoding: "utf8", env: process.env });
	else r = spawnSync(prog, [prompt], { encoding: "utf8", env: process.env, shell: /\.(cmd|bat)$/i.test(prog) });
	if (r.status !== 0) return undefined;
	return String(r.stdout).replace(/\r?\n$/, "");
}

const fingerprint = "SHA256:Zk0wPbF3Q1nCwq0k9mGm8N0P3b2xjWvCwYpTq0Zr1aU";
if (mode === "hostkey-changed") {
	process.stderr.write(["@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@", "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @", "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@", "Offending ED25519 key in /fake/known_hosts:1", "Host key verification failed."].join("\n") + "\n");
	process.exit(255);
}
if (mode === "hostkey-unknown" || opts.stricthostkeychecking === "yes") {
	const marker = path.join(stateDir || process.cwd(), "trusted");
	if (!fs.existsSync(marker)) {
		if (opts.batchmode === "yes" || opts.stricthostkeychecking === "yes") { process.stderr.write("Host key verification failed.\n"); process.exit(255); }
		const answer = askpass(`The authenticity of host '${host} (10.0.0.1)' can't be established.\nED25519 key fingerprint is ${fingerprint}.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `);
		if (answer !== "yes") { process.stderr.write("Host key verification failed.\n"); process.exit(255); }
		fs.writeFileSync(marker, "1");
	}
}
dbg(`Server host key: ssh-ed25519 ${fingerprint}`);
dbg("Authentications that can continue: publickey,password");

if (mode === "auth-fail") { process.stderr.write(`${opts.user || "fakeuser"}@${host}: Permission denied (publickey).\n`); process.exit(255); }
if (mode === "password") {
	let ok = false;
	for (let n = 0; n < 3 && !ok; n++) {
		const pw = askpass(`${opts.user || "fakeuser"}@${host}'s password: `);
		if (pw === undefined) break;
		ok = pw === (process.env.FAKE_SSH_PASSWORD || "secret");
	}
	if (!ok) { process.stderr.write(`${opts.user || "fakeuser"}@${host}: Permission denied (publickey,password).\n`); process.exit(255); }
}
if (mode === "prompt") {
	// Hands FAKE_SSH_PROMPT to SSH_ASKPASS verbatim (a key passphrase prompt, or server-chosen keyboard-interactive text) and accepts FAKE_SSH_PASSWORD.
	let ok = false;
	for (let n = 0; n < 2 && !ok; n++) {
		const answer = askpass(process.env.FAKE_SSH_PROMPT || "Password: ");
		if (answer === undefined) break;
		ok = answer === (process.env.FAKE_SSH_PASSWORD || "secret");
	}
	if (!ok) { process.stderr.write(`${opts.user || "fakeuser"}@${host}: Permission denied (publickey,keyboard-interactive).\n`); process.exit(255); }
}
dbg(`Authenticated to ${host} ([10.0.0.1]:${port}).`);

if (command === undefined) {
	if (tty) {
		const sh = findBash();
		const c = spawn(sh, ["-i"], { stdio: "inherit" });
		c.on("exit", (code) => process.exit(code ?? 0));
		return;
	}
	process.exit(0);
}
if (tty) process.stderr.write(`[fake-ssh tty session on ${host}]
`);
dbg(`Sending command: ${command}`);

function findBash() {
	if (process.env.FAKE_SSH_BASH) return process.env.FAKE_SSH_BASH;
	if (process.platform === "win32") {
		for (const p of ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"]) if (fs.existsSync(p)) return p;
	}
	return "bash";
}

// stdin/stdout/stderr pass straight through, like a remote exec channel.
// msys bash re-parses quotes in its Windows command line, so the script travels in a file, never in argv.
const scriptFile = path.join(require("node:os").tmpdir(), `oc-fake-ssh-${process.pid}-${Date.now()}.sh`);
fs.writeFileSync(scriptFile, command);
const cleanupScript = () => { try { fs.unlinkSync(scriptFile); } catch { /* gone */ } };
process.on("exit", cleanupScript);
const child = spawn(findBash(), [scriptFile], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, SSH_ASKPASS: "", FAKE_SSH_STATE: "" } });
// Piped (not inherited) so that killing this process closes the caller's pipes even if the remote command lingers.
process.stdin.pipe(child.stdin);
child.stdin.on("error", () => {});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on("exit", (code, signal) => process.exit(code === null ? (signal ? 255 : 0) : code));
child.on("error", (e) => { process.stderr.write(`ssh: ${e.message}\n`); process.exit(255); });
process.on("SIGTERM", () => { try { child.kill("SIGTERM"); } catch { /* done */ } });
