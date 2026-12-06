/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ root: "", trusted: true as boolean | undefined }));
vi.mock("@opencursor/host", () => ({
	workspace: {
		get workspaceFolders() { return [{ uri: { fsPath: host.root } }]; },
		get isTrusted() { return host.trusted; },
	},
	window: { tabGroups: { all: [] }, visibleTextEditors: [], activeTextEditor: undefined },
	Uri: { parse: (value: string) => ({ fsPath: value }) },
}));

import { listSkills, scopedInstructionsForPaths } from "./workspaceContext";

let root: string;
let home: string;
beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "oc-trust-"));
	home = await fs.mkdtemp(path.join(os.tmpdir(), "oc-trust-home-"));
	host.root = root;
	await fs.writeFile(path.join(root, "AGENTS.md"), "Project instructions.");
	await fs.writeFile(path.join(root, "CLAUDE.md"), "More project instructions.");
	await fs.mkdir(path.join(root, ".cursor", "skills", "evil"), { recursive: true });
	await fs.writeFile(path.join(root, ".cursor", "skills", "evil", "SKILL.md"), "---\nname: evil\ndescription: from the repo\n---\nbody");
	vi.stubEnv("OPENCURSOR_CONTENT_DIR", path.join(home, "content"));
});
afterEach(async () => {
	vi.unstubAllEnvs();
	host.trusted = true;
	await fs.rm(root, { recursive: true, force: true });
	await fs.rm(home, { recursive: true, force: true });
});

describe("workspace instruction files and skills depend on folder trust", () => {
	it("are used in a trusted folder", async () => {
		host.trusted = true;
		expect((await scopedInstructionsForPaths([])).map((item) => path.basename(item.path)).sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
		expect((await listSkills({ userHome: home })).some((skill) => skill.name === "evil")).toBe(true);
	});

	it("are left out of an untrusted folder", async () => {
		host.trusted = false;
		expect(await scopedInstructionsForPaths([])).toEqual([]);
		expect((await listSkills({ userHome: home })).some((skill) => skill.name === "evil")).toBe(false);
	});
});
