/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as net from "node:net";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskpassServer, classifyPrompt, isPlainScriptArg } from "./askpass";
import { tmpDir } from "./testSupport/helpers";

describe("classifyPrompt", () => {
	it("recognises the real OpenSSH prompt strings", () => {
		const hk = classifyPrompt("The authenticity of host 'example.org (93.184.216.34)' can't be established.\nED25519 key fingerprint is SHA256:abcDEF123+/=.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ");
		expect(hk).toMatchObject({ kind: "hostkey", keyType: "ED25519", fingerprint: "SHA256:abcDEF123+/=", secret: false });
		expect(classifyPrompt("bob@example.org's password: ")).toMatchObject({ kind: "password", user: "bob", host: "example.org", secret: true });
		expect(classifyPrompt("Password for bob@example.org: ")).toMatchObject({ kind: "password", secret: true });
		expect(classifyPrompt("Enter passphrase for key '/home/u/.ssh/id_ed25519': ")).toMatchObject({ kind: "passphrase", keyPath: "/home/u/.ssh/id_ed25519", secret: true });
		expect(classifyPrompt("Enter passphrase for /home/u/.ssh/id_rsa: ")).toMatchObject({ kind: "passphrase", secret: true });
		expect(classifyPrompt("Verification code: ")).toMatchObject({ kind: "keyboard" });
		expect(classifyPrompt("Something else entirely")).toMatchObject({ kind: "unknown", secret: false });
	});
	it("never treats server keyboard-interactive text as a local passphrase or password prompt", () => {
		// OpenSSH prefixes keyboard-interactive prompts with "(user@host) ": the text is the server's, whatever it says.
		const spoof = classifyPrompt("(u@h) Enter passphrase for key 'C:\\x': ");
		expect(spoof).toMatchObject({ kind: "keyboard", secret: true, text: "(u@h) Enter passphrase for key 'C:\\x':" });
		expect(spoof.keyPath).toBeUndefined();
		expect(classifyPrompt("(root@evil.example) Password: ")).toMatchObject({ kind: "keyboard" });
		expect(classifyPrompt("(u@h) The authenticity of host 'x' can't be established.")).toMatchObject({ kind: "keyboard" });
		// Without the prefix it is ssh's own prompt for a local key, and the regex is anchored at the start.
		expect(classifyPrompt("Enter passphrase for key 'C:\\x':")).toMatchObject({ kind: "passphrase", keyPath: "C:\\x", secret: true });
		expect(classifyPrompt("Please Enter passphrase for key 'C:\\x':").kind).not.toBe("passphrase");
	});
	it("still classifies a host-key prompt truncated after the first line", () => {
		expect(classifyPrompt("The authenticity of host 'h (1.2.3.4)' can't be established.")).toMatchObject({ kind: "hostkey", host: "h (1.2.3.4)" });
	});
});

vi.setConfig({ testTimeout: 90_000 });
let server: AskpassServer | undefined;
let dir: string | undefined;
afterEach(async () => { await server?.stop(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); server = undefined; dir = undefined; });

/** How ssh really starts the helper: Windows runs node itself as SSH_ASKPASS (preload via NODE_OPTIONS), elsewhere a sh launcher runs the script. */
function helperArgs(prompt: string): string[] { return process.platform === "win32" ? [prompt] : [path.join(dir!, "askpass.cjs"), prompt]; }

function runHelper(env: Record<string, string>, prompt: string) {
	return spawnSync(process.execPath, helperArgs(prompt), { env: { ...process.env, ...env }, encoding: "utf8", timeout: 8000 });
}

