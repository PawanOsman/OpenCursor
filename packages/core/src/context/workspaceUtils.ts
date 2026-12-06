/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import { AsyncLocalStorage } from "node:async_hooks";
import * as nodeFs from "node:fs";
import { opencursorHome } from "../dataHome";
// Scope-aware `path`: node's own path normally, posix inside a remote (SSH) workspace scope.
import { path } from "../remote/scopedFs";
import { isRemoteRef, parseRemoteRef } from "../remote/ref";
import { remoteScopeRef, withRemoteScope } from "../remote/scope";
import { getRemoteRuntime } from "../remote/runtime";

/** `null` is the explicit "no folder" scope: the work never inherits whichever folder the host has open. */
const workspaceScope = new AsyncLocalStorage<string | null>();

/**
 * Each conversation/subagent retains its own root across asynchronous tools.
 * `undefined` inherits the surrounding scope (or the host's folder); `null` runs the work with no folder at all.
 */
export function withWorkspaceRoot<T>(root: string | null | undefined, work: () => T): T {
	if (root === null) return withRemoteScope(null, () => workspaceScope.run(null, work));
	if (root && isRemoteRef(root)) {
		// ssh://<hostId>/<posix path>: file, search, shell and git tools run on the remote host for this scope.
		const parsed = parseRemoteRef(root)!;
		const runtime = getRemoteRuntime();
		if (!runtime) throw new Error("Remote SSH workspaces are available in OpenCursor Desktop only.");
		// A host with no folder chosen ("ssh://host/~") works in the host's home directory.
		const scope = runtime.scopeFor(parsed.hostId, parsed.path);
		return withRemoteScope(scope, () => workspaceScope.run(scope.root, work));
	}
	// A local root nested inside a remote scope (e.g. a local subagent) must not keep the remote scope.
	return root ? withRemoteScope(null, () => workspaceScope.run(path.resolve(root), work)) : work();
}

/**
 * The value that re-enters the current workspace scope when passed to `withWorkspaceRoot` again (runs, subagents):
 * the `ssh://` reference inside a remote workspace, else the local root.
 */
export function workspaceScopeRoot(): string | undefined {
	return remoteScopeRef() ?? findWorkspaceRoot();
}

/** Run work as a chat without a folder, even while the host has a folder open (a no-folder chat must survive a folder switch). */
export function withNoWorkspace<T>(work: () => T): T {
	return withRemoteScope(null, () => workspaceScope.run(null, work));
}

/**
 * The conversation-scoped root, else the first open workspace folder, else
 * `undefined` when no folder is open. Never guesses from the host's cwd (which
 * is VS Code's install/launch directory, not a user project).
 */
export function findWorkspaceRoot(): string | undefined {
	const scoped = workspaceScope.getStore();
	if (scoped === null) return undefined;
	if (scoped) return scoped;
	const folders = vscode.workspace.workspaceFolders;
	return folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
}

let fallbackRoot: string | undefined;

/**
 * Hosts without a real folder concept for "no folder open" (the desktop app)
 * register a neutral, empty directory here so path-based helpers never fall back
 * to the process cwd (the install or package directory). Pass undefined to clear.
 */
export function setFallbackWorkspaceRoot(dir: string | undefined): void {
	fallbackRoot = dir ? path.resolve(dir) : undefined;
}

/** True when the host registered a neutral directory for "no folder" (the desktop app); the VS Code extension never does. */
export function hasFallbackWorkspaceRoot(): boolean {
	return fallbackRoot !== undefined;
}

/** True when a real folder (open workspace or conversation-scoped root) is available. */
export function hasWorkspaceFolder(): boolean {
	return findWorkspaceRoot() !== undefined;
}

/**
 * @deprecated Prefer `findWorkspaceRoot()`, which reports "no folder open".
 * Kept string-typed for agent tools that still require a base directory; it
 * falls back to the host-registered neutral directory, else a private empty
 * directory under the OpenCursor home (never the process cwd, which can be `/`
 * or the user's home and would make every path look "inside" the workspace),
 * only when no folder is open; callers that read project files must check
 * `hasWorkspaceFolder()` first.
 */
export function getWorkspaceRoot(): string {
	return findWorkspaceRoot() ?? fallbackRoot ?? noFolderRoot();
}

function noFolderRoot(): string {
	const dir = path.join(opencursorHome(), "no-folder");
	try { nodeFs.mkdirSync(dir, { recursive: true }); } catch { /* an unwritable home still yields a path nothing else lives in */ }
	return dir;
}

