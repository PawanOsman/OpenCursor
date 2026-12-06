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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RemoteFs } from "./fs";
import { LocalExec, posix, tmpDir } from "./testSupport/helpers";

vi.setConfig({ testTimeout: 90_000 });
let root: string;
let r: string; // posix path of the "remote" root
const rfs = new RemoteFs(new LocalExec());

beforeAll(() => {
	root = tmpDir("oc-fs-");
	r = posix(root);
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe("RemoteFs over a POSIX shell", () => {
	it("stat/lstat classify files, directories and symlinks", async () => {
		fs.writeFileSync(path.join(root, "a.txt"), "hello");
		fs.mkdirSync(path.join(root, "d"));
		const f = await rfs.stat(`${r}/a.txt`);
		expect(f.isFile()).toBe(true);
		expect(f.size).toBe(5);
		expect(f.mtimeMs).toBeGreaterThan(1_000_000_000_000);
		expect((await rfs.stat(`${r}/d`)).isDirectory()).toBe(true);
		await expect(rfs.stat(`${r}/nope`)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("reads text, binary and ranges byte-exactly", async () => {
		const bin = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0, 65]);
		fs.writeFileSync(path.join(root, "bin"), bin);
		expect(Buffer.compare(await rfs.readFile(`${r}/bin`) as Buffer, bin)).toBe(0);
		expect(await rfs.readFile(`${r}/a.txt`, "utf8")).toBe("hello");
		expect((await rfs.readRange(`${r}/a.txt`, 1, 3)).toString()).toBe("ell");
		await expect(rfs.readFile(`${r}/d`)).rejects.toMatchObject({ code: "EISDIR" });
	});

	it("handles spaces, quotes, unicode and newlines in names", async () => {
		const names = ["with space.txt", "it's.txt", "ünï-日本.txt", "dq\".txt", "$(touch pwned).txt", "-dash.txt"];
		for (const n of names) await rfs.writeFile(`${r}/${n}`, `content of ${n}`);
		const listed = (await rfs.readdir(r)) as string[];
		for (const n of names) expect(listed).toContain(n);
		for (const n of names) expect(await rfs.readFile(`${r}/${n}`, "utf8")).toBe(`content of ${n}`);
		expect(fs.existsSync(path.join(root, "pwned"))).toBe(false);
	});

	it("readdir with file types, hidden files and symlinks", async () => {
		const dir = path.join(root, "types");
		fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
		fs.writeFileSync(path.join(dir, "f"), "x");
		fs.writeFileSync(path.join(dir, ".hidden"), "x");
		try { fs.symlinkSync(path.join(dir, "f"), path.join(dir, "link")); } catch { /* symlinks need privileges on Windows */ }
		const entries = (await rfs.readdir(`${r}/types`, { withFileTypes: true })) as { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
		const by = Object.fromEntries(entries.map((e) => [e.name, e]));
		expect(by.sub.isDirectory()).toBe(true);
		expect(by.f.isFile()).toBe(true);
		expect(by[".hidden"].isFile()).toBe(true);
		if (by.link) expect(by.link.isSymbolicLink()).toBe(true);
		await expect(rfs.readdir(`${r}/missing`)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(rfs.readdir(`${r}/a.txt`)).rejects.toMatchObject({ code: "ENOTDIR" });
	});

	it("writeFile is atomic, leaves no temp files and preserves the mode of an existing file", async () => {
		const p = `${r}/mode.sh`;
		await rfs.writeFile(p, "one");
		await rfs.chmod(p, 0o750);
		await rfs.writeFile(p, "two");
		expect(await rfs.readFile(p, "utf8")).toBe("two");
		expect(((await rfs.stat(p)).mode & 0o777).toString(8)).toBe(process.platform === "win32" ? ((await rfs.stat(p)).mode & 0o777).toString(8) : "750");
		expect(fs.readdirSync(root).filter((n) => n.includes("oc-tmp"))).toEqual([]);
		await rfs.writeFile(`${r}/explicit`, new Uint8Array([1, 2, 3]), { mode: 0o600 });
		expect(Buffer.compare(fs.readFileSync(path.join(root, "explicit")), Buffer.from([1, 2, 3]))).toBe(0);
	});

	it("mkdir -p, rename, rm and the errno mapping", async () => {
		await rfs.mkdir(`${r}/x/y/z`, { recursive: true });
		await expect(rfs.mkdir(`${r}/x`)).rejects.toMatchObject({ code: "EEXIST" });
		await rfs.writeFile(`${r}/x/y/z/f`, "1");
		await rfs.rename(`${r}/x/y/z/f`, `${r}/x/g`);
		expect(fs.existsSync(path.join(root, "x", "g"))).toBe(true);
		await expect(rfs.rm(`${r}/x`)).rejects.toBeTruthy();
		await rfs.rm(`${r}/x`, { recursive: true, force: true });
		expect(fs.existsSync(path.join(root, "x"))).toBe(false);
		await rfs.rm(`${r}/never`, { force: true });
		await expect(rfs.unlink(`${r}/never`)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("realpath and access", async () => {
		expect(await rfs.realpath(`${r}/d/../a.txt`)).toMatch(/a\.txt$/);
		await expect(rfs.realpath(`${r}/ghost`)).rejects.toMatchObject({ code: "ENOENT" });
		await rfs.access(`${r}/a.txt`);
		await expect(rfs.access(`${r}/ghost`)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("streams ranges", async () => {
		fs.writeFileSync(path.join(root, "stream.txt"), "0123456789");
		let text = "";
		for await (const chunk of rfs.createReadStream(`${r}/stream.txt`, { start: 2, end: 5, encoding: "utf8" })) text += chunk;
		expect(text).toBe("2345");
	});
});

describe("RemoteFs review fixes", () => {
	it("readRange and ranged streams fail for a missing file or a directory instead of returning empty", async () => {
		await expect(rfs.readRange(`${r}/missing-file`, 0, 10)).rejects.toMatchObject({ code: "ENOENT" });
		fs.mkdirSync(path.join(root, "adir"), { recursive: true });
		await expect(rfs.readRange(`${r}/adir`, 0, 10)).rejects.toMatchObject({ code: "EISDIR" });
		const stream = rfs.createReadStream(`${r}/missing-file`, { start: 0, end: 9 });
		await expect(new Promise((resolve, reject) => { stream.on("error", reject); stream.on("end", resolve); stream.resume(); })).rejects.toMatchObject({ code: "ENOENT" });
	});
	it.skipIf(process.platform === "win32")("readRange reports an unreadable file as permission denied", async () => {
		const f = path.join(root, "secret.txt");
		fs.writeFileSync(f, "x");
		fs.chmodSync(f, 0o000);
		try {
			if (process.getuid?.() === 0) return;
			await expect(rfs.readRange(`${r}/secret.txt`, 0, 10)).rejects.toMatchObject({ code: "EACCES" });
		} finally { fs.chmodSync(f, 0o644); }
	});
	it("writeFile writes through a symlink and leaves no temp files behind", async () => {
		const target = path.join(root, "real-target.txt");
		fs.writeFileSync(target, "old");
		let linked = true;
		try { fs.symlinkSync(target, path.join(root, "link-to-target.txt")); } catch { linked = false; }
		if (linked) {
			await rfs.writeFile(`${r}/link-to-target.txt`, "new");
			expect(fs.lstatSync(path.join(root, "link-to-target.txt")).isSymbolicLink()).toBe(true);
			expect(fs.readFileSync(target, "utf8")).toBe("new");
		}
		await rfs.writeFile(`${r}/fresh.txt`, "fresh");
		expect(fs.readFileSync(path.join(root, "fresh.txt"), "utf8")).toBe("fresh");
		expect(fs.readdirSync(root).filter((n) => n.includes("oc-tmp"))).toEqual([]);
	});
});
