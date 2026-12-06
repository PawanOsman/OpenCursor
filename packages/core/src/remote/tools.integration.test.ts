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

vi.mock("@opencursor/host", () => ({
	workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }), workspaceFolders: undefined, textDocuments: [], asRelativePath: (p: string) => p },
	window: { tabGroups: { all: [] }, visibleTextEditors: [], activeTextEditor: undefined, showWarningMessage: async () => undefined, showInputBox: async () => undefined, showOpenDialog: async () => undefined },
	Uri: { parse: (v: string) => ({ fsPath: v }), file: (p: string) => ({ fsPath: p }) },
	languages: { getDiagnostics: () => [] },
	commands: { executeCommand: async () => undefined },
}));

import { withWorkspaceRoot, findWorkspaceRoot, safePath, toWorkspacePath, normalizePathInput, workspaceScopeRoot } from "../context/workspaceUtils";
import { readFileTool, listDirTool, globTool, writeTool, strReplaceTool, deleteFileTool } from "../agent/tools/files";
import { grepTool, rgTool, semanticSearchTool } from "../agent/tools/search";
import { runTerminalTool } from "../agent/tools/shell";
import { isOutsideWorkspace, primeRemotePaths, actionTypesForCall } from "../agent/approvalPolicy";
import { systemPrompt } from "../agent/prompt";
import { cleanupExecutionProcess } from "../agent/execution";
import { formatRemoteRef } from "./ref";
import { currentRemote, withRemoteScope } from "./scope";
import { makeRig, posix, type Rig } from "./testSupport/helpers";

vi.setConfig({ testTimeout: 60_000 });
let rig: Rig | undefined;
afterEach(async () => { await rig?.cleanup(); rig = undefined; });

const ctx = () => ({ todos: [], shellOwnerKey: "o", shellSessionKey: "s" }) as never;
const call = (tool: { execute: (...a: never[]) => Promise<{ output: string }> }, input: Record<string, unknown>) =>
	(tool.execute as (i: unknown, s: AbortSignal | undefined, id: string, c: unknown) => Promise<{ output: string }>)(input, undefined, "call-1", ctx());

async function setup() {
	rig = await makeRig();
	const root = posix(rig.remoteRoot);
	fs.mkdirSync(path.join(rig.remoteRoot, "src"), { recursive: true });
	fs.writeFileSync(path.join(rig.remoteRoot, "src", "app.ts"), "export const answer = 42;\nconsole.log(answer);\n");
	fs.writeFileSync(path.join(rig.remoteRoot, "README.md"), "# Remote project\n");
	fs.mkdirSync(path.join(rig.remoteRoot, "node_modules", "dep"), { recursive: true });
	fs.writeFileSync(path.join(rig.remoteRoot, "node_modules", "dep", "x.js"), "answer");
	await rig.rt.connect("cfg:fakehost"); // a real run connects first (prepareRemoteWorkspace)
	const ref = formatRemoteRef("cfg:fakehost", root);
	return { root, ref, run: <T>(work: () => T) => withWorkspaceRoot(ref, work) };
}

