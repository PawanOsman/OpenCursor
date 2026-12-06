/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ folders: undefined as { uri: { fsPath: string } }[] | undefined }));
vi.mock("@opencursor/host", () => ({
	workspace: { get workspaceFolders() { return host.folders; } },
	window: { tabGroups: { all: [] } },
	Uri: { parse: (value: string) => ({ fsPath: value }) },
}));

import { findWorkspaceRoot, getWorkspaceRoot, hasFallbackWorkspaceRoot, hasWorkspaceFolder, setFallbackWorkspaceRoot, withWorkspaceRoot } from "./workspaceUtils";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "oc-fallback-"));
process.env.OPENCURSOR_HOME = home;
afterEach(() => { host.folders = undefined; setFallbackWorkspaceRoot(undefined); });
afterAll(() => { delete process.env.OPENCURSOR_HOME; fs.rmSync(home, { recursive: true, force: true }); });

describe("workspace root fallback", () => {
	it("uses a private empty directory, never the process cwd, when nothing is registered", () => {
		expect(findWorkspaceRoot()).toBeUndefined();
		expect(hasWorkspaceFolder()).toBe(false);
		expect(getWorkspaceRoot()).toBe(path.join(home, "no-folder"));
		expect(getWorkspaceRoot()).not.toBe(process.cwd());
		expect(fs.readdirSync(getWorkspaceRoot())).toEqual([]);
	});

	it("returns the registered neutral directory instead of the cwd when no folder is open", () => {
		setFallbackWorkspaceRoot(path.join("data", "no-folder"));
		expect(getWorkspaceRoot()).toBe(path.resolve("data", "no-folder"));
		expect(findWorkspaceRoot()).toBeUndefined();
		expect(hasWorkspaceFolder()).toBe(false);
	});

	it("prefers an open folder and a conversation scope over the fallback", () => {
		setFallbackWorkspaceRoot("/neutral");
		host.folders = [{ uri: { fsPath: "/project" } }];
		expect(getWorkspaceRoot()).toBe("/project");
		expect(hasWorkspaceFolder()).toBe(true);
		host.folders = undefined;
		withWorkspaceRoot("/worktree", () => {
			expect(getWorkspaceRoot()).toBe(path.resolve("/worktree"));
			expect(hasWorkspaceFolder()).toBe(true);
		});
		expect(hasWorkspaceFolder()).toBe(false);
	});

	it("reports whether a fallback root is registered", () => {
		expect(hasFallbackWorkspaceRoot()).toBe(false);
		setFallbackWorkspaceRoot("/neutral");
		expect(hasFallbackWorkspaceRoot()).toBe(true);
	});

	it("clears the fallback", () => {
		setFallbackWorkspaceRoot("/neutral");
		setFallbackWorkspaceRoot(undefined);
		expect(getWorkspaceRoot()).toBe(path.join(home, "no-folder"));
	});
});
