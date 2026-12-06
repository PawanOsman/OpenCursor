/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { Server, utils, type Connection } from "ssh2";
import { findBash, bashArgs } from "./helpers";

/**
 * Throwaway REAL ssh protocol server (ssh2) for tests, 127.0.0.1 on a random port. Used with the real `ssh` binary:
 * public-key / password / keyboard-interactive auth, host-key trust, exec and shell channels. Keys are generated per
 * instance and never touch ~/.ssh.
 */
export interface FakeSshdOptions {
	user?: string;
	password?: string;
	/** OpenSSH public keys (one line) accepted for publickey auth. */
	authorizedKeys?: string[];
	/** Host private key (OpenSSH format). Default: freshly generated. */
	hostKey?: string;
	/** Auth methods offered. Default: publickey (+ password when a password is set). */
	methods?: ("publickey" | "password" | "keyboard-interactive")[];
	/** cwd of every exec/shell (a "remote root"). */
	cwd: string;
}

export interface FakeSshd {
	port: number;
	host: string;
	hostPublicKey: string;
	/** `SHA256:...` fingerprint of the host key, as ssh prints it. */
	hostFingerprint: string;
	connections: number;
	authAttempts: { method: string; user: string; ok: boolean }[];
	execs: string[];
	/** Drop every live client connection (simulated network failure). */
	dropAll(): void;
	close(): Promise<void>;
}

export function genKeyPair(passphrase?: string): { private: string; public: string } {
	// ssh2's ed25519 generator strips every leading zero byte of the encoded public key, so about 1 key in 256
	// (public key starting with 0x00) comes out one byte short and ssh2 itself rejects it as "Malformed OpenSSH private key".
	// Keep generating until the key round-trips through the parser.
	for (let attempt = 0; ; attempt++) {
		const k = utils.generateKeyPairSync("ed25519", passphrase ? { passphrase, cipher: "aes256-ctr", rounds: 16 } as never : undefined);
		if (!(utils.parseKey(k.private, passphrase) instanceof Error) || attempt >= 50) return { private: k.private, public: k.public };
	}
}

/** Write a private key where ssh accepts it (0600; on Windows the temp dir ACL is user-only). */
export function writeKey(dir: string, name: string, key: string): string {
	const file = path.join(dir, name);
	fs.writeFileSync(file, key.endsWith("\n") ? key : key + "\n", { mode: 0o600 });
	if (process.platform === "win32") {
		// OpenSSH on Windows rejects keys readable by anyone but the owner; temp dirs inherit extra ACEs.
		// Grant first, then drop inheritance, so a failed grant never leaves the key unreadable. Use the user's SID (domain-name independent).
		const sid = spawnSync("whoami", ["/user", "/fo", "csv", "/nh"], { windowsHide: true, encoding: "utf8" }).stdout?.match(/"(S-1-[\d-]+)"/)?.[1];
		const me = sid ? `*${sid}` : process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : String(process.env.USERNAME);
		const grant = spawnSync("icacls", [file, "/grant:r", `${me}:(R)`], { windowsHide: true, encoding: "utf8" });
		const strip = grant.status === 0 ? spawnSync("icacls", [file, "/inheritance:r"], { windowsHide: true, encoding: "utf8" }) : grant;
		if (strip.status !== 0) throw new Error(`could not restrict key permissions: ${strip.stdout || strip.stderr}`);
	}
	return file;
}

/** Undo writeKey's Windows ACL so the key can be deleted. With read-only rights and no inheritance, removing it needs
 *  delete-child on the parent folder, which a temp dir outside the user profile (a CI work drive) does not grant. */
export function releaseKey(file: string): void {
	if (process.platform === "win32" && fs.existsSync(file)) spawnSync("icacls", [file, "/reset"], { windowsHide: true, encoding: "utf8" });
}

