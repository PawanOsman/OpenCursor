/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { frameUrlMatchesFile } from "./senderCheck";

// A real file so the real-path resolution (8.3 / symlink expansion) has something to resolve.
const file = path.join(__dirname, "senderCheck.ts");
const url = pathToFileURL(file).href;

describe("frameUrlMatchesFile", () => {
	it("matches the exact file URL we loaded", () => {
		expect(frameUrlMatchesFile(url, file)).toBe(true);
	});
	it("ignores a #route or ?query the single-page app appends after navigation", () => {
		expect(frameUrlMatchesFile(url + "#/settings", file)).toBe(true);
		expect(frameUrlMatchesFile(url + "?v=2", file)).toBe(true);
	});
	it("tolerates extra percent-encoding of the same path", () => {
		expect(frameUrlMatchesFile(url.replace(/\./g, "%2E"), file)).toBe(true);
	});
	it("tolerates drive-letter casing on Windows", () => {
		if (process.platform !== "win32") return;
		const flipped = url.replace(/^file:\/\/\/([a-zA-Z]):/, (_m, drive: string) => `file:///${drive.toLowerCase()}:`);
		expect(frameUrlMatchesFile(flipped, file)).toBe(true);
	});
	it("matches a page inside app.asar, whose interior cannot be real-path'd (portable/USB)", () => {
		// __dirname exists; the app.asar/dist tail does not resolve on the native FS, exercising the
		// walk-up that real-paths the existing prefix and keeps the asar-internal remainder.
		const asarFile = path.join(__dirname, "app.asar", "dist", "index.html");
		const asarUrl = pathToFileURL(asarFile).href;
		expect(frameUrlMatchesFile(asarUrl, asarFile)).toBe(true);
		expect(frameUrlMatchesFile(asarUrl + "#/route", asarFile)).toBe(true);
		expect(frameUrlMatchesFile(pathToFileURL(path.join(__dirname, "app.asar", "dist", "other.html")).href, asarFile)).toBe(false);
	});
	it("rejects a different local file", () => {
		expect(frameUrlMatchesFile(pathToFileURL(path.join(__dirname, "main.ts")).href, file)).toBe(false);
	});
	it("rejects non-file, empty or missing senders", () => {
		expect(frameUrlMatchesFile("http://evil.test/index.html", file)).toBe(false);
		expect(frameUrlMatchesFile("about:blank", file)).toBe(false);
		expect(frameUrlMatchesFile("", file)).toBe(false);
		expect(frameUrlMatchesFile(undefined, file)).toBe(false);
		expect(frameUrlMatchesFile(null, file)).toBe(false);
	});
});
