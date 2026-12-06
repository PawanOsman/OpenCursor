/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Remote workspace reference: `ssh://<hostId>/<absolute/posix/path>`.
 * Pure (no node/electron imports) so the UI bundle can import it too.
 * hostId is the stable host id (`cfg:<alias>` or `saved:<uuid>`), percent-encoded.
 */
export const REMOTE_SCHEME = "ssh://";

export function normalizePosix(p: string): string {
	const parts: string[] = [];
	for (const seg of p.split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") { parts.pop(); continue; }
		parts.push(seg);
	}
	return "/" + parts.join("/");
}

export function parseRemoteRef(ref: unknown): { hostId: string; path: string } | undefined {
	if (typeof ref !== "string" || !ref.startsWith(REMOTE_SCHEME)) return undefined;
	const rest = ref.slice(REMOTE_SCHEME.length);
	const slash = rest.indexOf("/");
	if (slash <= 0) return undefined;
	try {
		const hostId = decodeURIComponent(rest.slice(0, slash));
		if (!hostId || hostId.includes("\0")) return undefined;
		const raw = rest.slice(slash).split("/").map((s) => decodeURIComponent(s)).join("/");
		if (raw.includes("\0")) return undefined;
		return { hostId, path: normalizePosix(raw) };
	} catch {
		return undefined;
	}
}

export function isRemoteRef(s: unknown): s is string {
	return parseRemoteRef(s) !== undefined;
}

export function formatRemoteRef(hostId: string, posixPath: string): string {
	if (!posixPath.startsWith("/")) throw new Error("Remote path must be absolute");
	const p = normalizePosix(posixPath);
	const enc = p === "/" ? "" : p.split("/").slice(1).map((s) => encodeURIComponent(s)).join("/");
	return `${REMOTE_SCHEME}${encodeURIComponent(hostId)}/${enc}`;
}

/**
 * Path that stands for "this host, no folder chosen": `ssh://<hostId>/~`. It is never a real directory; the runtime
 * resolves it to the host's home directory (see RemoteRuntime.resolveRoot) so commands and file tools start there.
 */
export const HOST_HOME_PATH = "/~";

/** Workspace ref for a host with no folder chosen yet. */
export function formatHostHomeRef(hostId: string): string {
	return `${REMOTE_SCHEME}${encodeURIComponent(hostId)}/~`;
}

/** True for a ref made by `formatHostHomeRef` (a host without a chosen folder). */
export function isHostHomeRef(ref: unknown): boolean {
	return parseRemoteRef(ref)?.path === HOST_HOME_PATH;
}

export interface RemoteHostLabel { id: string; alias: string; user?: string; hostName?: string }

/** "user@host:/path" for display; falls back to the alias and finally "Unknown host". */
export function remoteDisplay(ref: string, hosts: readonly RemoteHostLabel[] = []): string {
	const parsed = parseRemoteRef(ref);
	if (!parsed) return ref;
	const shown = parsed.path === HOST_HOME_PATH ? "~" : parsed.path;
	const host = hosts.find((h) => h.id === parsed.hostId);
	if (!host) return `Unknown host:${shown}`;
	const name = host.alias || host.hostName || "host";
	return `${host.user ? host.user + "@" : ""}${name}:${shown}`;
}

/** Last path segment, for compact labels. */
export function remoteBasename(ref: string): string {
	const parsed = parseRemoteRef(ref);
	if (!parsed) return ref;
	if (parsed.path === HOST_HOME_PATH) return "~";
	return parsed.path === "/" ? "/" : parsed.path.slice(parsed.path.lastIndexOf("/") + 1);
}