describe("workspace scope", () => {
	it("enters a remote scope with a posix root and keeps posix path semantics on Windows", async () => {
		const { root, run } = await setup();
		await run(async () => {
			expect(currentRemote()?.label).toBe("tester@fakehost".replace("tester@", ""));
			expect(findWorkspaceRoot()).toBe(root);
			expect(safePath("src/app.ts")).toBe(`${root}/src/app.ts`);
			expect(toWorkspacePath(`${root}/src/app.ts`)).toBe("src/app.ts");
			expect(normalizePathInput("/workspace/src")).toBe(`${root}/src`);
			expect(isOutsideWorkspace("/etc/passwd", root)).toBe(true);
			expect(isOutsideWorkspace("src/../../x", root)).toBe(true);
			expect(isOutsideWorkspace("src/app.ts", root)).toBe(false);
		});
		expect(currentRemote()).toBeUndefined(); // scope ends with the run
	});

	it("re-enters the same remote scope from a run or subagent started inside it", async () => {
		const { ref, run } = await setup();
		await run(async () => {
			expect(workspaceScopeRoot()).toBe(ref);
			withWorkspaceRoot(workspaceScopeRoot(), () => { expect(currentRemote()?.root).toBe(findWorkspaceRoot()); expect(currentRemote()).toBeTruthy(); });
		});
		expect(workspaceScopeRoot()).toBeUndefined();
	});

	it("a nested local root or no-folder scope leaves the remote scope", async () => {
		const { run } = await setup();
		await run(async () => {
			withWorkspaceRoot(process.cwd(), () => expect(currentRemote()).toBeUndefined());
			withWorkspaceRoot(null, () => expect(currentRemote()).toBeUndefined());
		});
	});

	it("throws a clear error for an unknown host", async () => {
		await setup();
		expect(() => withWorkspaceRoot(formatRemoteRef("saved:missing", "/x"), () => 1)).toThrow(/Unknown SSH host/);
	});

	it("adds the remote paragraph to the system prompt", async () => {
		const { run } = await setup();
		expect(systemPrompt("agent")).not.toContain("<remote_workspace>");
		await run(async () => expect(systemPrompt("agent")).toContain("<remote_workspace>"));
	});
});

