/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { formatHostHomeRef, formatRemoteRef, isHostHomeRef, isRemoteRef, normalizePosix, parseRemoteRef, remoteBasename, remoteDisplay } from "./ref";
import { folderKey } from "../stores/folderBackend";

describe("remote ref", () => {
	it("round-trips odd characters and unicode", () => {
		for (const p of ["/home/u/proj", "/srv/with space/ünï/日本", "/a/b%c/d#e?f", "/", "/x/'quoted'/\"dq\""]) {
			const ref = formatRemoteRef("saved:1234-abcd", p);
			expect(isRemoteRef(ref)).toBe(true);
			expect(parseRemoteRef(ref)).toEqual({ hostId: "saved:1234-abcd", path: p });
		}
	});
	it("encodes the host id and normalises .. and trailing slashes", () => {
		const ref = formatRemoteRef("cfg:my host", "/a/b/../c/");
		expect(ref).toBe("ssh://cfg%3Amy%20host/a/c");
		expect(parseRemoteRef("ssh://cfg%3Ax/a/./b//c/..")).toEqual({ hostId: "cfg:x", path: "/a/b" });
		expect(normalizePosix("/../..")).toBe("/");
	});
	it("rejects non-remote and malformed values", () => {
		for (const bad of ["C:\\a", "/home/x", "ssh://", "ssh:///a", "ssh://h", "ssh://h%00x/a", 5, undefined, null]) expect(isRemoteRef(bad as never)).toBe(false);
		expect(() => formatRemoteRef("h", "relative")).toThrow();
	});
	it("shows user@host:/path and handles unknown hosts", () => {
		const ref = formatRemoteRef("saved:1", "/srv/app");
		expect(remoteDisplay(ref, [{ id: "saved:1", alias: "prod", user: "deploy" }])).toBe("deploy@prod:/srv/app");
		expect(remoteDisplay(ref, [])).toBe("Unknown host:/srv/app");
		expect(remoteBasename(ref)).toBe("app");
	});
	it("gives refs their own stable folder key without disturbing local keys", () => {
		const a = formatRemoteRef("saved:1", "/srv/app");
		expect(folderKey(a)).toBe(folderKey(a));
		expect(folderKey(a)).not.toBe(folderKey(formatRemoteRef("saved:2", "/srv/app")));
		expect(folderKey(a)).not.toBe(folderKey(undefined));
	});
	it("has a ref for a host with no folder chosen", () => {
		const ref = formatHostHomeRef("cfg:my host");
		expect(isRemoteRef(ref)).toBe(true);
		expect(isHostHomeRef(ref)).toBe(true);
		expect(parseRemoteRef(ref)).toEqual({ hostId: "cfg:my host", path: "/~" });
		expect(isHostHomeRef(formatRemoteRef("cfg:my host", "/srv/app"))).toBe(false);
		expect(isHostHomeRef("/home/x")).toBe(false);
		expect(remoteBasename(ref)).toBe("~");
		expect(remoteDisplay(ref, [{ id: "cfg:my host", alias: "box" }])).toBe("box:~");
		expect(folderKey(ref)).not.toBe(folderKey(formatRemoteRef("cfg:my host", "/")));
	});
});
