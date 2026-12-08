/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Per-action-type approval policy for agent tools.
 *
 * Each action type has a mode plus allow/deny pattern lists:
 *   - "allow"  → run without asking
 *   - "ask"    → prompt the user every time
 *   - "review" → auto-review: allow when it looks safe, ask when risky
 *   - "deny"   → always block
 * Deny list beats allow list beats mode.
 */

// Scope-aware path: posix semantics for a remote (SSH) workspace, node's own path otherwise.
import { path as nodePath } from "../remote/scopedFs";
import { currentRemote } from "../remote/scope";
import { realpathSync as fsRealpathSync } from "fs";
import { planRelativePath } from "../shared/planPath";
import { describeComputerAction } from "../shared/computerPresentation";
import { COMPUTER_OBSERVE_ACTIONS } from "./computer/types";
import { BROWSER_OBSERVE_ACTIONS } from "./browser/types";
import { getBrowserHost } from "./browser/registry";
import { normalizePathInput, toWorkspacePath } from "../context/workspaceUtils";
import { opencursorHome, userContentDir } from "../dataHome";

// `.native` resolves through the OS (so an NTFS stream spelling like `.git::$INDEX_ALLOCATION` is not kept); fall back where it is missing.
const realpathSync = (p: string): string => (fsRealpathSync.native ?? fsRealpathSync)(p);

export type ApprovalMode ="allow" | "ask" | "review" | "deny";

export interface ApprovalRule {
	mode: ApprovalMode;
	/** Patterns that always allow (command prefix/wildcard, or path glob). */
	allowlist: string[];
	/** Patterns that always deny. */
	denylist: string[];
}

export type ApprovalActionType = "shell" | "edits" | "delete" | "mcp" | "web" | "outside" | "computer" | "conversation";

export type ApprovalPolicy = Record<ApprovalActionType, ApprovalRule>;

const rule = (mode: ApprovalMode): ApprovalRule => ({ mode, allowlist: [], denylist: [] });

/** Safe defaults: everything prompts until the user loosens it. */
export const DEFAULT_APPROVAL: ApprovalPolicy = {
	shell: rule("ask"),
	edits: rule("ask"),
	delete: rule("ask"),
	mcp: rule("ask"),
	web: rule("ask"),
	outside: rule("ask"),
	computer: rule("ask"),
	// SendConversationMessage: another conversation acts with ITS permissions, so this asks unless the session is on Full access.
	conversation: rule("ask"),
};

/** Map a tool name to its approval action type (undefined = ungated). */
export function actionTypeFor(toolName: string): ApprovalActionType | undefined {
	if (toolName === "Shell" || toolName === "RunChecks" || toolName === "WriteStdin") return "shell";
	if (toolName === "Delete") return "delete";
	if (toolName === "StrReplace" || toolName === "Write" || toolName === "EditNotebook" || toolName === "WritePlan") return "edits";
	if (toolName === "WebSearch" || toolName === "WebFetch" || toolName.startsWith("Browser")) return "web";
	if (toolName === "Computer") return "computer";
	if (toolName === "SendConversationMessage") return "conversation";
	if (toolName === "CallMcpTool" || toolName === "FetchMcpResource" || toolName.startsWith("mcp__")) return "mcp";
	return undefined;
}

/** Path-bearing inputs by tool. Every filesystem traversal must use this map. */
const PATH_INPUTS: Record<string, string[]> = {
	// Browser: files uploaded to a page and the PDF output path.
	Browser: ["paths", "path"],
	Read: ["path"],
	ListDir: ["path"],
	Glob: ["target_directory"],
	Grep: ["path"],
	SemanticSearch: ["target_directories"],
	StrReplace: ["path"],
	Write: ["path"],
	Delete: ["path"],
	EditNotebook: ["target_notebook"],
	Shell: ["working_directory"],
	RunChecks: ["working_directory"],
	GoToDefinition: ["path"],
	FindReferences: ["path"],
	RenamePreview: ["path"],
	FetchMcpResource: ["downloadPath"],
	ReadLints: ["paths"],
	Rg: ["working_directory"],
};

// ripgrep flags whose value is the next argv entry (exact spellings only:
// misclassifying a boolean flag here would hide the following path).
const RG_VALUE_SHORT = new Set(["A", "B", "C", "d", "E", "e", "f", "g", "j", "M", "m", "r", "T", "t"]);
const RG_VALUE_LONG = new Set(["--after-context", "--before-context", "--context", "--regexp", "--file", "--glob", "--iglob", "--threads", "--max-count", "--max-columns", "--max-depth", "--max-filesize", "--type", "--type-not", "--type-add", "--type-clear", "--encoding", "--ignore-file", "--path-separator", "--colors", "--color", "--sort", "--sortr", "--context-separator", "--field-context-separator", "--field-match-separator", "--dfa-size-limit", "--regex-size-limit", "--engine", "--replace", "--pre", "--pre-glob", "--hostname-bin", "--hyperlink-format", "--generate"]);
const RG_FILE_FLAGS = new Set(["--file", "--ignore-file", "f"]);

/** Filesystem operands of an Rg argv: PATH operands plus pattern/ignore files. */
export function rgPathOperands(rawArgs: unknown): string[] {
	const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
	if (args[0] === "rg" || /(^|[\\/])rg(\.exe)?$/i.test(args[0] ?? "")) args.shift();
	const positional: string[] = [];
	const files: string[] = [];
	let explicitPattern = false;
	let listFiles = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--") { positional.push(...args.slice(i + 1)); break; }
		if (a.startsWith("--")) {
			const eq = a.indexOf("=");
			const flag = eq >= 0 ? a.slice(0, eq) : a;
			if (flag === "--files") listFiles = true;
			if (flag === "--regexp" || flag === "--file") explicitPattern = true;
			if (!RG_VALUE_LONG.has(flag)) continue;
			const value = eq >= 0 ? a.slice(eq + 1) : args[++i];
			if (RG_FILE_FLAGS.has(flag) && value != null) files.push(value);
			continue;
		}
		if (a.startsWith("-") && a.length > 1) {
			for (let j = 1; j < a.length; j++) {
				const ch = a[j];
				if (!RG_VALUE_SHORT.has(ch)) continue;
				if (ch === "e" || ch === "f") explicitPattern = true;
				const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
				if (RG_FILE_FLAGS.has(ch) && value != null) files.push(value);
				break;
			}
			continue;
		}
		positional.push(a);
	}
	return [...files, ...(explicitPattern || listFiles ? positional : positional.slice(1))];
}

