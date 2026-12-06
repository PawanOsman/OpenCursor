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
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatRemoteRef } from "@opencursor/core/remote/ref";
import { buildTerminalSpawn } from "@opencursor/core/remote/terminal";
import { makeRig, posix, findBash, type Rig } from "@opencursor/core/remote/testSupport/helpers";
import { cancelRemoteSearches, confineRemote, findRemote, listRemote, readRemote, statRemote } from "./remoteFsApi";
import { toDesktopError } from "./errors";
import { remoteReadUntracked } from "./remoteGit";
import { gitDiff, gitLog, gitStatus } from "../gitApi";
import { assertKnownRemoteRef } from "./remoteRoots";
import { SshError } from "@opencursor/core/remote/types";

let rig: Rig;
let ref: string;
let root: string;

beforeAll(async () => {
	rig = await makeRig();
	root = posix(rig.remoteRoot);
	ref = formatRemoteRef("cfg:fakehost", root);
	await rig.rt.connect("cfg:fakehost");
	const r = rig.remoteRoot;
	fs.mkdirSync(path.join(r, "src", "deep"), { recursive: true });
	fs.writeFileSync(path.join(r, "src", "app.ts"), "export const answer = 42;\n// needle here\n");
	fs.writeFileSync(path.join(r, "src", "deep", "x.txt"), "hello needle\nsecond line\n");
	fs.writeFileSync(path.join(r, "README.md"), "# readme\n");
	fs.writeFileSync(path.join(r, "bin.dat"), Buffer.from([1, 2, 0, 3, 4]));
	fs.writeFileSync(path.join(r, "pixel.png"), Buffer.from("89504e470d0a1a0a", "hex"));
	fs.mkdirSync(path.join(r, "node_modules", "m"), { recursive: true });
	fs.writeFileSync(path.join(r, "node_modules", "m", "i.js"), "needle");
	fs.writeFileSync(path.join(r, "big.txt"), "x".repeat(300 * 1024));
}, 60_000);
afterAll(async () => { await rig.cleanup(); });

describe("remote fs for the Files pane", () => {
	it("lists folders first with sizes and keeps the ref as root", async () => {
		const list = await listRemote(ref, "");
		expect(list.root).toBe(ref);
		const names = list.entries.map(e => e.name);
		expect(names.slice(0, 2)).toEqual(["node_modules", "src"]);
		expect(list.entries.find(e => e.name === "README.md")).toMatchObject({ dir: false, size: 9 });
		const sub = await listRemote(ref, "src");
		expect(sub.path).toBe("src");
		expect(sub.entries.map(e => e.path)).toEqual(["src/deep", "src/app.ts"]);
	});

	it("flags symlinks that point outside the folder", async () => {
		try { fs.symlinkSync(path.join(rig.dir, "state"), path.join(rig.remoteRoot, "escape")); } catch { return; /* symlinks need privileges on Windows */ }
		const entry = (await listRemote(ref, "")).entries.find(e => e.name === "escape");
		expect(entry).toMatchObject({ link: true, outside: true });
	});

	it("reads an untracked file inside the folder but never one a symlink leads out to", async () => {
		expect(await remoteReadUntracked(ref, "src/app.ts", 1000)).toMatchObject({ binary: false, text: expect.stringContaining("answer") });
		const secret = path.join(rig.dir, "outside-secret.txt");
		fs.writeFileSync(secret, "top secret");
		try { fs.symlinkSync(secret, path.join(rig.remoteRoot, "leak.txt")); } catch { return; /* symlinks need privileges on Windows */ }
		expect(await remoteReadUntracked(ref, "leak.txt", 1000)).toBeUndefined();
	});

	it("reads text, binary, image and truncated files", async () => {
		expect(await readRemote(ref, "src/app.ts")).toMatchObject({ binary: false, text: "export const answer = 42;\n// needle here\n", truncated: false });
		expect(await readRemote(ref, "bin.dat")).toMatchObject({ binary: true, text: "" });
		const png = await readRemote(ref, "pixel.png");
		expect(png.preview?.mime).toBe("image/png");
		expect(png.preview?.dataUrl).toMatch(/^data:image\/png;base64,/);
		const big = await readRemote(ref, "big.txt");
		expect(big.truncated).toBe(true);
		expect(big.size).toBe(300 * 1024);
		await expect(readRemote(ref, "src")).rejects.toThrow(/NOT_A_FILE/);
		await expect(readRemote(ref, "missing.txt")).rejects.toThrow(/UNREADABLE|NOT_FOUND/);
	});

	it("stats and confines paths", async () => {
		expect(await statRemote(ref, "src")).toMatchObject({ dir: true });
		expect(() => confineRemote("/srv/app", "../etc")).toThrow(/BAD_PATH/);
		expect(() => confineRemote("/srv/app", "a/../../b")).toThrow(/BAD_PATH/);
		expect(confineRemote("/srv/app", "a//./b/..\\c")).toEqual({ abs: "/srv/app/a/c", rel: "a/c" });
		expect(confineRemote("/", "x").abs).toBe("/x");
	});

	it("finds names and content, skipping node_modules", async () => {
		const names = await findRemote(ref, "app", false, "t1");
		expect(names.results.map(r => r.path)).toContain("src/app.ts");
		const content = await findRemote(ref, "needle", true, "t2");
		const files = content.results.map(r => r.path).sort();
		expect(files).toEqual(["src/app.ts", "src/deep/x.txt"]);
		expect(content.results.find(r => r.path === "src/deep/x.txt")).toMatchObject({ line: 1, text: "hello needle" });
	});

	it("a newer search with the same scope cancels the older one", async () => {
		const first = findRemote(ref, "needle", true, "same");
		const second = findRemote(ref, "needle", true, "same");
		expect((await first).results).toEqual([]);
		expect((await second).results.length).toBeGreaterThan(0);
		cancelRemoteSearches();
	});
});

