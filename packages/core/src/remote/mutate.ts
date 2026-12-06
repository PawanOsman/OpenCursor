/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { createHash } from "node:crypto";
import { safePath } from "../context/workspaceUtils";
import { currentRemote } from "./scope";

interface Snapshot { path: string; data: Buffer | null; mode?: number; documents: never[] }
const locks = new Map<string, Promise<void>>();

const digest = (b: Buffer | null) => (b === null ? "absent" : createHash("sha256").update(b).digest("hex"));

function aborted(signal?: AbortSignal): void {
	if (signal?.aborted) { const e = new Error("aborted: file mutation cancelled"); e.name = "AbortError"; throw e; }
}

/**
 * Remote counterpart of `mutateFile`: per-path serialisation, read snapshot, apply the caller's update, verify nothing
 * changed meanwhile, then atomically replace (temp file + mv on the host). Edits to remote files are applied directly
 * (there is no local pending-changes review record for them).
 */
export async function remoteMutateFile<T>(
	input: string,
	options: { signal?: AbortSignal },
	update: (snapshot: never) => Promise<{ data: Buffer | null; result: T }> | { data: Buffer | null; result: T },
): Promise<T> {
	const remote = currentRemote()!;
	aborted(options.signal);
	const file = safePath(input);
	const key = `${remote.hostId}:${file}`;
	const previous = locks.get(key) ?? Promise.resolve();
	let release!: () => void;
	const slot = new Promise<void>((r) => { release = r; });
	const tail = previous.catch(() => {}).then(() => slot);
	locks.set(key, tail);
	void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
	try {
		await previous.catch(() => {});
		aborted(options.signal);
		const read = async (): Promise<Snapshot> => {
			try {
				const st = await remote.fs.stat(file);
				if (!st.isFile()) throw new Error(`Cannot edit ${file}: expected a regular file.`);
				return { path: file, data: (await remote.fs.readFile(file)) as Buffer, mode: st.mode, documents: [] };
			} catch (e: any) {
				if (e?.code === "ENOENT") return { path: file, data: null, documents: [] };
				throw e;
			}
		};
		const snapshot = await read();
		const next = await update(snapshot as never);
		aborted(options.signal);
		if (digest(snapshot.data) === digest(next.data)) return next.result;
		const current = await read();
		if (digest(current.data) !== digest(snapshot.data)) throw new Error(`File changed during this operation: ${file}. Newer contents were preserved.`);
		if (next.data === null) {
			if ((await remote.fs.lstat(file)).isSymbolicLink()) throw new Error("Delete cannot safely undo a symbolic link; remove the link explicitly with an approved shell command.");
			await remote.fs.unlink(file);
		} else {
			const dir = file.slice(0, file.lastIndexOf("/")) || "/";
			await remote.fs.mkdir(dir, { recursive: true });
			await remote.fs.writeFile(file, next.data, snapshot.mode !== undefined ? { mode: snapshot.mode & 0o777 } : undefined);
		}
		return next.result;
	} finally { release(); }
}
