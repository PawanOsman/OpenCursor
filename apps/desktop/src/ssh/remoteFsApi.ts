/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { DESKTOP_LIMITS, type FsEntry, type FsFindHit, type FsFindResult, type FsListResult, type FsReadResult, type FsStat } from "@opencursor/ui/shared/desktopApi";
import { parseRemoteRef } from "@opencursor/core/remote/ref";
import { shq } from "@opencursor/core/remote/quote";
import { getRemoteRuntime } from "@opencursor/core/remote/runtime";
import { fail } from "../guard";
import { toDesktopError } from "./errors";

const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".bmp": "image/bmp" };
const SKIP_DIRS = [".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".cache", "target"];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function scopeOf(ref: string) {
	const rt = getRemoteRuntime();
	const parsed = parseRemoteRef(ref);
	if (!rt || !parsed) fail("BAD_ROOT", "Not a remote workspace");
	try { const scope = rt.scopeFor(parsed.hostId, parsed.path); return { scope, root: scope.root }; }
	catch (e) { throw toDesktopError(e); }
}

/** Confine a renderer-supplied relative path to the remote root (lexically; the host decides about symlinks). */
export function confineRemote(root: string, rel: unknown): { abs: string; rel: string } {
	const text = typeof rel === "string" ? rel : "";
	if (text.includes("\0")) fail("BAD_PATH", "Invalid path");
	const parts: string[] = [];
	for (const seg of text.replace(/\\/g, "/").split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") { if (!parts.length) fail("BAD_PATH", "Path leaves the folder"); parts.pop(); continue; }
		parts.push(seg);
	}
	const relative = parts.join("/");
	return { abs: relative ? `${root === "/" ? "" : root}/${relative}` : root, rel: relative };
}

/** Reject a target whose host-side realpath is outside the root's realpath (a symlink that leaves the folder). */
export async function assertInsideRoot(scope: ReturnType<typeof scopeOf>["scope"], root: string, abs: string): Promise<void> {
	if (abs === root) return;
	let realRoot: string, real: string;
	try { [realRoot, real] = await Promise.all([scope.fs.realpath(root), scope.fs.realpath(abs)]); }
	catch (e) { throw toDesktopError(e, "UNREADABLE"); }
	const base = realRoot === "/" ? "" : realRoot.replace(/\/+$/, "");
	if (real !== base && !real.startsWith(`${base}/`)) fail("BAD_PATH", "That path leads outside the folder");
}

const hasNul =(b: Uint8Array) => { const end = Math.min(b.length, 8192); for (let i = 0; i < end; i++) if (b[i] === 0) return true; return false; };
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

export async function listRemote(ref: string, relPath: unknown): Promise<FsListResult> {
	const { scope, root } = scopeOf(ref);
	const dir = confineRemote(root, relPath);
	// GNU find: one pass for everything that is not a symlink; only symlinks (which need a realpath check) fork per entry.
	const script = [
		`root=$(cd -- ${shq(root)} 2>/dev/null && pwd -P) || exit 3`,
		`cd -- ${shq(dir.abs)} || exit 4`,
		`if find . -maxdepth 0 -printf '' >/dev/null 2>&1; then`,
		`find . -mindepth 1 -maxdepth 1 ! -type l -printf '%y00\\t%s\\t%P\\0' 2>/dev/null`,
		`for f in .[!.]* ..?* *; do`,
		`[ -L "$f" ] || continue`,
		`l=1; o=0`,
		`t=$(readlink -f -- "$f" 2>/dev/null); case "$t" in "$root"|"$root"/*) ;; *) o=1;; esac`,
		`if [ "$o" = 1 ]; then k=f; elif [ -d "$f" ]; then k=d; else k=f; fi`,
		`sz=0; if [ "$k" = f ] && [ "$o" = 0 ] && [ -f "$f" ]; then sz=$(wc -c < "$f" 2>/dev/null | tr -d ' '); fi`,
		`printf '%s%s%s\\t%s\\t%s\\0' "$k" "$l" "$o" "\${sz:-0}" "$f"`,
		`done`,
		`else`,
		`n=0`,
		`for f in .[!.]* ..?* *; do`,
		`{ [ -e "$f" ] || [ -L "$f" ]; } || continue`,
		`l=0; o=0`,
		`if [ -L "$f" ]; then l=1; t=$(readlink -f -- "$f" 2>/dev/null); case "$t" in "$root"|"$root"/*) ;; *) o=1;; esac; fi`,
		`if [ "$o" = 1 ]; then k=f; elif [ -d "$f" ]; then k=d; else k=f; fi`,
		`sz=0; if [ "$k" = f ] && [ "$o" = 0 ] && [ -f "$f" ]; then sz=$(wc -c < "$f" 2>/dev/null | tr -d ' '); fi`,
		`printf '%s%s%s\\t%s\\t%s\\0' "$k" "$l" "$o" "\${sz:-0}" "$f"`,
		`n=$((n+1)); [ $n -gt ${DESKTOP_LIMITS.fsListEntries + 5} ] && break`,
		`done`,
		`fi; exit 0`,
	].join("\n");
	let result;
	try { result = await scope.exec.run(script, { maxBytes: 8 * 1024 * 1024 }); } catch (e) { throw toDesktopError(e); }
	if (result.code !== 0) fail("UNREADABLE", "Cannot read the folder");
	const entries: FsEntry[] = [];
	for (const rec of result.stdout.toString("utf8").split("\0")) {
		if (!rec) continue;
		const [flags, size, ...name] = rec.split("\t");
		const n = name.join("\t");
		if (!n) continue;
		const isDir = flags[0] === "d";
		const entry: FsEntry = { name: n, path: join(dir.rel, n), dir: isDir, size: isDir ? 0 : Number(size) || 0 };
		if (flags[1] === "1") entry.link = true;
		if (flags[2] === "1") entry.outside = true;
		entries.push(entry);
	}
	entries.sort((a, b) => a.dir === b.dir ? collator.compare(a.name, b.name) : a.dir ? -1 : 1);
	const truncated = entries.length > DESKTOP_LIMITS.fsListEntries;
	return { root: ref, path: dir.rel, entries: truncated ? entries.slice(0, DESKTOP_LIMITS.fsListEntries) : entries, truncated };
}

