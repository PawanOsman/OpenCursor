/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
	trusted: true as boolean | undefined,
	calls: [] as { bin: string; args: string[]; cwd?: string; env?: Record<string, string | undefined> }[],
	answers: {} as Record<string, string>,
}));
vi.mock("@opencursor/host", () => ({
	workspace: {
		get workspaceFolders() { return [{ uri: { fsPath: "/repo" } }]; },
		get isTrusted() { return host.trusted; },
	},
	window: { tabGroups: { all: [] }, visibleTextEditors: [], activeTextEditor: undefined },
	Uri: { parse: (value: string) => ({ fsPath: value }) },
}));
vi.mock("./executables", () => ({ resolveExecutable: () => "/usr/bin/git" }));
vi.mock("child_process", async (importOriginal) => ({
	...await importOriginal<typeof import("child_process")>(),
	spawn: (bin: string, args: string[], options: { cwd?: string; env?: Record<string, string | undefined> }) => {
		host.calls.push({ bin, args, cwd: options?.cwd, env: options?.env });
		const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: () => void };
		child.stdout = new EventEmitter();
		child.kill = () => {};
		// The subcommand is the first argument after the "-c key=value" pairs and global switches.
		const command = args.find((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c") ?? "";
		queueMicrotask(() => { child.stdout.emit("data", host.answers[command] ?? ""); child.emit("close", 0); });
		return child;
	},
}));

import { GIT_STATUS_ARGS, getGitContext } from "./workspaceContext";
import { GIT_SAFE_ARGS } from "./safeSpawn";

const subcommands = () => host.calls.map(call => call.args.slice(GIT_SAFE_ARGS.length)[0]);

beforeEach(() => { host.calls.length = 0; host.trusted = true; host.answers = { "rev-parse": "main\n" }; });
afterEach(() => { vi.restoreAllMocks(); });

describe("git state in the workspace context (audit S4)", () => {
	it("runs no git at all in a folder that is not trusted", async () => {
		host.trusted = false;
		expect(await getGitContext()).toBe("");
		expect(host.calls).toEqual([]);
	});

	it("never runs a git command that hashes file content, so no repository-defined filter can start", async () => {
		await getGitContext();
		expect(subcommands().sort()).toEqual(["diff-files", "diff-index", "ls-files", "rev-parse"]);
		for (const call of host.calls) {
			expect(call.args.slice(0, GIT_SAFE_ARGS.length)).toEqual([...GIT_SAFE_ARGS]);
			expect(call.cwd).toBe("/repo");
			expect(call.env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1" });
			const own = call.args.slice(GIT_SAFE_ARGS.length);
			// status, diff, add, ls-files -m/--modified, update-index --refresh and patch output read the files (and run filters)
			expect(["status", "diff", "add", "update-index", "stash", "commit"]).not.toContain(own[0]);
			for (const flag of ["-m", "--modified", "-p", "--patch", "-u", "--stat", "--numstat", "--shortstat", "--refresh", "-M", "-C", "-B", "--find-renames", "--textconv", "--ext-diff", "-S", "-G", "--check"]) expect(own).not.toContain(flag);
		}
		expect(GIT_STATUS_ARGS.staged).toEqual(["diff-index", "--cached", "--name-status", "--no-renames", "HEAD"]);
		expect(GIT_STATUS_ARGS.unstaged).toEqual(["diff-files", "--name-status", "--no-renames"]);
		expect(GIT_STATUS_ARGS.untracked).toEqual(["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"]);
	});

	it("reports changes in the layout of git status --short", async () => {
		host.answers = {
			"rev-parse": "feature/x\n",
			"diff-index": "M\tsrc/both.ts\nA\tsrc/new.ts\nD\told.txt\n",
			"diff-files": "M\tsrc/both.ts\nM\tREADME.md\nD\tgone.ts\n",
			"ls-files": "notes.md\nscratch/\n",
		};
		expect(await getGitContext()).toBe([
			"Branch: feature/x",
			"Status:",
			" M README.md",
			" D gone.ts",
			"D  old.txt",
			"MM src/both.ts",
			"A  src/new.ts",
			"?? notes.md",
			"?? scratch/",
		].join("\n"));
	});

	it("says clean when nothing changed, lists at most 30 entries, and is empty outside a repository", async () => {
		expect(await getGitContext()).toBe("Branch: main\nStatus: clean");
		host.answers["diff-files"] = Array.from({ length: 50 }, (_, i) => `M\tfile${String(i).padStart(2, "0")}.ts`).join("\n");
		const context = await getGitContext();
		expect(context.split("\n")).toHaveLength(2 + 30);
		expect(context).toContain(" M file29.ts");
		expect(context).not.toContain("file30.ts");
		host.calls.length = 0;
		host.answers = {};
		expect(await getGitContext()).toBe("");
		expect(subcommands()).toEqual(["rev-parse"]);
	});
});
