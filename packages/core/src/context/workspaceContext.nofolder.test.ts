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

const host = vi.hoisted(() => ({ folders: undefined as { uri: { fsPath: string } }[] | undefined }));
vi.mock("@opencursor/host", () => ({
	workspace: { get workspaceFolders() { return host.folders; } },
	window: { tabGroups: { all: [] }, visibleTextEditors: [], activeTextEditor: undefined },
	Uri: { parse: (value: string) => ({ fsPath: value }) },
}));

import { setFallbackWorkspaceRoot } from "./workspaceUtils";
import { getCursorRules, getActiveSelection, getFileTree, getGitContext, getOpenFiles, listRules, listSkills, scopedInstructionsForPaths } from "./workspaceContext";
import { searchCode, searchFilesAndFolders } from "./mentions";

let neutral: string;
let home: string;
beforeEach(async () => {
	neutral = await fs.mkdtemp(path.join(os.tmpdir(), "oc-nofolder-"));
	home = await fs.mkdtemp(path.join(os.tmpdir(), "oc-home-"));
	// Content that must never be described to the model as a project.
	await fs.writeFile(path.join(neutral, "AGENTS.md"), "Never visible.");
	await fs.writeFile(path.join(neutral, "secret.txt"), "x");
	setFallbackWorkspaceRoot(neutral);
});
afterEach(async () => {
	host.folders = undefined;
	setFallbackWorkspaceRoot(undefined);
	await fs.rm(neutral, { recursive: true, force: true });
	await fs.rm(home, { recursive: true, force: true });
});

describe("workspace context without a folder", () => {
	it("describes no files, git state, rules or selection", async () => {
		expect(await getFileTree()).toBe("");
		expect(await getGitContext()).toBe("");
		vi.stubEnv("OPENCURSOR_CONTENT_DIR", path.join(home, "content"));
		expect(await scopedInstructionsForPaths([])).toEqual([]);
		expect(await listRules({ userHome: home })).toEqual([]);
		vi.unstubAllEnvs();
		expect(getOpenFiles()).toEqual([]);
		expect(getActiveSelection()).toBeUndefined();
	});

	it("resolves no file or code mentions", async () => {
		expect(await searchFilesAndFolders("secret")).toEqual([]);
		expect(await searchCode("anything")).toEqual([]);
	});

	it("lists user-level skills but never skills of the placeholder root", async () => {
		await fs.mkdir(path.join(neutral, ".agents", "skills", "leak"), { recursive: true });
		await fs.writeFile(path.join(neutral, ".agents", "skills", "leak", "SKILL.md"), "---\nname: leak\ndescription: workspace skill\n---\n");
		await fs.mkdir(path.join(home, ".opencursor", "skills", "mine"), { recursive: true });
		await fs.writeFile(path.join(home, ".opencursor", "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: user skill\n---\n");
		const names = (await listSkills({ userHome: home, codexHome: path.join(home, ".codex") })).map((skill) => skill.name);
		expect(names).toContain("mine");
		expect(names).not.toContain("leak");
	});

	it("reads the file tree again once a folder is open", async () => {
		host.folders = [{ uri: { fsPath: neutral } }];
		expect(await getFileTree()).toContain("secret.txt");
	});
});

describe("user content without a folder (data dir)", () => {
	it("lists user rules and skills from the content dir and injects only always-apply user rules", async () => {
		const content = path.join(home, "content");
		await fs.mkdir(path.join(content, "rules"), { recursive: true });
		await fs.writeFile(path.join(content, "rules", "always.md"), "---\ndescription: d\nalwaysApply: true\n---\nAlways say hello.");
		await fs.writeFile(path.join(content, "rules", "globbed.md"), "---\nglobs: **/*.ts\nalwaysApply: false\n---\nTS only.");
		await fs.mkdir(path.join(content, "skills", "mine"), { recursive: true });
		await fs.writeFile(path.join(content, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: user skill\n---\n");
		vi.stubEnv("OPENCURSOR_CONTENT_DIR", content);
		try {
			const rules = await listRules({ userHome: home, contentDir: content });
			expect(rules.map((rule) => [rule.file, rule.origin]).sort()).toEqual([["always.md", "data"], ["globbed.md", "data"]]);
			const applied = await scopedInstructionsForPaths(["src/a.ts"]);
			expect(applied.map((rule) => path.basename(rule.path))).toEqual(["always.md"]);
			expect(applied[0].origin).toBe("user");
			expect(await getCursorRules()).toContain('origin="user"');
			const skills = await listSkills({ userHome: home, codexHome: path.join(home, ".codex"), contentDir: content });
			expect(skills.find((skill) => skill.name === "mine")?.origin).toBe("data");
			// With a folder the glob rule applies to matching targets.
			host.folders = [{ uri: { fsPath: neutral } }];
			const withFolder = await scopedInstructionsForPaths(["src/a.ts"]);
			expect(withFolder.map((rule) => path.basename(rule.path)).sort()).toEqual(["AGENTS.md", "always.md", "globbed.md"]);
		} finally { vi.unstubAllEnvs(); }
	});

	it("keeps user skills ahead of a workspace skill of the same name (which is labelled) and flags external origins", async () => {
		const content = path.join(home, "content");
		const write = async (dir: string, name: string, description: string) => {
			await fs.mkdir(path.join(dir, name), { recursive: true });
			await fs.writeFile(path.join(dir, name, "SKILL.md"), `---
name: ${name}
description: ${description}
---
`);
		};
		await write(path.join(neutral, ".cursor", "skills"), "shared", "project");
		await write(path.join(content, "skills"), "shared", "data");
		await write(path.join(content, "skills"), "only-data", "data");
		await write(path.join(home, ".cursor", "skills"), "shared", "external");
		await write(path.join(home, ".claude", "skills"), "claude-one", "external");
		await write(path.join(home, ".opencursor", "skills"), "legacy", "external");
		const skills = await listSkills({ root: neutral, userHome: home, codexHome: path.join(home, ".codex"), contentDir: content });
		const by = Object.fromEntries(skills.map((skill) => [skill.name, skill]));
		expect(by.shared).toMatchObject({ description: "data", origin: "data" });
		expect(by["shared (workspace)"]).toMatchObject({ description: "project", origin: "project" });
		expect(by["only-data"].origin).toBe("data");
		expect(by["claude-one"]).toMatchObject({ origin: "external", source: "~/.claude/skills" });
		expect(by.legacy).toMatchObject({ origin: "external", source: "~/.opencursor/skills" });
	});
});

describe("skills follow OPENCURSOR_HOME", () => {
	it("reads user skills from the redirected OpenCursor home", async () => {
		await fs.mkdir(path.join(home, "skills", "portable"), { recursive: true });
		await fs.writeFile(path.join(home, "skills", "portable", "SKILL.md"), "---\nname: portable\ndescription: from data root\n---\n");
		vi.stubEnv("OPENCURSOR_HOME", home);
		try {
			expect((await listSkills({ root: neutral })).map((skill) => skill.name)).toContain("portable");
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
