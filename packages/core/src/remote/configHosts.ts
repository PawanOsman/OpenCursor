/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ALIAS_RE } from "./hostStore";
import type { ConfigHostEntry } from "./types";

const MAX_FILES = 64;
const MAX_BYTES = 1_000_000;
const MAX_DEPTH = 5;

/** Split one ssh_config line into keyword + argument tokens (quotes, `=` separators, comments). */
export function tokenizeLine(line: string): { key: string; args: string[] } | undefined {
	const s = line.replace(/^\s+/, "");
	if (!s || s.startsWith("#")) return undefined;
	const m = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)?(.*)$/.exec(s);
	if (!m) return undefined;
	const key = m[1].toLowerCase();
	const rest = m[2];
	const args: string[] = [];
	let cur = "";
	let quoted = false;
	let has = false;
	for (let i = 0; i < rest.length; i++) {
		const ch = rest[i];
		if (ch === '"') { quoted = !quoted; has = true; continue; }
		if (!quoted && ch === "#") break;
		if (!quoted && /\s/.test(ch)) {
			if (has || cur) { args.push(cur); cur = ""; has = false; }
			continue;
		}
		cur += ch;
	}
	if (has || cur) args.push(cur);
	return { key, args };
}

function globToRegex(glob: string): RegExp {
	const esc = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/\\\\]*").replace(/\?/g, "[^/\\\\]");
	return new RegExp(`^${esc}$`);
}

function expandInclude(pattern: string, baseDir: string, home: string): string[] {
	let p = pattern.replace(/^~(?=[/\\]|$)/, home);
	if (!path.isAbsolute(p)) p = path.join(baseDir, p);
	if (!/[*?]/.test(path.basename(p)) && !/[*?]/.test(path.dirname(p))) return [p];
	const dir = path.dirname(p);
	if (/[*?]/.test(dir)) return []; // wildcards only in the file name
	const re = globToRegex(path.basename(p));
	try { return fs.readdirSync(dir).filter((n) => re.test(n)).sort().map((n) => path.join(dir, n)); } catch { return []; }
}

export interface ScanOptions { configPath?: string; home?: string; systemConfigPath?: string | null }

export function defaultConfigPath(home = os.homedir()): string { return path.join(home, ".ssh", "config"); }
export function defaultSystemConfigPath(): string {
	return process.platform === "win32" ? path.join(process.env.ProgramData || "C:\\ProgramData", "ssh", "ssh_config") : "/etc/ssh/ssh_config";
}

/** Concrete (non-wildcard, non-negated) `Host` aliases of the user's config, following `Include`. Read-only. */
export function scanConfigHosts(opts: ScanOptions = {}): ConfigHostEntry[] {
	const home = opts.home ?? os.homedir();
	const main = opts.configPath ?? defaultConfigPath(home);
	const out: ConfigHostEntry[] = [];
	const seen = new Set<string>();
	const visited = new Set<string>();
	let files = 0;

	const scan = (file: string, depth: number, system: boolean, baseDir: string) => {
		if (depth > MAX_DEPTH || files >= MAX_FILES) return;
		const key = path.resolve(file).toLowerCase();
		if (visited.has(key)) return;
		visited.add(key);
		let text: string;
		try {
			const st = fs.statSync(file);
			if (!st.isFile() || st.size > MAX_BYTES) return;
			text = fs.readFileSync(file, "utf8");
		} catch { return; }
		files++;
		const lines = text.split(/\r?\n/);
		for (let i = 0; i < lines.length; i++) {
			const tok = tokenizeLine(lines[i]);
			if (!tok) continue;
			if (tok.key === "host") {
				for (const pat of tok.args) {
					if (!pat || /[*?!]/.test(pat) || !ALIAS_RE.test(pat) || seen.has(pat)) continue; // unsupported characters (IPv6 literals, user@host) are skipped
					seen.add(pat);
					out.push({ alias: pat, sourceFile: file, line: i + 1, ...(system ? { system: true } : {}) });
				}
				continue;
			}
			if (tok.key === "include") {
				for (const arg of tok.args) {
					for (const f of expandInclude(arg, system ? baseDir : path.join(home, ".ssh"), home)) scan(f, depth + 1, system, baseDir);
				}
			}
		}
	};

	scan(main, 0, false, path.dirname(main));
	const sys = opts.systemConfigPath === undefined ? defaultSystemConfigPath() : opts.systemConfigPath;
	if (sys) scan(sys, 0, true, path.dirname(sys));
	return out;
}

/** Cheap stat-based signature used to invalidate caches when the config changes. */
export function configSignature(opts: ScanOptions = {}): string {
	const file = opts.configPath ?? defaultConfigPath(opts.home);
	try { const st = fs.statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return "none"; }
}