const remoteRealCache = new WeakMap<object, Map<string, string>>();

async function remoteRealpath(scope: NonNullable<ReturnType<typeof currentRemote>>, abs: string): Promise<string> {
	let current = abs;
	const suffix: string[] = [];
	for (;;) {
		try { return nodePath.join(await scope.fs.realpath(current), ...suffix.reverse()); }
		catch (error: any) {
			if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return abs;
			const parent = nodePath.dirname(current);
			if (parent === current) return abs;
			suffix.push(nodePath.basename(current));
			current = parent;
		}
	}
}

/**
 * Remote runs: resolve the workspace root and every path argument of a call on the host (symlinks, nearest existing
 * parent for new files) so the synchronous `isOutsideWorkspace` classifies a link that leaves the folder as "outside".
 * Call (and await) before evaluating the approval policy. No-op for local runs.
 */
export async function primeRemotePaths(toolName: string, input: any, root?: string): Promise<void> {
	const scope = currentRemote();
	if (!scope || !root) return;
	let cache = remoteRealCache.get(scope);
	if (!cache) { cache = new Map(); remoteRealCache.set(scope, cache); }
	const wanted = new Set<string>([nodePath.resolve(root)]);
	for (const p of pathsForCall(toolName, input, root).slice(0, 12)) {
		if (p) wanted.add(nodePath.resolve(root, normalizePathInput(p)));
	}
	await Promise.all([...wanted].map(async (abs) => { cache!.set(abs, await remoteRealpath(scope, abs)); }));
}

/** UNC and device-namespace paths: resolving them touches the network, so they are judged without filesystem access. */
function isNetworkPath(p: string): boolean {
	return /^[\\/]{2}[^\\/?.]/.test(p) || /^[\\/]{2}[?.][\\/]UNC[\\/]/i.test(p);
}

/** Resolve existing parents too, so a new file under a symlink is checked correctly. */
export function canonicalPath(input: string): string {
	// Never let a realpath call reach out to a network share before the user was asked.
	if (!currentRemote() && isNetworkPath(input)) return nodePath.resolve(input);
	// Remote paths are compared in posix form. Symlinks on the host are resolved ahead of time by
	// `primeRemotePaths` (async) and looked up here; a path that was never primed is compared lexically.
	const remote = currentRemote();
	if (remote) {
		const resolved = nodePath.resolve(input);
		return remoteRealCache.get(remote)?.get(resolved) ?? resolved;
	}
	let current = nodePath.resolve(input);
	const suffix: string[] = [];
	for (;;) {
		try { return nodePath.join(realpathSync(current), ...suffix.reverse()); }
		catch (error: any) {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
			const parent = nodePath.dirname(current);
			if (parent === current) return nodePath.resolve(input);
			suffix.push(nodePath.basename(current));
			current = parent;
		}
	}
}

/** True when a file path lands outside the workspace root. */
export function isOutsideWorkspace(path: string, root: string | undefined): boolean {
	if (!root || !path) return false;
	const candidate = normalizePathInput(path);
	if (!currentRemote() && isNetworkPath(candidate)) {
		// Judged lexically: a network path is outside unless it sits under the (also lexical) root.
		const rel = nodePath.relative(nodePath.resolve(root), nodePath.resolve(root, candidate));
		return rel === ".." || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel);
	}
	const resolvedRoot = canonicalPath(root);
	const resolvedPath = canonicalPath(nodePath.resolve(root, candidate));
	const relative = nodePath.relative(resolvedRoot, resolvedPath);
	return relative === ".." || relative.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(relative);
}

function pathsForCall(toolName: string, input: any, root?: string): string[] {
	if (toolName === "WritePlan") return [nodePath.join(root ?? ".", planRelativePath(input?.title))];
	const paths = (PATH_INPUTS[toolName] ?? []).flatMap((key) => {
		const value = input?.[key];
		return Array.isArray(value) ? value.map(String) : value == null || value === "" ? [] : [String(value)];
	});
	// A Browser batch carries its own upload/output paths per step.
	if (toolName === "Browser" && input?.action === "batch" && Array.isArray(input.steps)) {
		for (const step of input.steps) {
			if (!step || typeof step !== "object") continue;
			for (const key of PATH_INPUTS.Browser) {
				const value = (step as any)[key];
				if (Array.isArray(value)) paths.push(...value.map(String));
				else if (value != null && value !== "") paths.push(String(value));
			}
		}
	}
	if (toolName === "Rg") {
		// Operands resolve against the search's working directory.
		const cwd = input?.working_directory ? normalizePathInput(String(input.working_directory)) : "";
		for (const operand of rgPathOperands(input?.args)) {
			const p = normalizePathInput(operand);
			paths.push(nodePath.isAbsolute(p) || !cwd ? p : nodePath.join(cwd, p));
		}
	}
	return root ? paths.map((item) => toWorkspacePath(item, root)) : paths;
}