describe("errors and refs", () => {
	it("maps ssh and errno failures to desktop error codes", () => {
		expect(toDesktopError(new SshError({ kind: "auth", message: "Authentication failed." })).message).toMatch(/^\[SSH_AUTH\]/);
		expect(toDesktopError(new SshError({ kind: "refused", message: "refused" })).message).toMatch(/^\[SSH_UNREACHABLE\]/);
		expect(toDesktopError(new SshError({ kind: "hostkey-changed", message: "changed" })).message).toMatch(/^\[SSH_HOSTKEY\]/);
		expect(toDesktopError(new SshError({ kind: "timeout", message: "t" })).message).toMatch(/^\[SSH_TIMEOUT\]/);
		expect(toDesktopError(Object.assign(new Error("x"), { code: "ENOENT" })).message).toMatch(/^\[NOT_FOUND\]/);
		expect(toDesktopError(new Error("[BAD_PATH] already coded")).message).toBe("[BAD_PATH] already coded");
	});

	it("only accepts refs of configured hosts", () => {
		expect(assertKnownRemoteRef(ref)).toBe(ref);
		expect(() => assertKnownRemoteRef(formatRemoteRef("saved:ghost", "/x"))).toThrow(/NOT_FOUND/);
		expect(() => assertKnownRemoteRef("C:\\folder")).toThrow(/BAD_ROOT/);
	});
});

describe("remote git for the Changes pane", () => {
	const hasGit = (() => { try { execFileSync(findBash(), ["-c", "git --version"], { stdio: "ignore" }); return true; } catch { return false; } })();
	it.skipIf(!hasGit)("reports status, diff and log from a repository on the host", async () => {
		const repo = path.join(rig.remoteRoot, "repo");
		fs.mkdirSync(repo);
		const sh = (cmd: string) => execFileSync(findBash(), ["-c", cmd], { cwd: repo, stdio: "pipe" });
		sh("git init -q . && git config user.email a@b.c && git config user.name tester && echo one > a.txt && git add . && git commit -qm first");
		fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
		fs.writeFileSync(path.join(repo, "new.txt"), "brand new\n");
		const repoRef = formatRemoteRef("cfg:fakehost", `${root}/repo`);
		const status = await gitStatus(repoRef);
		expect(status.repo).toBe(true);
		expect(status.files.map(f => `${f.status}:${f.path}`).sort()).toEqual(["modified:a.txt", "untracked:new.txt"]);
		expect(status.files.find(f => f.path === "a.txt")).toMatchObject({ added: 1, removed: 0 });
		expect(status.files.find(f => f.path === "new.txt")).toMatchObject({ added: 1 });
		const diff = await gitDiff(repoRef, "");
		expect(diff.diff).toContain("+two");
		expect(diff.diff).toContain("new file mode");
		const log = await gitLog(repoRef, 5);
		expect(log.commits[0]).toMatchObject({ subject: "first" });
		const notRepo = await gitStatus(ref);
		expect(notRepo.repo).toBe(false);
	}, 60_000);
});

describe("remote terminal", () => {
	it("builds an ssh -tt spawn into the remote folder with the user's config honoured", async () => {
		const spec = await buildTerminalSpawn(rig.rt, ref);
		expect(spec.id).toBe("ssh:cfg:fakehost");
		expect(spec.label).toBe("fakehost");
		expect(spec.args).toContain("-tt");
		expect(spec.args).toContain("--");
		expect(spec.args[spec.args.indexOf("--") + 1]).toBe("fakehost");
		const cmd = spec.args[spec.args.length - 1];
		expect(cmd.startsWith("sh -c ")).toBe(true);
		expect(cmd).toContain(root);
		expect(cmd).toContain("cd --");
		expect(cmd).toContain("exec");
		expect(spec.args.join(" ")).not.toContain("BatchMode");
		expect(spec.args.join(" ")).not.toMatch(/ControlMaster/);
	});
	it("rejects unknown hosts and non-refs", async () => {
		await expect(buildTerminalSpawn(rig.rt, formatRemoteRef("saved:nobody", "/x"))).rejects.toThrow(/Unknown SSH host/);
		await expect(buildTerminalSpawn(rig.rt, "/local/path")).rejects.toThrow();
	});
});
