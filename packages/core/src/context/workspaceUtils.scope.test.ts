/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ folders: undefined as { uri: { fsPath: string } }[] | undefined }));
vi.mock("@opencursor/host", () => ({
	workspace: { get workspaceFolders() { return host.folders; } },
	window: { tabGroups: { all: [] } },
	Uri: { parse: (value: string) => ({ fsPath: value }) },
}));

import { findWorkspaceRoot, getWorkspaceRoot, hasWorkspaceFolder, setFallbackWorkspaceRoot, withNoWorkspace, withWorkspaceRoot } from "./workspaceUtils";

afterEach(() => { host.folders = undefined; setFallbackWorkspaceRoot(undefined); });

describe("explicit no-folder scope", () => {
	it("a no-folder chat never inherits the folder the host has open", () => {
		setFallbackWorkspaceRoot("/neutral");
		host.folders = [{ uri: { fsPath: "/project" } }];
		expect(findWorkspaceRoot()).toBe("/project");
		withWorkspaceRoot(null, () => {
			expect(findWorkspaceRoot()).toBeUndefined();
			expect(hasWorkspaceFolder()).toBe(false);
			expect(getWorkspaceRoot()).toBe(path.resolve("/neutral"));
		});
		withNoWorkspace(() => expect(findWorkspaceRoot()).toBeUndefined());
	});

	it("survives async hops and a folder switch in the middle of the work", async () => {
		host.folders = [{ uri: { fsPath: "/a" } }];
		await withWorkspaceRoot(null, async () => {
			await new Promise((resolve) => setTimeout(resolve, 1));
			host.folders = [{ uri: { fsPath: "/b" } }];
			await Promise.resolve();
			expect(findWorkspaceRoot()).toBeUndefined();
		});
		expect(findWorkspaceRoot()).toBe("/b");
	});

	it("undefined inherits the surrounding scope, null overrides an outer root", () => {
		host.folders = [{ uri: { fsPath: "/project" } }];
		withWorkspaceRoot("/outer", () => {
			withWorkspaceRoot(undefined, () => expect(findWorkspaceRoot()).toBe(path.resolve("/outer")));
			withWorkspaceRoot(null, () => expect(findWorkspaceRoot()).toBeUndefined());
			withWorkspaceRoot("/inner", () => expect(findWorkspaceRoot()).toBe(path.resolve("/inner")));
		});
		withNoWorkspace(() => withWorkspaceRoot(undefined, () => expect(findWorkspaceRoot()).toBeUndefined()));
	});

	it("a running scope keeps its folder while the host moves to another", async () => {
		host.folders = [{ uri: { fsPath: "/a" } }];
		const run = withWorkspaceRoot("/a", async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return getWorkspaceRoot();
		});
		host.folders = [{ uri: { fsPath: "/b" } }];
		expect(await run).toBe(path.resolve("/a"));
		expect(getWorkspaceRoot()).toBe("/b");
	});
});