/** Recently viewed files (workspace-relative), most recent first. */
export function getRecentFiles(): string[] {
	const root = findWorkspaceRoot();
	if (!root) return [];
	const out: string[] = [];
	for (const tab of vscode.window.tabGroups.all.flatMap((g) => g.tabs)) {
		const input = tab.input as { uri?: vscode.Uri } | undefined;
		const uri = input?.uri;
		const relative = uri ? path.relative(root, uri.fsPath) : "..";
		if (uri && uri.scheme === "file" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
			const rel = path.relative(root, uri.fsPath).split(path.sep).join("/");
			if (!out.includes(uri.fsPath)) {
				out.push(uri.fsPath);
			}
		}
	}
	return out;
}

/**
 * Normalize a model/user path: spaces, quotes, file:// URIs, mixed separators.
 * Does not shell-quote — callers that inject into a shell must quote the result.
 */
export function normalizePathInput(rel: string): string {
	let s = String(rel ?? "").trim();
	// file:///C:/foo%20bar or file://localhost/C:/...
	if (/^file:\/\//i.test(s)) {
		try {
			s = decodeURIComponent(vscode.Uri.parse(s).fsPath);
		} catch {
			s = s.replace(/^file:\/\/\/?/i, "").replace(/\//g, path.sep);
			try {
				s = decodeURIComponent(s);
			} catch {
				/* keep */
			}
		}
	}
	// Strip surrounding quotes the model wraps around paths with spaces.
	// Also handle nested `"path with spaces"` and smart quotes.
	for (let i = 0; i < 3; i++) {
		const t = s.trim();
		if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) || (t.startsWith("`") && t.endsWith("`")) || (t.startsWith("\u201c") && t.endsWith("\u201d")) || (t.startsWith("\u2018") && t.endsWith("\u2019"))) {
			s = t.slice(1, -1).trim();
			continue;
		}
		s = t;
		break;
	}
	// Model sometimes escapes spaces as `\ ` (unix-style).
	s = s.replace(/\\ /g, " ");
	// `/workspace` is the portable model-facing alias on every host OS.
	if (/^[/\\]workspace(?:[/\\]|$)/i.test(s)) {
		const suffix = s.replace(/^[/\\]workspace(?:[/\\]?)/i, "");
		s = path.join(getWorkspaceRoot(), suffix);
	}
	// Collapse only internal runs of spaces that are clearly accidental? Keep
	// real spaces in folder names — do not collapse.
	// Normalize separators; path.resolve will also fix mixed ones.
	s = s.replace(/\//g, path.sep);
	// Drop trailing separators except drive root (C:\).
	if (s.length > 3 && (s.endsWith(path.sep) || s.endsWith("/") || s.endsWith("\\"))) {
		s = s.replace(/[\\/]+$/, "");
	}
	return s;
}

/**
 * Resolve a workspace path safely. Handles spaces, unicode, and mixed
 * separators. Does not shell-quote — callers that inject into a shell must
 * quote the result (see shell.ts quotePath).
 */
/** Show workspace paths relative to its root; keep outside paths absolute. */
export function toWorkspacePath(input: string, root = getWorkspaceRoot()): string {
	const s = normalizePathInput(input);
	if (!s) return s;
	const ws = path.resolve(root);
	const resolved = path.resolve(path.isAbsolute(s) ? s : path.join(ws, s));
	const relative = path.relative(ws, resolved);
	if (relative === "") return ".";
	if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
		return relative;
	}
	return resolved;
}

export function normalizeToolPaths(toolName: string, input: any, root = getWorkspaceRoot()): any {
	const keys: Record<string, string[]> = {
		Read: ["path"], ListDir: ["path"], Glob: ["target_directory"], Grep: ["path"],
		SemanticSearch: ["target_directories"], StrReplace: ["path"], Write: ["path"],
		Delete: ["path"], EditNotebook: ["target_notebook"], ReadLints: ["paths"],
		Task: ["file_attachments"], FetchMcpResource: ["downloadPath"],
		Shell: ["working_directory"], Rg: ["working_directory"],
		GoToDefinition: ["path"], FindReferences: ["path"], RenamePreview: ["path"],
	};
	const out = { ...input };
	for (const key of keys[toolName] ?? []) {
		const value = out[key];
		if (Array.isArray(value)) out[key] = value.map((item) => toWorkspacePath(String(item), root));
		else if (value != null && value !== "") out[key] = toWorkspacePath(String(value), root);
	}
	return out;
}

/**
 * Resolve a tool/user path to an absolute filesystem path.
 * Outside-workspace paths are allowed here — the approval gate
 * (`actionTypeForCall` → "outside") is the security boundary.
 */
export function safePath(rel: string): string {
	const root = getWorkspaceRoot();
	const s = normalizePathInput(rel);
	if (!s) throw new Error("empty path");
	const abs = path.isAbsolute(s) ? s : path.join(root, s);
	return path.resolve(abs);
}
