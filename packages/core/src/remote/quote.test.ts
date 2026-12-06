/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { shq, viaSh } from "./quote";
import { bashArgs, findBash } from "./testSupport/helpers";

function runSh(script: string): string {
	const b = bashArgs(script);
	try { return spawnSync(findBash(), b.args, { encoding: "utf8" }).stdout; } finally { b.cleanup(); }
}

describe("shq", () => {
	const nasty = ["plain", "with space", "it's", "a'b'c", "$(echo pwned)", "`id`", "; rm -rf /", "-leading", "new\nline", "tab\tchar", "ünï 日本", "\"dq\"", "back\\slash", "a&b|c>d", "*glob?[x]"];
	it("round-trips through a real sh", () => {
		for (const s of nasty) expect(runSh(`printf %s ${shq(s)}`)).toBe(s);
	});
	it("round-trips through the sh -c wrapper used for every remote command", () => {
		for (const s of nasty) expect(runSh(viaSh(`printf %s ${shq(s)}`))).toBe(s);
	});
	it("round-trips random strings", () => {
		const alphabet = "abc'\"\\$`;&|<>*? \n\t-é";
		let seed = 7;
		const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		for (let i = 0; i < 40; i++) {
			let s = "";
			for (let n = Math.floor(rnd() * 12) + 1; n > 0; n--) s += alphabet[Math.floor(rnd() * alphabet.length)];
			expect(runSh(`printf %s ${shq(s)}`)).toBe(s);
		}
	});
	it("rejects NUL", () => { expect(() => shq("a\0b")).toThrow(); });
});
