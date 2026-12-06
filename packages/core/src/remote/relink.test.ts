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
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@opencursor/host", () => ({ window: { showOpenDialog: async () => undefined, showInputBox: async () => undefined, showWarningMessage: async () => undefined }, Uri: { file: (p: string) => ({ fsPath: p }) }, workspace: {} }));

import { SshError } from "./types";
import { buildTerminalSpawn } from "./terminal";
import { formatHostHomeRef, formatRemoteRef, remoteDisplay } from "./ref";
import { hostsReply } from "./settingsMessages";
import { makeRig, type Rig } from "./testSupport/helpers";

vi.setConfig({ testTimeout: 60_000 });
let rig: Rig | undefined;
afterEach(async () => { await rig?.cleanup(); rig = undefined; });

describe("Locate host (re-link an unknown host id)", () => {
	it("serves an unknown host id with another host, keeps the ref, persists, and never hijacks a live host", async () => {
		rig = await makeRig();
		const rt = rig.rt;
		const ref = formatRemoteRef("saved:gone-1111", "/srv/app");
		expect(rt.targetFor("saved:gone-1111")).toBeUndefined();
		expect(() => rt.relink("saved:gone-1111", "cfg:nonexistent")).toThrow(SshError);
		expect(() => rt.relink("cfg:fakehost", "cfg:fakehost")).toThrow(/different host/);
		expect(() => rt.relink("cfg:fakehost", "saved:x")).toThrow(/still exists/); // live host ids can never be re-pointed
		expect(() => rt.relink("bad id", "cfg:fakehost")).toThrow(/Invalid/);

		rt.relink("saved:gone-1111", "cfg:fakehost");
		expect(rt.targetFor("saved:gone-1111")).toMatchObject({ id: "cfg:fakehost", alias: "fakehost" });
		expect(rt.relinks()).toEqual({ "saved:gone-1111": "cfg:fakehost" });
		expect(remoteDisplay(ref, rt.labelSnapshot())).toBe("fakehost:/srv/app");
		expect((await hostsReply(rt) as { relinks?: Record<string, string> }).relinks).toEqual({ "saved:gone-1111": "cfg:fakehost" });

		// scope + command go to the new host while the ref (and so the sessions' store key) stays the same
		expect((await rt.connect("saved:gone-1111")).status).toBe("connected");
		const scope = rt.scopeFor("saved:gone-1111", "/");
		expect((await scope.exec.run("echo via-relink")).stdout.toString()).toContain("via-relink");

		// survives a restart: it is stored in the data dir only
		expect(JSON.parse(fs.readFileSync(path.join(rt.sshDir, "relink.json"), "utf8")).links).toEqual({ "saved:gone-1111": "cfg:fakehost" });
	});

	it("a re-linked id shares the target host's single connection and status, and unlink forgets it", async () => {
		rig = await makeRig();
		const rt = rig.rt;
		rt.relink("saved:gone-2222", "cfg:fakehost");
		const direct = rt.connection("cfg:fakehost");
		expect(rt.connection("saved:gone-2222")).toBe(direct);
		const seen: string[] = [];
		rt.on("status", (id: string) => seen.push(id));
		expect((await rt.connect("saved:gone-2222")).status).toBe("connected");
		expect(seen).toEqual(expect.arrayContaining(["cfg:fakehost", "saved:gone-2222"]));
		const st = rt.statuses();
		expect(st["saved:gone-2222"]?.status).toBe("connected");
		expect(st["cfg:fakehost"]?.status).toBe("connected");
		await rt.disconnect("saved:gone-2222");
		expect(rt.statuses()["cfg:fakehost"]?.status).toBe("disconnected");

		expect(rt.danglingRelinks()).toEqual([]);
		rt.unlink("saved:gone-2222");
		expect(rt.relinks()).toEqual({});
		expect(rt.targetFor("saved:gone-2222")).toBeUndefined();
		expect(() => rt.connection("saved:gone-2222")).toThrow(/Unknown SSH host/);
		rt.unlink("saved:gone-2222"); // idempotent
	});

	it("sees external edits to the link file, and reports links whose target vanished", async () => {
		rig = await makeRig();
		const rt = rig.rt;
		const file = path.join(rt.sshDir, "relink.json");
		rt.relink("saved:gone-3333", "cfg:fakehost");
		rt.relinks(); rt.relinks(); rt.labelSnapshot(); // served from the mtime-keyed cache
		fs.writeFileSync(file, JSON.stringify({ version: 1, links: { "saved:gone-3333": "saved:deleted-host" } }));
		expect(rt.relinks()).toEqual({ "saved:gone-3333": "saved:deleted-host" });
		expect(rt.danglingRelinks()).toEqual(["saved:gone-3333"]);
		expect(rt.targetFor("saved:gone-3333")).toBeUndefined();
	});

	it("ignores corrupt relink data", async () => {
		rig = await makeRig();
		fs.writeFileSync(path.join(rig.rt.sshDir, "relink.json"), "{not json");
		expect(rig.rt.relinks()).toEqual({});
		fs.writeFileSync(path.join(rig.rt.sshDir, "relink.json"), JSON.stringify({ links: { "evil": "cfg:fakehost", "saved:a": 5 } }));
		expect(rig.rt.relinks()).toEqual({});
	});
});