function safeEq(a: string, b: string): boolean {
	const x = Buffer.from(a), y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

export async function startFakeSshd(o: FakeSshdOptions): Promise<FakeSshd> {
	const hostPair = o.hostKey ? undefined : genKeyPair();
	const hostKey = o.hostKey ?? hostPair!.private;
	const parsedHost = utils.parseKey(hostKey);
	if (parsedHost instanceof Error) throw parsedHost;
	const hostPub = parsedHost.getPublicSSH();
	const user = o.user ?? "tester";
	const allowed = (o.authorizedKeys ?? []).map((k) => utils.parseKey(k)).filter((k): k is Exclude<typeof k, Error> => !(k instanceof Error)).flatMap((k) => (Array.isArray(k) ? k : [k]));
	const methods = o.methods ?? (o.password !== undefined ? ["publickey", "password"] : ["publickey"]);
	const methodList = methods as unknown as import("ssh2").AuthenticationType[];
	const clients = new Set<Connection>();
	const api: FakeSshd = {
		port: 0, host: "127.0.0.1",
		hostPublicKey: `${parsedHost.type} ${hostPub.toString("base64")}`,
		hostFingerprint: "SHA256:" + createHash("sha256").update(hostPub).digest("base64").replace(/=+$/, ""),
		connections: 0, authAttempts: [], execs: [],
		dropAll() { for (const c of clients) c.end(); for (const c of clients) (c as unknown as { _sock?: { destroy(): void } })._sock?.destroy(); },
		async close() { api.dropAll(); await new Promise<void>((r) => server.close(() => r())); },
	};

	const server = new Server({ hostKeys: [hostKey] }, (client) => {
		clients.add(client);
		api.connections++;
		client.on("close", () => clients.delete(client));
		client.on("error", () => {});
		client.on("authentication", (ctx) => {
			const record = (ok: boolean) => api.authAttempts.push({ method: ctx.method, user: ctx.username, ok });
			if (ctx.username !== user) { record(false); return ctx.reject(methodList); }
			if (ctx.method === "publickey" && methods.includes("publickey")) {
				const match = allowed.find((k) => k.type === ctx.key.algo && safeEq(k.getPublicSSH().toString("base64"), ctx.key.data.toString("base64")));
				if (!match) { record(false); return ctx.reject(methodList); }
				if (!ctx.signature) { return ctx.accept(); } // key probe
				const ok = match.verify(ctx.blob!, ctx.signature, (ctx as { hashAlgo?: string }).hashAlgo) === true;
				record(ok);
				return ok ? ctx.accept() : ctx.reject(methodList);
			}
			if (ctx.method === "password" && methods.includes("password") && o.password !== undefined) {
				const ok = safeEq(ctx.password, o.password);
				record(ok);
				return ok ? ctx.accept() : ctx.reject(methodList);
			}
			if (ctx.method === "keyboard-interactive" && methods.includes("keyboard-interactive") && o.password !== undefined) {
				return ctx.prompt([{ prompt: "Password: ", echo: false }], (answers: string[]) => {
					const ok = answers.length === 1 && safeEq(answers[0], o.password!);
					record(ok);
					ok ? ctx.accept() : ctx.reject(methodList);
				});
			}
			record(false);
			ctx.reject(methodList);
		});
		client.on("ready", () => {
			client.on("session", (accept) => {
				const session = accept();
				session.on("pty", (acc) => acc && acc());
				session.on("env", (acc) => acc && acc());
				session.on("window-change", (acc) => acc && acc());
				const run = (stream: import("ssh2").ServerChannel, args: string[]) => {
					const child = spawn(findBash(), args, { cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
					stream.pipe(child.stdin);
					child.stdout.pipe(stream, { end: false });
					child.stderr.pipe(stream.stderr, { end: false });
					child.on("close", (code) => { stream.exit(code ?? 1); stream.end(); });
					stream.on("close", () => { try { child.kill(); } catch { /* gone */ } });
					stream.stdin?.on?.("error", () => {});
				};
				session.on("exec", (acc, _rej, info) => {
					api.execs.push(info.command);
					const stream = acc();
					// bash on Windows mangles quotes on its command line: hand the command over as a script file.
					const b = bashArgs(info.command);
					stream.on("close", b.cleanup);
					run(stream, b.args);
				});
				session.on("shell", (acc) => {
					const stream = acc();
					run(stream, ["--noprofile", "--norc", "-i"]);
				});
			});
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	api.port = (server.address() as import("node:net").AddressInfo).port;
	return api;
}
