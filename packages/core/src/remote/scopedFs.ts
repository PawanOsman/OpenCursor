/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Scope-aware `fs` / `path` drop-ins for tool code.
 *
 * With no remote scope (always the case in the VS Code extension and for local chats) every call is forwarded to
 * node's own `fs/promises` and `path`, byte for byte. Inside a remote scope the same calls run on the SSH host and
 * `path` becomes `path.posix`, so a remote path is never mangled by Windows path semantics.
 */
import * as nodeFs from "node:fs";
import * as nodeFsPromises from "node:fs/promises";
import * as nodePath from "node:path";
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { currentRemote } from "./scope";
import { shq } from "./quote";

export const fs: typeof nodeFsPromises = new Proxy({} as typeof nodeFsPromises, {
	get(_t, key: string) {
		const remote = currentRemote();
		if (remote) {
			const impl = (remote.fs as unknown as Record<string, unknown>)[key];
			if (typeof impl === "function") return (impl as (...a: unknown[]) => unknown).bind(remote.fs);
			return () => Promise.reject(Object.assign(new Error(`fs.${key} is not supported for remote workspaces`), { code: "ENOTSUP" }));
		}
		return (nodeFsPromises as unknown as Record<string, unknown>)[key];
	},
});

export const path: typeof nodePath = new Proxy({} as typeof nodePath, {
	get(_t, key: string) {
		return (currentRemote() ? nodePath.posix : nodePath)[key as keyof typeof nodePath];
	},
});

export function createReadStream(file: string, options?: Parameters<typeof nodeFs.createReadStream>[1]): ReturnType<typeof nodeFs.createReadStream> {
	const remote = currentRemote();
	if (!remote) return nodeFs.createReadStream(file, options);
	const o = typeof options === "object" && options ? options : {};
	return remote.fs.createReadStream(file, { start: o.start, end: o.end, encoding: o.encoding as BufferEncoding | undefined, signal: (o as { signal?: AbortSignal }).signal }) as unknown as ReturnType<typeof nodeFs.createReadStream>;
}

/** `child_process.spawn` locally; on the SSH host when a remote scope is active (the binary name is looked up on the remote PATH). */
export function scopedSpawn(file: string, args: readonly string[], options: SpawnOptions & { cwd?: string } = {}): ChildProcess {
	const remote = currentRemote();
	if (!remote) return nodeSpawn(file, args as string[], options);
	const bin = nodePath.basename(file).replace(/\.exe$/i, "");
	return remote.exec.spawn([bin, ...args].map(shq).join(" "), { cwd: options.cwd ?? remote.root, login: false });
}

/** Cache-key suffix so scans/caches never mix two hosts that have the same path. */
export function scopeKey(): string {
	const r = currentRemote();
	return r ? `ssh:${r.hostId}` : "";
}