export async function readRemote(ref: string, relPath: unknown): Promise<FsReadResult> {
	const { scope, root } = scopeOf(ref);
	const file = confineRemote(root, relPath);
	if (!file.rel) fail("NOT_A_FILE", "Not a file");
	let info;
	try { info = await scope.fs.stat(file.abs); } catch (e) { throw toDesktopError(e, "UNREADABLE"); }
	await assertInsideRoot(scope, root, file.abs);
	if (!info.isFile()) fail("NOT_A_FILE", "Not a file");
	const ext = file.rel.includes(".") ? file.rel.slice(file.rel.lastIndexOf(".")).toLowerCase() : "";
	const mime = IMAGE_MIME[ext];
	try {
		if (mime && info.size <= DESKTOP_LIMITS.fsImageBytes) {
			const buffer = await scope.fs.readRange(file.abs, 0, DESKTOP_LIMITS.fsImageBytes);
			return { path: file.rel, size: info.size, binary: true, text: "", truncated: false, preview: { mime, dataUrl: `data:${mime};base64,${buffer.toString("base64")}` } };
		}
		const buffer = await scope.fs.readRange(file.abs, 0, DESKTOP_LIMITS.fsReadBytes);
		if (hasNul(buffer)) return { path: file.rel, size: info.size, binary: true, text: "", truncated: false };
		const truncated = info.size > buffer.length;
		let text = new TextDecoder("utf-8").decode(buffer);
		if (truncated && text.endsWith("�")) text = text.slice(0, -1);
		return { path: file.rel, size: info.size, binary: false, text, truncated };
	} catch (e) { throw toDesktopError(e, "UNREADABLE"); }
}

export async function statRemote(ref: string, relPath: unknown): Promise<FsStat> {
	const { scope, root } = scopeOf(ref);
	const target = confineRemote(root, relPath);
	await assertInsideRoot(scope, root, target.abs);
	try {
		const info = await scope.fs.stat(target.abs);
		return { path: target.rel, dir: info.isDirectory(), size: info.isFile() ? info.size : 0, mtimeMs: info.mtimeMs };
	} catch (e) { throw toDesktopError(e, "UNREADABLE"); }
}

const searches = new Map<string, AbortController>();
export function cancelRemoteSearches(): void { for (const c of searches.values()) c.abort(); searches.clear(); }

/** Name or content search on the host (one find/grep call; cancel kills the local ssh child). */
export async function findRemote(ref: string, query: string, content: boolean, scopeName: string): Promise<FsFindResult> {
	searches.get(scopeName)?.abort();
	const controller = new AbortController();
	searches.set(scopeName, controller);
	const { scope, root } = scopeOf(ref);
	const prune = SKIP_DIRS.map((d) => `-name ${shq(d)}`).join(" -o ");
	const script = content
		? `cd -- ${shq(root)} || exit 1; grep -rIniF ${SKIP_DIRS.map((d) => `--exclude-dir=${shq(d)}`).join(" ")} -m 50 -- ${shq(query)} . 2>/dev/null | head -n ${DESKTOP_LIMITS.fsFindResults + 1}; exit 0`
		: `cd -- ${shq(root)} || exit 1; find . \\( ${prune} \\) -prune -o -type f -print 2>/dev/null | head -n ${DESKTOP_LIMITS.fsFindFiles}; exit 0`;
	const results: FsFindHit[] = [];
	let truncated = false;
	try {
		const r = await scope.exec.run(script, { signal: controller.signal, timeoutMs: DESKTOP_LIMITS.fsFindTimeoutMs, maxBytes: 8 * 1024 * 1024 });
		if (r.truncated) truncated = true;
		const needle = query.toLowerCase();
		for (const line of r.stdout.toString("utf8").split("\n")) {
			if (!line) continue;
			if (content) {
				const m = /^\.\/(.*?):(\d+):(.*)$/.exec(line);
				if (m) results.push({ path: m[1], line: Number(m[2]), text: m[3].slice(0, 300) });
			} else {
				const rel = line.replace(/^\.\//, "");
				if (rel.toLowerCase().includes(needle)) results.push({ path: rel });
			}
			if (results.length >= DESKTOP_LIMITS.fsFindResults) { truncated = true; break; }
		}
	} catch (e) {
		if (controller.signal.aborted) return { results: [], truncated: false };
		throw toDesktopError(e);
	} finally { if (searches.get(scopeName) === controller) searches.delete(scopeName); }
	if (controller.signal.aborted) return { results: [], truncated: false };
	if (!content) results.sort((a, b) => a.path.length - b.path.length || collator.compare(a.path, b.path));
	return { results, truncated };
}
