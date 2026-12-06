/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { PassThrough, type Readable } from "node:stream";
import { shq } from "./quote";
import type { DirentLike, ExecResult, FsStatsLike, WorkspaceExec, WorkspaceFs } from "./types";

export const MAX_DIR_ENTRIES = 20_000;
const MAX_READ_BYTES = 64 * 1024 * 1024;

type Errno = "ENOENT" | "EACCES" | "EISDIR" | "ENOTDIR" | "EEXIST" | "ENOTEMPTY" | "EPERM" | "EIO";

export function errnoFrom(stderr: string, p: string, syscall: string): NodeJS.ErrnoException {
	const t = stderr || "";
	let code: Errno = "EIO";
	if (/No such file or directory|can't cd to|cannot cd to/i.test(t)) code = "ENOENT";
	else if (/Permission denied/i.test(t)) code = "EACCES";
	else if (/Is a directory/i.test(t)) code = "EISDIR";
	else if (/Not a directory/i.test(t)) code = "ENOTDIR";
	else if (/File exists/i.test(t)) code = "EEXIST";
	else if (/Directory not empty/i.test(t)) code = "ENOTEMPTY";
	else if (/Operation not permitted/i.test(t)) code = "EPERM";
	const msg = { ENOENT: "no such file or directory", EACCES: "permission denied", EISDIR: "illegal operation on a directory", ENOTDIR: "not a directory", EEXIST: "file already exists", ENOTEMPTY: "directory not empty", EPERM: "operation not permitted", EIO: t.trim().split("\n").pop() || "remote i/o error" }[code];
	const e: NodeJS.ErrnoException = new Error(`${code}: ${msg}, ${syscall} '${p}'`);
	e.code = code; e.syscall = syscall; e.path = p;
	return e;
}

/** Shell prefix that fails with a recognisable message when `p` is missing, a directory or unreadable. */
function readGuard(p: string): string {
	const q = shq(p);
	return `if [ ! -e ${q} ]; then echo "No such file or directory" >&2; exit 1; elif [ -d ${q} ]; then echo "Is a directory" >&2; exit 1; elif [ ! -r ${q} ]; then echo "Permission denied" >&2; exit 1; fi;`;
}

const S_IFMT = { file: 0o100000, dir: 0o040000, link: 0o120000, other: 0o020000 };

class RemoteStats implements FsStatsLike {
	constructor(readonly size: number, readonly mtimeMs: number, readonly mode: number, private readonly kind: "file" | "dir" | "link" | "other") {}
	isFile() { return this.kind === "file"; }
	isDirectory() { return this.kind === "dir"; }
	isSymbolicLink() { return this.kind === "link"; }
}
class RemoteDirent implements DirentLike {
	constructor(readonly name: string, private readonly t: string) {}
	isFile() { return this.t === "f"; }
	isDirectory() { return this.t === "d"; }
	isSymbolicLink() { return this.t === "l"; }
}

function kindOf(typeText: string): "file" | "dir" | "link" | "other" {
	const t = typeText.toLowerCase();
	if (t.includes("directory")) return "dir";
	if (t.includes("symbolic link")) return "link";
	if (t.includes("regular")) return "file";
	return "other";
}

export class RemoteFs implements WorkspaceFs {
	constructor(private readonly exec: WorkspaceExec) {}

	private async sh(script: string, p: string, syscall: string, o: { stdin?: string | Buffer; maxBytes?: number; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ExecResult> {
		const r = await this.exec.run(script, { ...o });
		if (r.code !== 0) throw errnoFrom(r.stderr.toString("utf8"), p, syscall);
		return r;
	}

	private statScript(p: string, follow: boolean): string {
		const L = follow ? "-L " : "";
		return `if stat -c %F / >/dev/null 2>&1; then stat ${L}-c '%F|%s|%Y|%a' -- ${shq(p)}; else stat ${L}-f '%HT|%z|%m|%Lp' ${shq(p)}; fi`;
	}

	private parseStat(out: string, p: string): FsStatsLike {
		const [type, size, mtime, perm] = out.trim().split("|");
		const kind = kindOf(type ?? "");
		const bits = kind === "dir" ? S_IFMT.dir : kind === "link" ? S_IFMT.link : kind === "file" ? S_IFMT.file : S_IFMT.other;
		const sz = Number(size);
		if (!Number.isFinite(sz)) throw errnoFrom("", p, "stat");
		return new RemoteStats(sz, Number(mtime) * 1000, bits | (parseInt(perm || "644", 8) & 0o7777), kind);
	}

	async stat(p: string) { return this.parseStat((await this.sh(this.statScript(p, true), p, "stat")).stdout.toString("utf8"), p); }
	async lstat(p: string) { return this.parseStat((await this.sh(this.statScript(p, false), p, "lstat")).stdout.toString("utf8"), p); }

	async readFile(p: string, o?: { encoding?: BufferEncoding | null; signal?: AbortSignal } | BufferEncoding): Promise<Buffer | string> {
		const opts = typeof o === "string" ? { encoding: o } : o ?? {};
		const r = await this.sh(`cat -- ${shq(p)}`, p, "open", { maxBytes: MAX_READ_BYTES, signal: opts.signal, timeoutMs: 120_000 });
		if (r.truncated) throw Object.assign(new Error(`File too large to read over SSH: ${p}`), { code: "EFBIG" });
		return opts.encoding ? r.stdout.toString(opts.encoding) : r.stdout;
	}

	async readRange(p: string, start: number, length: number, signal?: AbortSignal): Promise<Buffer> {
		// The pipeline's exit status is head's, so missing/unreadable files are checked up front.
		const r = await this.sh(`${readGuard(p)} tail -c +${Math.max(0, Math.floor(start)) + 1} -- ${shq(p)} | head -c ${Math.max(0, Math.floor(length))}`, p, "read", { signal, maxBytes: length + 1024 });
		return r.stdout;
	}

	async writeFile(p: string, data: string | Uint8Array, o: { mode?: number } = {}): Promise<void> {
		const mode = o.mode !== undefined ? (o.mode & 0o7777).toString(8) : "";
		// Writes through a symlink (like fs.writeFile), keeps mode/owner of an existing file, uses an unpredictable
		// temp name next to the target and falls back to writing in place when the directory is not writable.
		const script = [
			`p=${shq(p)}`,
			`if [ -L "$p" ]; then q=$(readlink -f -- "$p" 2>/dev/null) && [ -n "$q" ] && p=$q; fi`,
			`d=$(dirname -- "$p")`,
			`m=${mode ? shq(mode) : '""'}`,
			`if [ -z "$m" ] && [ -e "$p" ]; then m=$(stat -c %a -- "$p" 2>/dev/null || stat -f %Lp "$p" 2>/dev/null); fi`,
			`if [ ! -w "$d" ] && [ -e "$p" ]; then cat > "$p"; exit $?; fi`,
			`t=$(mktemp "$d/.oc-tmp.XXXXXX" 2>/dev/null) || t="$p.oc-tmp.$$"`,
			`if cat > "$t"; then`,
			`  if [ -z "$m" ]; then m=$(printf '%o' $((0666 & ~0$(umask)))); fi`,
			`  if [ -e "$p" ]; then chown --reference="$p" "$t" 2>/dev/null || true; fi`,
			`  chmod "$m" "$t" && mv -f -- "$t" "$p"`,
			`else rm -f -- "$t"; exit 1; fi`,
			`s=$?; [ $s -eq 0 ] || rm -f -- "$t"; exit $s`,
		].join("\n");
		await this.sh(script, p, "write", { stdin: typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data), timeoutMs: 120_000 });
	}

	async readdir(p: string, o?: { withFileTypes?: boolean }): Promise<string[] | DirentLike[]> {
		const script = `d=${shq(p)}; [ -d "$d" ] || { if [ -e "$d" ]; then echo "Not a directory" >&2; else echo "No such file or directory" >&2; fi; exit 1; }; cd -- "$d" || exit 1; n=0; for f in .[!.]* ..?* *; do { [ -e "$f" ] || [ -L "$f" ]; } || continue; if [ -L "$f" ]; then t=l; elif [ -d "$f" ]; then t=d; else t=f; fi; printf '%s\\t%s\\0' "$t" "$f"; n=$((n+1)); [ $n -ge ${MAX_DIR_ENTRIES} ] && break; done; exit 0`;
		const r = await this.sh(script, p, "scandir", { maxBytes: 8 * 1024 * 1024 });
		const entries: { t: string; name: string }[] = [];
		for (const rec of r.stdout.toString("utf8").split("\0")) {
			if (!rec) continue;
			const tab = rec.indexOf("\t");
			if (tab < 0) continue;
			entries.push({ t: rec.slice(0, tab), name: rec.slice(tab + 1) });
		}
		return o?.withFileTypes ? entries.map((e) => new RemoteDirent(e.name, e.t)) : entries.map((e) => e.name);
	}

	async mkdir(p: string, o: { recursive?: boolean } = {}): Promise<void> {
		await this.sh(`mkdir ${o.recursive ? "-p " : ""}-- ${shq(p)}`, p, "mkdir");
	}
	async rm(p: string, o: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
		const flags = `${o.recursive ? "r" : ""}${o.force ? "f" : ""}`;
		await this.sh(`rm ${flags ? "-" + flags + " " : ""}-- ${shq(p)}`, p, "rm");
	}
	async unlink(p: string): Promise<void> { await this.sh(`rm -- ${shq(p)}`, p, "unlink"); }
	async rename(a: string, b: string): Promise<void> { await this.sh(`mv -f -- ${shq(a)} ${shq(b)}`, a, "rename"); }
	async realpath(p: string): Promise<string> {
		const script = `p=${shq(p)}; test -e "$p" || test -L "$p" || { echo "No such file or directory" >&2; exit 1; }; if command -v realpath >/dev/null 2>&1; then realpath -- "$p"; elif readlink -f / >/dev/null 2>&1; then readlink -f -- "$p"; else cd -P -- "$p" 2>/dev/null && pwd -P || { d=$(cd -P -- "$(dirname -- "$p")" && pwd -P) && printf '%s/%s\\n' "$d" "$(basename -- "$p")"; }; fi`;
		const r = await this.sh(script, p, "realpath");
		return r.stdout.toString("utf8").replace(/\r?\n$/, "");
	}
	async access(p: string): Promise<void> { await this.sh(`test -e ${shq(p)} || test -L ${shq(p)} || { echo "No such file or directory" >&2; exit 1; }`, p, "access"); }
	async chmod(p: string, mode: number): Promise<void> { await this.sh(`chmod ${(mode & 0o7777).toString(8)} -- ${shq(p)}`, p, "chmod"); }

	createReadStream(p: string, o: { start?: number; end?: number; encoding?: BufferEncoding; signal?: AbortSignal } = {}): Readable {
		const out = new PassThrough();
		if (o.encoding) out.setEncoding(o.encoding);
		const start = o.start ?? 0;
		const len = o.end !== undefined ? o.end - start + 1 : undefined;
		const script = `${readGuard(p)} ${start > 0 ? `tail -c +${start + 1} -- ${shq(p)}` : `cat -- ${shq(p)}`}${len !== undefined ? ` | head -c ${len}` : ""}`;
		// Stream through spawn() so big files do not buffer in memory.
		const child = this.exec.spawn(script, { cwd: "/", login: false });
		child.stdout!.pipe(out, { end: false });
		let err = "";
		child.stderr!.on("data", (d: Buffer) => { if (err.length < 4096) err += d.toString("utf8"); });
		child.once("close", (code) => { if (code && code !== 0) out.destroy(errnoFrom(err, p, "open")); else out.end(); });
		const kill = () => { try { child.kill(); } catch { /* done */ } };
		out.once("close", kill);
		o.signal?.addEventListener("abort", () => { kill(); out.destroy(Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" })); }, { once: true });
		return out;
	}
}
