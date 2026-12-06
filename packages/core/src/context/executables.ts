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

const cache = new Map<string, string | null>();

function inside(dir: string, parent: string): boolean {
	const rel = path.relative(parent, dir);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Absolute path of a program found on PATH, or undefined. Windows resolves a bare name against the child's cwd before
 * PATH, so a repository could plant `git.exe` in its own root; spawning the absolute path found here avoids that.
 * Relative PATH entries and entries inside the workspace folder are ignored.
 */
export function resolveExecutable(name: string, options: { env?: NodeJS.ProcessEnv; workspaceRoot?: string } = {}): string | undefined {
	const env = options.env ?? process.env;
	const search = env.PATH ?? env.Path ?? "";
	const workspace = options.workspaceRoot;
	const key = `${name}\0${search}\0${workspace ?? ""}`;
	const hit = cache.get(key);
	if (hit !== undefined) return hit ?? undefined;
	const win = process.platform === "win32";
	const exts = win ? (/\.(exe|com)$/i.test(name) ? [""] : [".exe", ".com"]) : [""];
	let found: string | undefined;
	for (const entry of search.split(path.delimiter)) {
		const dir = entry.trim().replace(/^"(.*)"$/, "$1");
		if (!dir || !path.isAbsolute(dir)) continue;
		if (workspace && inside(path.resolve(dir), path.resolve(workspace))) continue;
		for (const ext of exts) {
			const candidate = path.join(dir, name + ext);
			try {
				if (!fs.statSync(candidate).isFile()) continue;
				if (!win) fs.accessSync(candidate, fs.constants.X_OK);
				found = candidate;
				break;
			} catch { /* not here */ }
		}
		if (found) break;
	}
	cache.set(key, found ?? null);
	return found;
}

/** Windows PowerShell by absolute path (never the bare name, which the cwd could shadow). */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
	return path.join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** For tests. */
export function clearExecutableCache(): void { cache.clear(); }