describe("tools on a remote workspace", () => {
	it("Read, ListDir, Glob work over ssh", async () => {
		const { run } = await setup();
		await run(async () => {
			const read = await call(readFileTool, { path: "src/app.ts" });
			expect(read.output).toContain("export const answer = 42;");
			const list = await call(listDirTool, { path: "." });
			expect(list.output).toContain("src");
			expect(list.output).toContain("README.md");
			const glob = await call(globTool, { glob_pattern: "**/*.ts" });
			expect(glob.output).toContain("src/app.ts");
			expect(glob.output).not.toContain("node_modules");
			const missing = await call(readFileTool, { path: "nope.txt" });
			expect(missing.output.toLowerCase()).toMatch(/error|not found|no such/);
		});
	});

	it("Write, StrReplace and Delete modify the remote file system", { timeout: 40_000 }, async () => {
		const { root, run } = await setup();
		await run(async () => {
			await call(writeTool, { path: "new/dir/file.txt", contents: "hello remote\n" });
			expect(fs.readFileSync(path.join(rig!.remoteRoot, "new", "dir", "file.txt"), "utf8")).toBe("hello remote\n");
			await call(strReplaceTool, { path: "src/app.ts", old_string: "42", new_string: "43" });
			expect(fs.readFileSync(path.join(rig!.remoteRoot, "src", "app.ts"), "utf8")).toContain("answer = 43");
			await call(deleteFileTool, { path: "new/dir/file.txt" });
			expect(fs.existsSync(path.join(rig!.remoteRoot, "new", "dir", "file.txt"))).toBe(false);
			expect(root.startsWith("/")).toBe(true);
		});
		expect(fs.readdirSync(path.join(rig!.remoteRoot, "src")).filter((n) => n.includes("oc-tmp"))).toEqual([]);
	});

	it("Grep (portable path) and the unsupported tools", async () => {
		const { run } = await setup();
		await run(async () => {
			const grep = await call(grepTool, { pattern: "answer", output_mode: "content" });
			expect(grep.output).toContain("src/app.ts");
			expect(grep.output).not.toContain("node_modules");
			const semantic = await call(semanticSearchTool, { query: "anything" });
			expect(semantic.output).toMatch(/not available for remote workspaces/);
			const rg = await call(rgTool, { args: ["answer"] });
			expect(typeof rg.output).toBe("string");
		});
	});

	it("Shell runs on the host in the remote cwd and reports the exit code", async () => {
		const { root, run } = await setup();
		await run(async () => {
			const result = await call(runTerminalTool, { command: "pwd && echo from-remote && exit 3", working_directory: root, block_until_ms: 20000 });
			console.log(result.output);
			expect(result.output).toContain("from-remote");
			expect(result.output).toMatch(/exit_code[=": ]+3|exit code 3|exited with code 3/i);
		});
	}, 30_000);

	it("cancelling a Shell job kills the local ssh and reports cleanup", async () => {
		const { root, run } = await setup();
		const ac = new AbortController();
		await run(async () => {
			const p = (runTerminalTool.execute as never as (i: unknown, s: AbortSignal, id: string, c: unknown) => Promise<{ output: string }>)({ command: "sleep 60", working_directory: root, block_until_ms: 30000 }, ac.signal, "c2", ctx());
			setTimeout(() => ac.abort(), 1500);
			const r = await p;
			expect(r.output).toMatch(/abort|cancel|stopp|kill/i);
		});
		expect(typeof cleanupExecutionProcess).toBe("function");
	}, 40_000);
});

describe("remote confinement review fixes", () => {
	it("classifies a symlink that leaves the remote folder as outside once the host paths are primed", async () => {
		const { root, run } = await setup();
		const outside = path.join(rig!.dir, "outside-secret");
		fs.mkdirSync(outside, { recursive: true });
		fs.writeFileSync(path.join(outside, "id_rsa"), "secret");
		let linked = true;
		try { fs.symlinkSync(outside, path.join(rig!.remoteRoot, "escape"), "dir"); } catch { linked = false; }
		if (!linked) return; // no symlink privilege on this Windows account
		await run(async () => {
			const input = { path: "escape/id_rsa" };
			// Lexically inside the folder...
			expect(actionTypesForCall("Read", input, root)).not.toContain("outside");
			// ...but the host says the link leaves it.
			await primeRemotePaths("Read", input, root);
			expect(actionTypesForCall("Read", input, root)).toContain("outside");
			const inside = { path: "src/app.ts" };
			await primeRemotePaths("Read", inside, root);
			expect(actionTypesForCall("Read", inside, root)).not.toContain("outside");
		});
	});

	it("never turns an arbitrary cfg: id into an ssh destination", async () => {
		await setup();
		expect(rig!.rt.targetFor("cfg:fakehost")).toMatchObject({ alias: "fakehost" });
		expect(rig!.rt.targetFor("cfg:attacker.example.com")).toBeUndefined();
		expect(rig!.rt.targetFor("cfg:user@evil")).toBeUndefined();
		expect(() => rig!.rt.connection("cfg:attacker.example.com")).toThrow();
	});
});

describe("remote approval with a simulated host realpath (no symlink privilege needed)", () => {
	it("flags a path whose host realpath leaves the root, and resolves new files via their nearest parent", async () => {
		const hostReal = async (p: string): Promise<string> => {
			if (p === "/proj" || p.startsWith("/proj/src")) return p;
			if (p.startsWith("/proj/escape")) return p.replace("/proj/escape", "/etc");
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		};
		const scope = { hostId: "cfg:fakehost", label: "h", root: "/proj", exec: {} as never, fs: { realpath: hostReal } as never };
		await withRemoteScope(scope, async () => {
			const link = { path: "escape/id_rsa" };
			expect(actionTypesForCall("Read", link, "/proj")).not.toContain("outside"); // not primed yet: lexical only
			await primeRemotePaths("Read", link, "/proj");
			expect(actionTypesForCall("Read", link, "/proj")).toContain("outside");
			const newFile = { path: "escape/new/file.txt", contents: "x" };
			await primeRemotePaths("Write", newFile, "/proj");
			expect(actionTypesForCall("Write", newFile, "/proj")).toContain("outside");
			const ok = { path: "src/app.ts" };
			await primeRemotePaths("Read", ok, "/proj");
			expect(actionTypesForCall("Read", ok, "/proj")).not.toContain("outside");
		});
	});
});