/** Every applicable action and location policy must allow a call. */
export function actionTypesForCall(toolName: string, input: any, root?: string): ApprovalActionType[] {
	if (toolName === "WriteStdin" && !input?.chars) return [];
	// Looking at the screen never raises a per-action card; input actions do.
	if (toolName === "Computer" && typeof input?.action === "string" && (COMPUTER_OBSERVE_ACTIONS as readonly string[]).includes(input.action)) return [];
	// A batch only looks when every step only looks.
	if (toolName === "Computer" && input?.action === "batch" && Array.isArray(input.actions) && input.actions.length > 0
		&& input.actions.every((step: any) => typeof step?.action === "string" && (COMPUTER_OBSERVE_ACTIONS as readonly string[]).includes(step.action))) return [];
	// Reading a page (snapshot, screenshot, console...) never raises a card; acting on it does.
	// Exception: reading from (or switching onto) a tab the user opened and may be signed in to is a web action.
	// A batch only looks when every step only looks.
	const browserObserve = (step: any) => typeof step?.action === "string" && (BROWSER_OBSERVE_ACTIONS as readonly string[]).includes(step.action);
	if (toolName === "Browser" && (browserObserve(input) || (input?.action === "batch" && Array.isArray(input.steps) && input.steps.length > 0 && input.steps.every(browserObserve))) && !touchesUserTab(input)) return [];
	const action = actionTypeFor(toolName);
	const types: ApprovalActionType[] = action ? [action] : [];
	if (toolName === "FetchMcpResource" && input?.downloadPath) types.push("edits");
	if (pathsForCall(toolName, input, root).some((path) => isOutsideWorkspace(path, root))) types.push("outside");
	return types;
}

/** Primary UI label. Evaluation always checks all applicable policies. */
export function actionTypeForCall(toolName: string, input: any, root?: string): ApprovalActionType | undefined {
	const types = actionTypesForCall(toolName, input, root);
	return types.includes("outside") ? "outside" : types[0];
}

/** Any action (even an observe one) that reads from, or moves the agent onto, a tab the user opened and may be signed in to. */
function touchesUserTab(input: any): boolean {
	if (input?.action === "batch" && Array.isArray(input?.steps)) return input.steps.some((step: any) => touchesUserTab({ ...step, tab: step?.tab ?? input?.tab }));
	try { return !!getBrowserHost()?.targetOf("", input ?? {}).userTab; } catch { return false; }
}
/** Acting beyond plain page use (run script, touch cookies or uploads, download, write a file); "review" mode asks for these. */
function browserRiskyAction(input: any): boolean {
	const a = input?.action;
	if (a === "batch" && Array.isArray(input?.steps)) return input.steps.some((step: any) => browserRiskyAction(step));
	if (a === "evaluate" || a === "downloads" || a === "pdf" || a === "storage" || a === "upload_file") return true;
	return a === "cookies";
}