describe("AskpassServer", () => {
	it("routes an answer to the helper over the local pipe and wipes the token afterwards", async () => {
		dir = tmpDir("oc-ap-");
		server = new AskpassServer(dir);
		await server.start();
		const asked: string[] = [];
		const reg = server.register({ hostId: "h", ask: async (p) => { asked.push(p.kind); return "pw-answer"; } });
		const r = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
			const child = require("node:child_process").spawn(process.execPath, helperArgs("bob@h's password: "), { env: { ...process.env, ...reg.env } });
			let out = "";
			child.stdout.on("data", (d: Buffer) => (out += d));
			child.on("close", (code: number | null) => resolve({ status: code, stdout: out }));
		});
		expect(r).toEqual({ status: 0, stdout: "pw-answer\n" });
		expect(asked).toEqual(["password"]);
		reg.dispose();
		expect(server.activeAttempts).toBe(0);
	});

	it("exits non-zero on cancel, on a wrong token and past the prompt cap", async () => {
		dir = tmpDir("oc-ap-");
		server = new AskpassServer(dir);
		await server.start();
		const cancel = server.register({ hostId: "h", ask: async () => undefined });
		const run = (env: Record<string, string>, prompt: string) => new Promise<number | null>((resolve) => {
			const c = require("node:child_process").spawn(process.execPath, helperArgs(prompt), { env: { ...process.env, ...env } });
			c.on("close", (code: number | null) => resolve(code));
		});
		expect(await run(cancel.env, "password: ")).toBe(1);
		expect(await run({ ...cancel.env, OC_ASKPASS_TOKEN: "wrong" }, "password: ")).toBe(1);
		const capped = server.register({ hostId: "h", maxPrompts: 1, ask: async () => "x" });
		expect(await run(capped.env, "password: ")).toBe(0);
		expect(await run(capped.env, "password: ")).toBe(1);
	});

	it("rejects malformed and oversized input without crashing", async () => {
		dir = tmpDir("oc-ap-");
		server = new AskpassServer(dir);
		await server.start();
		await new Promise<void>((resolve) => { const s = net.connect(server!.pipePath, () => { s.write("not json\n"); }); s.on("close", () => resolve()); s.on("error", () => resolve()); });
		await new Promise<void>((resolve) => { const s = net.connect(server!.pipePath, () => { s.write("x".repeat(40000)); }); s.on("close", () => resolve()); s.on("error", () => resolve()); });
		const reg = server.register({ hostId: "h", ask: async () => "ok" });
		expect(reg.env.SSH_ASKPASS_REQUIRE).toBe("force");
		expect(fs.readFileSync(server.launcher, "utf8")).not.toContain(reg.env.OC_ASKPASS_TOKEN);
	});
});

describe("askpass launcher and shell metacharacters", () => {
	it("passes a hostile prompt byte for byte and never runs it", async () => {
		dir = tmpDir("oc-ap-");
		server = new AskpassServer(dir);
		await server.start();
		const marker = path.join(dir, "pwned.txt").split("\\").join("/");
		const hostile = `foo" & echo x> "${marker}" & "\nline2 %PATH% | calc ^& $(touch ${marker}) \`id\``;
		const seen: string[] = [];
		const reg = server.register({ hostId: "h", ask: async (p) => { seen.push(p.text); return "ok"; } });
		const r = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
			const child = require("node:child_process").spawn(process.execPath, helperArgs(hostile), { env: { ...process.env, ...reg.env } });
			let out = "";
			child.stdout.on("data", (d: Buffer) => (out += d));
			child.on("close", (code: number | null) => resolve({ status: code, stdout: out }));
		});
		expect(r).toEqual({ status: 0, stdout: "ok\n" });
		expect(seen).toEqual([hostile.trim()]);
		expect(fs.existsSync(marker)).toBe(false);
		if (process.platform === "win32") expect(server.launcher).toBe(process.execPath); // no .cmd/.bat launcher
	});
});