describe("Host terminal (no folder)", () => {
	it("builds an ssh -tt spawn that starts in $HOME and needs no folder", async () => {
		rig = await makeRig();
		const spawn = await buildTerminalSpawn(rig.rt, { hostId: "cfg:fakehost" });
		expect(spawn.id).toBe("ssh:cfg:fakehost");
		expect(spawn.label).toBe("fakehost");
		expect(spawn.args).toContain("-tt");
		expect(spawn.args.at(-3)).toBe("--");
		expect(spawn.args.at(-2)).toBe("fakehost");
		const command = spawn.args.at(-1)!;
		expect(command).toContain("cd 2>/dev/null");
		expect(command).not.toContain("cd --");
		// a folder terminal still cd's into the folder
		const folder = await buildTerminalSpawn(rig.rt, formatRemoteRef("cfg:fakehost", "/srv/my app"));
		expect(folder.args.at(-1)).toContain("cd --");
		await expect(buildTerminalSpawn(rig.rt, { hostId: "cfg:nope" })).rejects.toThrow(/Unknown SSH host/);
	});
});

describe("Host with no folder (ssh://host/~)", () => {
	it("opens its terminal in $HOME and resolves the root to the remembered home directory", async () => {
		rig = await makeRig();
		const ref = formatHostHomeRef("cfg:fakehost");
		const spawn = await buildTerminalSpawn(rig.rt, ref);
		expect(spawn.args.at(-1)).toContain("cd 2>/dev/null");
		expect(spawn.args.at(-1)).not.toContain("cd --");
		// Nothing known yet: stays "/~" (fails closed, never "/"). After a connection reported its home, that home is used - and survives a new runtime.
		expect(rig.rt.resolveRoot("cfg:fakehost", "/~")).toBe("/~");
		const early = rig.rt.scopeForRef(ref)!;
		expect(early.root).toBe("/~");
		expect(rig.rt.resolveRoot("cfg:fakehost", "/srv/app")).toBe("/srv/app");
		(rig.rt as unknown as { rememberHome(id: string, home: string): void }).rememberHome("cfg:fakehost", "/home/me");
		expect(rig.rt.resolveRoot("cfg:fakehost", "/~")).toBe("/home/me");
		expect(rig.rt.scopeForRef(ref)?.root).toBe("/home/me");
		expect(early.root).toBe("/home/me");
		// the remembered home is persisted in homes.json and a new runtime reads it
		expect((rig.rt as unknown as { readHomes(): Record<string, string> }).readHomes()["cfg:fakehost"]).toBe("/home/me");
		expect(rig.rt.scopeForRef(formatRemoteRef("cfg:fakehost", "/srv/app"))?.root).toBe("/srv/app");
	});
});