/** The URL(s) a Browser call touches: its own url argument(s), else the origin of the tab it targets. */
function browserSubject(input: any): string {
	let subject = "";
	try {
		const target = getBrowserHost()?.targetOf("", input ?? {});
		subject = target?.urls?.length ? target.urls.join(" ") : target?.url ?? target?.origin ?? "";
	} catch { /* fall through */ }
	if (!subject && typeof input?.url === "string") subject = input.url;
	// A fragment makes "review" mode ask (see looksRisky); it never changes the host.
	if (browserRiskyAction(input) && !/#/.test(subject)) subject = (subject || "about:blank") + "#browser-" + String(input.action);
	return subject;
}

/** The string a rule's patterns match against, per action type. */
export function subjectFor(type: ApprovalActionType, toolName: string, input: any): string {
	switch (type) {
		case "shell": return String(toolName === "WriteStdin" ? input?.chars ?? "" : input?.command ?? "");
		case "edits":
		case "delete": return toolName === "WritePlan" ? planRelativePath(input?.title) : String(input?.path ?? input?.target_notebook ?? input?.downloadPath ?? "");
		case "outside": return pathsForCall(toolName, input).join(", ");
		case "web": return toolName === "Browser" ? browserSubject(input) : String(input?.url ?? input?.search_term ?? input?.query ?? "");
		case "mcp": return toolName;
		case "computer": return describeComputerAction(input);
		case "conversation": return `conversation ${String(input?.conversation_id ?? "")}: ${String(input?.message ?? "")}`;
	}
}

/** Windows runs commands through `powershell.exe -Command`; read at call time. */
const isWindowsShell = () => process.platform === "win32" && !currentRemote();

// Words after which `(`/`{` still opens a group at command position.
const GROUP_PREFIX = /^(?:!|time|then|do|else|elif|if|while|until)$/;

/** PowerShell reads U+2018/2019/201A/201B as single quotes and U+201C/201D/201E as double quotes; POSIX shells read them as text. */
const TYPOGRAPHIC_QUOTES = /[‘’‚‛“”„]/;
const psQuotes = (command: string): string => command.replace(/[‘’‚‛]/g, "'").replace(/[“”„]/g, '"');

interface ShellSplit { parts: string[]; balanced: boolean }

/**
 * One lexing pass. POSIX: `\` escapes, backtick is substitution. PowerShell:
 * backtick escapes, `\` is literal. `(`/`{` group only at command position or
 * after `$`, `<`, `>` (PowerShell also `@`); inside an argument they're literal.
 */
function splitShell(command: string, ps: boolean): ShellSplit {
	if (ps) command = psQuotes(command);
	const out: string[] = [];
	const bodies: string[] = [];
	let buf = "";
	let quote: '"' | "'" | "`" | null = null;
	let depth = 0;
	let groupStart = -1;
	let balanced = true;
	const escape = ps ? "`" : "\\";
	const push = () => {
		const s = buf.trim();
		if (s) out.push(s);
		buf = "";
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		const next = command[i + 1];
		if (c === escape && quote !== "'" && next !== undefined) {
			buf += c + next;
			i++;
			continue;
		}
		if (quote) {
			buf += c;
			if (c === quote) quote = null;
			continue;
		}
		if (c === '"' || c === "'" || (!ps && c === "`")) {
			quote = c;
			buf += c;
			continue;
		}
		if (c === "(" || c === "{") {
			const prev = command[i - 1];
			const lead = buf.trim();
			const commandPos = !lead || GROUP_PREFIX.test(lead.split(/\s+/).pop() ?? "") && /\s$/.test(buf);
			if (depth > 0 || commandPos || prev === "$" || prev === "<" || prev === ">" || (ps && prev === "@")) {
				// Command-position groups run their body: check it as commands too.
				if (depth === 0 && commandPos) groupStart = buf.length + 1;
				depth++;
			}
			buf += c;
			continue;
		}
		if ((c === ")" || c === "}") && depth > 0) {
			if (--depth === 0 && groupStart >= 0) {
				bodies.push(buf.slice(groupStart));
				groupStart = -1;
			}
			buf += c;
			continue;
		}
		if (depth === 0) {
			if (c === "\n" || c === "\r" || c === ";") {
				push();
				continue;
			}
			if ((c === "&" || c === "|") && next === c) {
				push();
				i++;
				continue;
			}
			if (c === "|") {
				push();
				continue;
			}
			if (c === "&" && command[i - 1] !== ">" && next !== ">") {
				push();
				continue;
			}
		}
		buf += c;
	}
	push();
	if (quote || depth > 0) balanced = false;
	// A sub-shell body still has to be checked: unwrap one level and re-split.
	const parts: string[] = [];
	for (const part of out) {
		const m = /^[$@&]?\s*[({]\s*([\s\S]*?)\s*[)}]\s*$/.exec(part);
		if (m && m[1].trim()) {
			const inner = splitShell(m[1], ps);
			parts.push(...inner.parts);
			balanced &&= inner.balanced;
		} else parts.push(part);
	}
	for (const body of bodies) {
		const inner = splitShell(body, ps);
		for (const p of inner.parts) if (!parts.includes(p)) parts.push(p);
		balanced &&= inner.balanced;
	}
	return { parts, balanced };
}

/** Both readings on Windows (PowerShell host, bash in containers); strictest wins. */
function splitAll(command: string): ShellSplit {
	const posix = splitShell(command, false);
	if (!isWindowsShell()) return posix;
	const ps = splitShell(command, true);
	return { parts: [...new Set([...posix.parts, ...ps.parts])], balanced: posix.balanced && ps.balanced };
}

/**
 * Split a shell command line into the individual commands it will run.
 * `git add -A; git commit -m "x"` must be checked as two commands — otherwise a
 * deny rule on `git commit` is bypassed by chaining it behind another command.
 * Quoted sections are ignored so separators inside strings don't split.
 */
export function splitShellCommands(command: string): string[] {
	return splitAll(command).parts;
}

/** False when quotes or groups are left open: the split can't be trusted. */
export function shellCommandBalanced(command: string): boolean {
	return splitAll(command).balanced;
}

/** Inspect visible substitutions without executing source or claiming a shell sandbox. */
function scanSubstitutions(command: string, ps: boolean, depth = 0): { commands: string[]; dynamic: boolean } {
	if (depth > 16) return { commands: [], dynamic: true };
	if (ps) command = psQuotes(command);
	const commands: string[] = [];
	let dynamic = splitShell(command, ps).parts.some((part) => /^(?:(?:eval|exec|source|\.|(?:ba|z|k|c)?sh|pwsh|powershell|cmd|if|for|while|until|case|select)\s|(?:function\s+)?[\w-]+\s*\(\)\s*\{)/i.test(part));
	// `{rm,-rf,x}` at command position is brace expansion into a command.
	if (!ps && /(?:^|[;&|\n(]\s*)\{[^\s{}]*,/.test(command)) dynamic = true;
	let quote: "'" | '"' | undefined;
	const escape = ps ? "`" : "\\";
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote === "'") { if (c === "'") quote = undefined; continue; }
		if (c === escape) { i++; continue; }
		if (c === "'" && !quote) { quote = "'"; continue; }
		if (c === '"') { quote = quote === '"' ? undefined : '"'; continue; }
		const parenthesized = (c === "$" || c === "<" || c === ">" || (ps && c === "@")) && command[i + 1] === "(";
		if (c === "$" || parenthesized || (!ps && c === "`")) dynamic = true;
		if (!parenthesized && (ps || c !== "`")) continue;
		const start = i + (parenthesized ? 2 : 1);
		let balance = 1;
		let innerQuote: "'" | '"' | undefined;
		let end = start;
		for (; end < command.length; end++) {
			const ch = command[end];
			if (ch === escape && innerQuote !== "'") { end++; continue; }
			if (innerQuote) { if (ch === innerQuote) innerQuote = undefined; continue; }
			if (ch === "'" || ch === '"') { innerQuote = ch; continue; }
			if (!parenthesized && ch === "`") break;
			if (parenthesized && ch === "(") balance++;
			if (parenthesized && ch === ")" && --balance === 0) break;
		}
		const body = command.slice(start, end);
		commands.push(...splitShell(body, ps).parts);
		const nested = scanSubstitutions(body, ps, depth + 1);
		commands.push(...nested.commands);
		i = end;
	}
	return { commands, dynamic };
}

function shellSubstitutions(command: string): { commands: string[]; dynamic: boolean } {
	const posix = scanSubstitutions(command, false);
	if (!isWindowsShell()) return posix;
	const ps = scanSubstitutions(command, true);
	return { commands: [...new Set([...posix.commands, ...ps.commands])], dynamic: posix.dynamic || ps.dynamic };
}

/**
 * Unquoted redirection or a raw socket path: a prefix allow rule for the
 * command can't vouch for what gets read or written. fd duplication (`2>&1`)
 * and discards (`>/dev/null`, `$null`, `NUL`) are fine.
 */
export function hasShellRedirect(part: string): boolean {
	if (/\/dev\/(?:tcp|udp)\//i.test(part)) return true;
	let quote: string | undefined;
	for (let i = 0; i < part.length; i++) {
		const c = part[i];
		// No escape handling: `\` is literal in PowerShell, so stay conservative.
		if (quote) { if (c === quote) quote = undefined; continue; }
		if (c === '"' || c === "'") { quote = c; continue; }
		if (c !== ">" && c !== "<") continue;
		let j = i + 1;
		while (part[j] === c) j++;
		if (part[j] === "&") {
			const dup = /^&(?:\d+|-)(?=$|[\s;|&)])/.exec(part.slice(j));
			if (dup) { i = j + dup[0].length - 1; continue; }
			return true;
		}
		const target = /^\s*(\S+)/.exec(part.slice(j))?.[1] ?? "";
		if (c === ">" && /^(?:\/dev\/null|\$null|nul)$/i.test(target)) { i = j; continue; }
		return true;
	}
	return false;
}

const escapeRx = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/**
 * URL rule: exact origin (scheme+host+port; `*` stays inside the host) plus a
 * path prefix on a `/` boundary, so `https://github.com` never covers
 * `https://github.com.evil.io` or `https://github.com@evil.io`.
 */
function matchWebPattern(p: string, subject: string): boolean {
	let url: URL;
	try { url = new URL(subject); } catch { return false; }
	if (url.username || url.password) return false;
	const m = /^(https?:\/\/[^/?#]*)([\s\S]*)$/i.exec(p);
	if (!m) return false;
	const [, originPart, rest] = m;
	if (originPart.includes("*")) {
		const rx = escapeRx(originPart.toLowerCase()).replace(/\*+/g, "[a-z0-9.:-]*");
		if (!new RegExp(`^${rx}$`).test(url.origin.toLowerCase())) return false;
	} else {
		try { if (new URL(originPart).origin.toLowerCase() !== url.origin.toLowerCase()) return false; }
		catch { return false; }
	}
	const path = url.pathname + url.search + url.hash;
	if (!rest || rest === "/") return true;
	if (rest.includes("*")) return new RegExp(`^${escapeRx(rest).replace(/\*+/g, ".*")}$`, "i").test(path);
	const pl = rest.toLowerCase();
	const sl = path.toLowerCase();
	if (pl.endsWith("/")) return sl.startsWith(pl);
	return sl === pl || sl.startsWith(pl + "/") || sl.startsWith(pl + "?") || sl.startsWith(pl + "#");
}

/**
 * Wildcard pattern match. `prefixOk` distinguishes command-like subjects
 * (shell/mcp/web: `*` = any chars, exact/word-prefix match) from path-like ones
 * (edits/delete: glob semantics with `*` vs `**` + basename fallback).
 * URL patterns use origin + path-boundary rules; MCP needs `*` to go beyond exact.
 */
export function matchPattern(pattern: string, subject: string, prefixOk: boolean, type?: ApprovalActionType): boolean {
	const p = pattern.trim();
	if (!p) return false;
	if (prefixOk && type !== "mcp" && type !== "shell" && /^https?:\/\//i.test(p)) return matchWebPattern(p, subject.trim());
	const s = subject.replace(/\\/g, "/");
	if (p.includes("*")) {
		const esc = escapeRx(p);
		if (prefixOk) {
			// Command-like: `*` crosses everything (slashes included).
			const re = new RegExp(`^(?:${esc.replace(/\*+/g, ".*")})$`, "i");
			return re.test(s);
		}
		// Path-like: `**` crosses dirs, `*` stays within a segment.
		const rx = esc.replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
		// Also try matching the basename so "*.md" works without "**/".
		const base = s.split("/").pop() ?? s;
		const re = new RegExp(`^(?:${rx})$`, "i");
		if (re.test(s) || re.test(base)) return true;
		// `dir/**` should also allow the directory itself (ListDir on that folder).
		if (p.endsWith("/**")) {
			const dir = p.slice(0, -3).replace(/\\/g, "/").toLowerCase();
			const sl = s.toLowerCase();
			if (dir && (sl === dir || sl.startsWith(dir + "/"))) return true;
		}
		return false;
	}
	const pl = p.toLowerCase();
	const sl = s.toLowerCase();
	if (type === "mcp") return sl === pl;
	return prefixOk ? sl === pl || sl.startsWith(pl + " ") || sl.startsWith(pl + "\t") : sl === pl || sl.endsWith("/" + pl);
}

// Risky-looking subjects for "review" mode. ponytail: heuristic regexes; swap for
// an LLM judge (autoJudgeModel) if pattern coverage proves too coarse.
const RISKY_SHELL = /(\brm\s+-\w*[rf]|\brmdir\b|\bdel\s+\/|\bformat\b|\bmkfs|\bdd\s+if=|\bshutdown\b|\breboot\b|\bsudo\b|\bchmod\s+777|\bchown\b|\bgit\s+push\s+--force|\bgit\s+reset\s+--hard|\bgit\s+clean|\bnpm\s+publish|\bcurl[^|]*\|\s*(ba)?sh|\bwget[^|]*\|\s*(ba)?sh|Remove-Item.*-Recurse|Stop-Computer|Restart-Computer|\breg\s+delete|\btaskkill|\b(?:node|deno|bun)\s+(?:-e|--eval|-p|--print)\b|\bpython[\d.]*\s+-c\b|\b(?:perl|ruby)\s+-e\b|(?:^|[\s;&|(])(?:ba|z|k)?sh\s+-c\b|\b(?:pwsh|powershell)(?:\.exe)?\b|\bRemove-Item\b|\bInvoke-Expression\b|\biex\b|\b(?:Invoke-WebRequest|iwr|irm|Invoke-RestMethod)\b|\bStart-Process\b|\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|i|exec|dlx)\b|\bnpx\b|\bpip[\d.]*\s+install\b|\bgit\s+config\b|\bchmod\s+\+x\b)/i;
// HTTP clients sending local data out (curl/wget flags are case-sensitive).
const RISKY_UPLOAD = /\bcurl\b[^|;&\n]*\s(?:-[a-zA-Z]*[dFT]|--data[\w-]*|--form[\w-]*|--upload-file|--json)|\bwget\b[^|;&\n]*\s--(?:post|body)-(?:data|file)\b/;
const RISKY_PS_UPLOAD = /\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^|;&\n]*\s-(?:Body|InFile)\b/i;
const RISKY_PATH = /(^|[\\/])(\.env[^\\/]*|[^\\/]*\.(pem|key|pfx|p12)|id_(rsa|dsa|ecdsa|ed25519)[^\\/]*|credentials[^\\/]*|secrets?[^\\/]*)$|(^|[\\/])(\.git|\.vscode|\.github|\.cursor|\.claude|\.opencursor|\.husky|\.devcontainer)([\\/]|$)|(^|[\\/])(\.gitattributes|\.gitmodules|\.npmrc|\.yarnrc(\.yml)?|\.mcp\.json|\.bashrc|\.zshrc|\.profile|\.bash_profile)$|(^|[\\/])[^\\/]*\.code-workspace$/i;

/** Files whose content is executed or trusted by git, the editor or OpenCursor itself. Edits always ask unless the user allow-listed the exact path. */
const PROTECTED_EDIT = /(^|[\\/])(\.git|\.vscode|\.cursor[\\/]hooks(?:\.json)?|\.claude[\\/]hooks|\.claude[\\/]settings(\.local)?\.json|\.opencursor|\.husky|\.devcontainer)([\\/]|$)|(^|[\\/])(\.gitattributes|\.gitmodules|\.mcp\.json)$|(^|[\\/])[^\\/]*\.code-workspace$/i;

/**
 * Other spellings NTFS resolves to the same entry: an alternate data stream (`.git::$INDEX_ALLOCATION`), trailing dots or
 * spaces (`.git.`) and 8.3 short names (`GITHUB~1`). A regex over the literal text cannot see through them,
 * so they are treated as protected whatever they name.
 */
function ntfsAliased(p: string): boolean {
	const segments = p.replace(/^[\\/]{2}[?.][\\/]/, "").replace(/^[A-Za-z]:/, "").split(/[\\/]/);
	return segments.some((seg) => seg !== "." && seg !== ".." && (seg.includes(":") || /[. ]$/.test(seg) || /^[^~.]{1,6}~\d+(?:\.[^.]*)?$/.test(seg)));
}

/** The path with stream suffixes and trailing dots/spaces removed per segment, as NTFS would resolve it. */
function ntfsView(p: string): string {
	return p.replace(/^[\\/]{2}[?.][\\/]/, "").split(/([\\/])/).map((seg, i) => (i === 0 && /^[A-Za-z]:/.test(seg) ? seg : seg === "." || seg === ".." ? seg : seg.replace(/:.*$/, "").replace(/[. ]+$/, ""))).join("");
}

const matchesPath = (re: RegExp, p: string): boolean => re.test(p) || ntfsAliased(p) || re.test(ntfsView(p));

let mcpReadOnly: ((toolName: string) => boolean) | undefined;
let mcpTrusted: ((toolName: string) => boolean) | undefined;
/** Lets the MCP layer report `readOnlyHint` tools for review mode. The hint is the server's own claim, so it only counts for trusted servers (see `setMcpTrustedResolver`). */
export function setMcpReadOnlyResolver(resolver: ((toolName: string) => boolean) | undefined): void {
	mcpReadOnly = resolver;
}
/** Reports whether the user explicitly marked the server behind a tool as trusted to auto-run. Without it, review mode asks for every MCP call. */
export function setMcpTrustedResolver(resolver: ((toolName: string) => boolean) | undefined): void {
	mcpTrusted = resolver;
}

/** Hosts that are not on the public internet, judged by the literal name only (no DNS lookup). */
function isPrivateHostLiteral(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!h) return false;
	if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
	if (v4) {
		const a = Number(v4[1]), b = Number(v4[2]);
		return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
	}
	if (h.includes(":")) return h === "::1" || h === "::" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || h.startsWith("::ffff:");
	return false;
}

function looksRisky(type: ApprovalActionType, subject: string): boolean {
	if (type === "shell") return QUOTE_GADGET.test(subject) || RISKY_SHELL.test(subject) || RISKY_UPLOAD.test(subject) || RISKY_PS_UPLOAD.test(subject);
	if (type === "edits" || type === "delete") return type === "delete" || matchesPath(RISKY_PATH, subject);
	if (type === "computer") return true; // observe-only actions never reach the policy
	if (type === "conversation") return true; // another conversation acts with its own permissions
	if (type === "outside") return true; // outside-workspace access is always worth asking about in review mode
	if (type === "web") {
		// Query/fragment/userinfo can carry data out; plain page reads are fine.
		let u: URL;
		try { u = new URL(subject.split(" ")[0]); }
		catch { return /^https?:/i.test(subject); } // an unparsable URL is risky; a WebSearch term is not a URL at all
		if (subject.includes(" ") || u.search || u.hash.length > 1 || u.username || u.password) return true;
		// A long path or host can carry data out as well; so can a request into the local network.
		if (u.pathname.length > 256 || /[A-Za-z0-9+/_-]{48,}/.test(u.pathname) || u.hostname.length > 100) return true;
		return isPrivateHostLiteral(u.hostname);
	}
	// MCP tools can do anything. A server's own readOnlyHint is only believed for servers the user marked trusted;
	// reading a resource is not silently safe either (the URI and the server decide what it returns).
	try { return !(mcpTrusted?.(subject) && mcpReadOnly?.(subject)); } catch { return true; }
}

export type ApprovalDecision = "allow" | "ask" | "deny";

/**
 * Decide one subject against a rule. `canonical` (edits/delete) is the
 * symlink-resolved path: allow rules see only it, deny rules see both.
 */
/**
 * True when no unquoted comment marker, line break, group or backtick appears: a literal allow rule cannot vouch for
 * those (a comment can hide a quote, PowerShell evaluates `(...)` inside an argument). Quoted text is ignored, but the
 * scan runs under both escape conventions (POSIX `\` and PowerShell backtick) and both must agree, so a quote one shell
 * reads differently from the other cannot hide a character.
 */
/** Quoting forms the splitter does not model (a PowerShell block comment can hide a quote; $'..' and $".." change escape rules): never trusted. */
const QUOTE_GADGET = /<#|\$['"]/;

function shellAllowSafe(subject: string): boolean {
	if (QUOTE_GADGET.test(subject)) return false;
	// PowerShell turns typographic quotes into real ones, so the two scans below cannot agree on what is quoted.
	if (isWindowsShell() && TYPOGRAPHIC_QUOTES.test(subject)) return false;
	return unquotedScanClean(subject, "\\") && unquotedScanClean(subject, "`");
}

function unquotedScanClean(s: string, escape: string): boolean {
	let quote = "";
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote === "'") { if (c === "'") quote = ""; continue; }
		if (c === escape && i + 1 < s.length) { i++; continue; }
		if (quote === '"') {
			if (c === '"') quote = "";
			else if (c === "`" || (c === "$" && s[i + 1] === "(")) return false;
			continue;
		}
		if (c === "'" || c === '"') { quote = c; continue; }
		if (c === "\r" || c === "\n" || c === "(" || c === ")" || c === "{" || c === "}" || c === "`") return false;
		if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return false;
	}
	return quote === "";
}

/**
 * The command a deny rule should see once the usual spellings of the same program are removed:
 * a leading backslash, env assignments, `command`/`builtin`/`exec`, quotes around the program, its directory and `.exe`.
 */
function denyNormalize(value: string): string {
	let v = value.trim().replace(/^\\+/, "");
	for (let i = 0; i < 4; i++) {
		const before = v;
		v = v.replace(/^(?:\w+=\S*\s+)+/, "").replace(/^(?:command|builtin|exec)\s+/i, "");
		if (v === before) break;
	}
	const match = /^(\S+)([\s\S]*)$/.exec(v);
	if (!match) return v;
	let word = match[1];
	if (word.length > 1 && (word[0] === '"' || word[0] === "'") && word[word.length - 1] === word[0]) word = word.slice(1, -1);
	word = word.replace(/^\\+/, "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
	return word + match[2];
}

/** Programs that only run another command: a deny rule for the inner command must still see it. */
const WRAPPER_WORDS = /^(?:env|xargs|nohup|time|nice|sudo|doas|stdbuf|timeout|setsid|ionice|command|builtin|exec|!)$/i;

/**
 * Other spellings of the same command for deny matching: line continuations and runs of blanks collapsed, quotes and
 * backslash escapes inside words dropped (g\it, "git" push), wrapper programs and their option words removed (env, xargs, nohup,
 * time, sudo), and a program's leading global options dropped (git -C dir push). Extra variants can only add denials.
 */
function denyVariants(value: string): string[] {
	const joined = value.replace(/\\\r?\n/g, "").replace(/[\t ]+/g, " ").trim();
	const bare = joined.replace(/["']/g, "").replace(/\\(?=[A-Za-z])/g, "");
	const out = new Set<string>([joined, bare]);
	for (const base of [joined, bare]) {
		let words = base.split(" ").filter(Boolean);
		for (let guard = 0; guard < 6 && words.length; guard++) {
			const first = words[0].replace(/^.*[\/]/, "").replace(/\.exe$/i, "");
			if (WRAPPER_WORDS.test(first)) { words = words.slice(1); while (words.length && (/^-/.test(words[0]) || /^\w+=/.test(words[0]))) words = words.slice(1); out.add(words.join(" ")); continue; }
			break;
		}
		if (words.length > 2) {
			const [program, ...rest] = words;
			const kept: string[] = [];
			for (let i = 0; i < rest.length; i++) {
				if (/^-[Cc]$/.test(rest[i])) { i++; continue; }
				if (/^--(?:git-dir|work-tree|namespace|exec-path)(?:=|$)/.test(rest[i])) { if (!rest[i].includes("=")) i++; continue; }
				kept.push(rest[i]);
			}
			out.add([program, ...kept].join(" "));
		}
	}
	return [...out];
}

function decideSubject(r: ApprovalRule, type: ApprovalActionType, subject: string, prefixOk: boolean, canonical?: string): ApprovalDecision {
	const matcher = (value: string) => (pattern: string) => {
		if (type !== "shell" || pattern.includes("*")) return matchPattern(pattern, value, prefixOk, type);
		const prefix = pattern.trim().toLowerCase();
		const v = value.trim().toLowerCase();
		return !!prefix && (v === prefix || v.startsWith(prefix + " ") || v.startsWith(prefix + "\t"));
	};
	const normalized = type === "shell" ? denyNormalize(subject) : undefined;
	if ((r.denylist ?? []).some((p) => matcher(subject)(p) || (canonical !== undefined && matcher(canonical)(p)) || (normalized !== undefined && matcher(normalized)(p)) || (type === "shell" && denyVariants(subject).some((variant) => matcher(variant)(p) || matcher(denyNormalize(variant))(p))))) return "deny";
	// A command prefix can't vouch for where a redirection reads or writes, nor for comments, line breaks or groups.
	if ((r.allowlist ?? []).some(matcher(canonical ?? subject)) && !(type === "shell" && (hasShellRedirect(subject) || !shellAllowSafe(subject)))) return "allow";

	// Files that git, the editor or OpenCursor itself execute or trust: never silently writable, whatever the mode.
	if ((type === "edits" || type === "delete") && (matchesPath(PROTECTED_EDIT, subject) || (canonical !== undefined && matchesPath(PROTECTED_EDIT, canonical)))) return r.mode === "deny" ? "deny" : "ask";
	const mode: ApprovalMode = r.mode ?? "ask";
	if (mode === "allow") return "allow";
	if (mode === "deny") return "deny";
	if (mode === "review") return looksRisky(type, subject) || (canonical !== undefined && looksRisky(type, canonical)) ? "ask" : "allow";
	return "ask";
}

/** Workspace-relative symlink-resolved path (absolute when it escapes the root). */
function canonicalSubject(subject: string, root: string): string {
	if (!subject) return subject;
	try {
		const canonRoot = canonicalPath(root);
		const canon = canonicalPath(nodePath.resolve(root, normalizePathInput(subject)));
		const rel = nodePath.relative(canonRoot, canon);
		if (rel === "") return ".";
		return rel === ".." || rel.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(rel) ? canon : rel;
	} catch {
		return nodePath.resolve(root, subject);
	}
}

/**
 * Every subject a call must clear. A shell command line is checked per chained
 * command so a denied command can't ride along behind an allowed one.
 */
export function subjectsFor(type: ApprovalActionType, toolName: string, input: any): string[] {
	const subject = subjectFor(type, toolName, input);
	// A Computer batch is judged step by step so a deny/allow pattern still matches an action inside it.
	if (type === "computer" && input?.action === "batch" && Array.isArray(input.actions) && input.actions.length > 0) {
		return input.actions.map((step: any) => (step && typeof step === "object" ? subjectFor(type, toolName, step) : subject));
	}
	if (type !== "shell") return [subject];
	const parts = splitShellCommands(subject);
	// Every physical line, and each side of a comment marker, is also judged on its own so a quote opened inside a
	// comment cannot hide a later line from the deny rules.
	const lines = subject.split(/\r?\n/).flatMap((line) => {
		const t = line.trim();
		if (!t) return [];
		const hash = t.search(/(^|\s)#/);
		return hash >= 0 ? [t, ...splitShellCommands(t.slice(0, hash)), ...splitShellCommands(t.slice(hash).replace(/^\s*#\s*['"`]?/, ""))] : [t];
	});
	// A backslash-newline joins two lines into one command (git \<newline>push): judge that form too.
	const continued = /\\\r?\n/.test(subject) ? splitShellCommands(subject.replace(/\\\r?\n/g, " ")) : [];
	// Where a quoting gadget makes the splitter unreliable, also judge the command cut at every separator, quotes ignored.
	const gadget = QUOTE_GADGET.test(subject) ? subject.split(/[;&|\r\n]+/).map((piece) => piece.trim()) : [];
	return [...new Set([...(parts.length ? parts : [subject]), ...continued, ...gadget, ...lines, ...shellSubstitutions(subject).commands])].filter(Boolean);
}

/**
 * The rule a type is judged by. Messaging another conversation runs that conversation's agent with its own permissions,
 * so it asks in every mode except Full access (every other type allows) or an explicit allow/deny of its own.
 */
function ruleFor(policy: ApprovalPolicy, type: ApprovalActionType): ApprovalRule {
	const r = policy[type] ?? DEFAULT_APPROVAL[type];
	if (type !== "conversation" || r.mode === "deny" || r.mode === "allow") return r;
	const fullAccess = (["shell", "edits", "delete", "mcp", "web", "outside", "computer"] as const).every((key) => policy[key]?.mode === "allow");
	return { ...r, mode: fullAccess ? "allow" : "ask" };
}

function decideAll(r: ApprovalRule, type: ApprovalActionType, toolName: string, input: any, root: string | undefined): Array<{ subject: string; decision: ApprovalDecision }> {
	const prefixOk = type === "shell" || type === "mcp" || type === "web";
	const canonicalize = (type === "edits" || type === "delete") && !!root;
	return subjectsFor(type, toolName, input).map((subject) => ({
		subject,
		decision: decideSubject(r, type, subject, prefixOk, canonicalize ? canonicalSubject(subject, root!) : undefined),
	}));
}

/**
 * Evaluate the policy for a tool call: deny list > allow list > mode.
 * The strictest decision across all of the call's subjects wins.
 */
/** OpenCursor's own data folders: trust files, hooks, settings and plugins live there and must not be edited silently. */
function appDataRoots(): string[] {
	const roots = [opencursorHome(), userContentDir()];
	const content = process.env.OPENCURSOR_CONTENT_DIR;
	if (content && nodePath.isAbsolute(content)) roots.push(nodePath.dirname(content));
	return roots;
}

function isInsideAppData(p: string, root: string | undefined): boolean {
	if (!p || currentRemote()) return false;
	try {
		const target = canonicalPath(nodePath.resolve(root ?? ".", normalizePathInput(p)));
		// The "No folder" scratch directory (<data>/no-folder) is the agent's working folder in that mode, not app configuration.
		if (root && nodePath.basename(root) === "no-folder") {
			const rel = nodePath.relative(canonicalPath(root), target);
			if (rel === "" || (rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel))) return false;
		}
		return appDataRoots().some((dir) => {
			const rel = nodePath.relative(canonicalPath(dir), target);
			return rel === "" || (rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel));
		});
	} catch { return false; }
}

export function evaluateApproval(policy: ApprovalPolicy, toolName: string, input: any, workspaceRoot?: string): ApprovalDecision {
	let decision: ApprovalDecision = "allow";
	const types = actionTypesForCall(toolName, input, workspaceRoot);
	// Writing or deleting inside OpenCursor's own data folders always asks, even in Full access (a denial still wins below).
	if ((types.includes("edits") || types.includes("delete")) && pathsForCall(toolName, input, workspaceRoot).some((p) => isInsideAppData(p, workspaceRoot))) decision = "ask";
	for (const type of types) {
		const r = ruleFor(policy, type);
		for (const { decision: d } of decideAll(r, type, toolName, input, workspaceRoot)) {
			if (d === "deny") return "deny";
			if (d === "ask") decision = "ask";
		}
		if (type !== "shell") continue;
		const line = subjectFor(type, toolName, input);
		// Unbalanced quotes/groups: the split above can't be trusted, so never auto-allow.
		// Allow mode (Full access) means "do not ask": PowerShell escapes like `" and %{...} look unbalanced
		// to the POSIX splitter, and the explicit deny checks above already ran.
		if (r.mode !== "allow" && !shellCommandBalanced(line)) {
			if (r.mode === "deny") return "deny";
			decision = "ask";
		}
		// Literal prefix rules cannot reliably authorize expanded shell programs.
		// Ask/review/deny stay conservative when expansion prevents evaluation.
		// Allow stays silent after the explicit deny checks above; unrelated deny
		// rules must not turn ordinary variable references into approval prompts.
		if (r.mode !== "allow" && shellSubstitutions(line).dynamic) {
			if (r.mode === "deny") return "deny";
			decision = "ask";
		}
		// A multi-line command or one with a comment marker is never auto-allowed outside Full access.
		if (r.mode !== "allow" && /[\r\n]|(^|\s)#/.test(line)) {
			if (r.mode === "deny") return "deny";
			decision = "ask";
		}
	}
	return decision;
}

/** The subject that triggered any denial. */
export function deniedSubject(policy: ApprovalPolicy, toolName: string, input: any, workspaceRoot?: string): string | undefined {
	for (const type of actionTypesForCall(toolName, input, workspaceRoot)) {
		const r = ruleFor(policy, type);
		// Report the subject a deny rule matched, not one that only fell through to a "deny" mode.
		const explicit = decideAll({ ...r, mode: "allow", allowlist: [] }, type, toolName, input, workspaceRoot).find((s) => s.decision === "deny");
		if (explicit) return explicit.subject;
		const hit = decideAll(r, type, toolName, input, workspaceRoot).find((s) => s.decision === "deny");
		if (hit) return hit.subject;
	}
	return undefined;
}