describe("preloaded helper: a prompt is never run as a script", () => {
	/** The isPlainScriptArg the helper really contains, read back out of the written askpass.cjs (not the TypeScript export). */
	async function writtenHelper() {
		dir = tmpDir("oc-ap-");
		server = new AskpassServer(dir);
		await server.start();
		const source = fs.readFileSync(path.join(dir, "askpass.cjs"), "utf8");
		const head = "const isPlainScriptArg = ";
		const start = source.indexOf(head);
		const end = source.indexOf("function realScript()");
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const fn = new Function(`return ${source.slice(start + head.length, end).trim().replace(/;$/, "")}`)() as typeof isPlainScriptArg;
		return { source, fn };
	}

	it("writes single-escaped regexes and one shared implementation into askpass.cjs", async () => {
		const { source } = await writtenHelper();
		// In the file these are plain regex literals (a doubled backslash inside a class means one backslash), not twice-escaped text.
		expect(source).toContain(String.raw`/^[\\/]{2}/.test(a)`);
		expect(source).toContain(String.raw`/(^|[\\/])\.\.([\\/]|$)/.test(a)`);
		expect(source).toContain(String.raw`/\.(?:c|m)?js$/i.test(a)`);
		expect(source).not.toContain(String.raw`[\\\\/]`);
		expect(source).toContain(isPlainScriptArg.toString());
		expect(source).toContain("isPlainScriptArg(String(raw[1]), require(\"fs\").statSync)");
		expect(source).toContain("if (preloaded && realScript()) return;");
		expect(source).toContain("if (!Array.isArray(raw) || raw.length < 2) process.exit(1);"); // the prompt branch still fails closed when the command line is unreadable
	});

	it("accepts one local script path and rejects UNC paths, '..' segments and prompt text", async () => {
		const { fn } = await writtenHelper();
		const script = path.join(dir!, "proxy.js");
		fs.writeFileSync(script, "// proxy");
		fs.writeFileSync(path.join(dir!, "notes.txt"), "text");
		fs.mkdirSync(path.join(dir!, "folder.js"));
		for (const impl of [fn, isPlainScriptArg]) {
			expect(impl(script, fs.statSync)).toBe(true);
			expect(impl("\\\\host\\share\\x.js", fs.statSync)).toBe(false);
			expect(impl("//host/share/x.js", fs.statSync)).toBe(false);
			expect(impl("(user@host) /../../x.js", fs.statSync)).toBe(false);
			expect(impl("..\\x.js", fs.statSync)).toBe(false);
			expect(impl("sub/../x.js", fs.statSync)).toBe(false);
			expect(impl("Password:", fs.statSync)).toBe(false);
			expect(impl("bob@h's password: ", fs.statSync)).toBe(false);
			expect(impl(path.join(dir!, "notes.txt"), fs.statSync)).toBe(false); // not a script extension
			expect(impl(path.join(dir!, "folder.js"), fs.statSync)).toBe(false); // a directory
			expect(impl(path.join(dir!, "missing.js"), fs.statSync)).toBe(false);
		}
	});

	it("still runs a plain local script, but sends a path-looking prompt to the prompt window", async () => {
		await writtenHelper();
		const script = path.join(dir!, "proxy.js");
		fs.writeFileSync(script, "process.stdout.write('proxy ran')");
		const seen: string[] = [];
		const reg = server!.register({ hostId: "h", ask: async (p) => { seen.push(p.text); return "answered"; } });
		// What register() sets on Windows, on every platform: the helper preloaded into any node process ssh starts.
		const preload = { NODE_OPTIONS: `--require "${path.join(dir!, "askpass.cjs").split("\\").join("/")}"`, OC_ASKPASS_PRELOAD: "1" };
		// Async on purpose: the prompt server lives in this process, so a blocking spawn would starve it.
		const run = (arg: string) => new Promise<{ status: number | null; stdout: string }>((resolve) => {
			const child = spawn(process.execPath, [arg], { env: { ...process.env, ...reg.env, ...preload } });
			let stdout = "";
			child.stdout.on("data", (d: Buffer) => (stdout += d));
			child.on("close", (status) => resolve({ status, stdout }));
		});
		expect(await run(script)).toEqual({ status: 0, stdout: "proxy ran" });
		expect(seen).toEqual([]);
		const prompts = ["\\\\localhost\\share\\x.js", "(user@host) /../../x.js", "Password:"];
		for (const prompt of prompts) expect({ prompt, ...await run(prompt) }).toEqual({ prompt, status: 0, stdout: "answered\n" });
		expect(seen).toEqual(prompts);
	});
});
