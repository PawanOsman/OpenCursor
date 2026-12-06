/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { shq } from "./quote";
import { currentRemote } from "./scope";

export interface RemoteScanned { abs: string; rel: string; size: number; mtimeMs: number }

/**
 * One `find` for the whole tree (a directory-by-directory walk would pay an ssh round trip per folder).
 * Prunes `.git` and the supplied noise directories; honours max files and a time budget.
 * Returns undefined when no remote scope is active.
 */
export async function remoteScanFiles(root: string, o: { ignore: Iterable<string>; maxFiles: number; maxDepth: number; timeMs: number; signal?: AbortSignal; includeIgnored?: boolean }): Promise<{ files: RemoteScanned[]; truncated: boolean } | undefined> {
	const remote = currentRemote();
	if (!remote) return undefined;
	const prune = [".git", ...(o.includeIgnored ? [] : [...o.ignore])].filter((n) => /^[^/\0]+$/.test(n));
	const pruneExpr = prune.length ? `\\( ${prune.map((n) => `-name ${shq(n)}`).join(" -o ")} \\) -prune -o ` : "";
	const base = `find . -maxdepth ${Math.max(1, o.maxDepth)} ${pruneExpr}`;
	// GNU find prints size and mtime in one pass; other finds fall back to plain names.
	const script = `cd -- ${shq(root)} || exit 1; if find . -maxdepth 0 -printf '' >/dev/null 2>&1; then ${base}-type f -printf '%s\\t%T@\\t%P\\0'; else ${base}-type f -print0 | sed -z 's|^\\./|0\\t0\\t|'; fi`;
	const r = await remote.exec.run(script, { signal: o.signal, timeoutMs: o.timeMs, maxBytes: 64 * 1024 * 1024 });
	const files: RemoteScanned[] = [];
	let truncated = r.truncated;
	for (const rec of r.stdout.toString("utf8").split("\0")) {
		if (!rec) continue;
		const [size, mtime, ...rest] = rec.split("\t");
		const rel = rest.join("\t");
		if (!rel) continue;
		if (files.length >= o.maxFiles) { truncated = true; break; }
		files.push({ abs: root === "/" ? `/${rel}` : `${root}/${rel}`, rel, size: Number(size) || 0, mtimeMs: Math.round((Number(mtime) || 0) * 1000) });
	}
	return { files, truncated };
}
