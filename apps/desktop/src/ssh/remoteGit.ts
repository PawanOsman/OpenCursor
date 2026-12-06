/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { parseRemoteRef } from "@opencursor/core/remote/ref";
import { shq } from "@opencursor/core/remote/quote";
import { getRemoteRuntime } from "@opencursor/core/remote/runtime";
import { SshError } from "@opencursor/core/remote/types";
import { DESKTOP_LIMITS } from "@opencursor/ui/shared/desktopApi";
import { assertInsideRoot, confineRemote } from "./remoteFsApi";

export interface RemoteGitRun { stdout: string; stderr: string; code: number; overflow: boolean; missing: boolean }

/** Runs git on the host inside the remote workspace folder, with the same safety env as local git calls. */
export async function remoteRawGit(ref: string, args: string[], maxBuffer: number, env: Record<string, string>): Promise<RemoteGitRun> {
	const rt = getRemoteRuntime();
	const parsed = parseRemoteRef(ref);
	if (!rt || !parsed) throw new Error("[BAD_ROOT] Not a remote workspace");
	const scope = rt.scopeFor(parsed.hostId, parsed.path);
	const assignments = Object.entries(env).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => `${k}=${shq(v)}`).join(" ");
	const command = `command -v git >/dev/null 2>&1 || { echo "git: command not found" >&2; exit 127; }; env ${assignments} git ${args.map(shq).join(" ")}`;
	try {
		const r = await scope.exec.run(command, { cwd: scope.root, maxBytes: maxBuffer, timeoutMs: DESKTOP_LIMITS.gitTimeoutMs });
		const stderr = r.stderr.toString("utf8");
		if (r.code === 127 && /git: command not found/.test(stderr)) return { stdout: "", stderr: "", code: -1, overflow: false, missing: true };
		return { stdout: r.stdout.toString("utf8"), stderr, code: r.code ?? 1, overflow: r.truncated, missing: false };
	} catch (e) {
		if (e instanceof SshError && e.info.kind === "timeout") throw new Error("[TIMEOUT] Git took too long");
		throw e;
	}
}

/** First bytes of an untracked remote file, for synthetic "new file" diffs. */
export async function remoteReadUntracked(ref: string, rel: string, limit: number): Promise<{ text: string; binary: boolean } | undefined> {
	const rt = getRemoteRuntime();
	const parsed = parseRemoteRef(ref);
	if (!rt || !parsed) return undefined;
	try {
		const scope = rt.scopeFor(parsed.hostId, parsed.path);
		const file = confineRemote(scope.root, rel);
		// An untracked symlink may point outside the folder: read only what really lives inside it.
		await assertInsideRoot(scope, scope.root, file.abs);
		const info = await scope.fs.stat(file.abs);
		if (!info.isFile()) return undefined;
		const head = await scope.fs.readRange(file.abs, 0, Math.min(info.size, limit));
		for (let i = 0, end = Math.min(head.length, 8192); i < end; i++) if (head[i] === 0) return { text: "", binary: true };
		return { text: head.toString("utf8"), binary: false };
	} catch { return undefined; }
}
