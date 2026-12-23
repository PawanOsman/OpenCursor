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
 *   - "review" → auto-review: allow when it looks safe, ask when risky. For shell commands "safe" is an allow-list of
 *                read-only commands (see `reviewShellReadOnly`); everything else asks.
 *   - "deny"   → always block
 * Deny list beats allow list beats mode.
 */

// Scope-aware path: posix semantics for a remote (SSH) workspace, node's own path otherwise.
import { path as nodePath } from "../remote/scopedFs";
import { currentRemote } from "../remote/scope";
import { realpathSync as fsRealpathSync, existsSync } from "fs";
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
	// Reports whether each path exists and its size: outside the workspace that goes through the "outside" gate.
	PresentFiles: ["files"],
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
	const raw = pattern.trim();
	if (!raw) return false;
	if (prefixOk && type !== "mcp" && type !== "shell" && /^https?:\/\//i.test(raw)) return matchWebPattern(raw, subject.trim());
	// The subject is compared with `/` separators, so a Windows-style pattern must be too.
	const p = raw.replace(/\\/g, "/");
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

// Risky-looking subjects for "review" mode. `format` is the disk command: not the `--format=` / `format:` of git and
// other tools. ponytail: heuristic regexes; swap for
// an LLM judge (autoJudgeModel) if pattern coverage proves too coarse.
const RISKY_SHELL = /(\brm\s+-\w*[rf]|\brmdir\b|\bdel\s+\/|(?<![-=:\w])format\b(?![=:])|\bmkfs|\bdd\s+if=|\bshutdown\b|\breboot\b|\bsudo\b|\bchmod\s+777|\bchown\b|\bgit\s+push\s+--force|\bgit\s+reset\s+--hard|\bgit\s+clean|\bnpm\s+publish|\bcurl[^|]*\|\s*(ba)?sh|\bwget[^|]*\|\s*(ba)?sh|Remove-Item.*-Recurse|Stop-Computer|Restart-Computer|\breg\s+delete|\btaskkill|\b(?:node|deno|bun)\s+(?:-e|--eval|-p|--print)\b|\bpython[\d.]*\s+-c\b|\b(?:perl|ruby)\s+-e\b|(?:^|[\s;&|(])(?:ba|z|k)?sh\s+-c\b|\b(?:pwsh|powershell)(?:\.exe)?\b|\bRemove-Item\b|\bInvoke-Expression\b|\biex\b|\b(?:Invoke-WebRequest|iwr|irm|Invoke-RestMethod)\b|\bStart-Process\b|\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|i|exec|dlx)\b|\bnpx\b|\bpip[\d.]*\s+install\b|\bgit\s+config\b|\bchmod\s+\+x\b)/i;
// HTTP clients sending local data out (curl/wget flags are case-sensitive).
const RISKY_UPLOAD = /\bcurl\b[^|;&\n]*\s(?:-[a-zA-Z]*[dFT]|--data[\w-]*|--form[\w-]*|--upload-file|--json)|\bwget\b[^|;&\n]*\s--(?:post|body)-(?:data|file)\b/;
const RISKY_PS_UPLOAD = /\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^|;&\n]*\s-(?:Body|InFile)\b/i;
const RISKY_PATH = /(^|[\\/])(\.env[^\\/]*|[^\\/]*\.(pem|key|pfx|p12)|id_(rsa|dsa|ecdsa|ed25519)[^\\/]*|credentials[^\\/]*|secrets?[^\\/]*)$|(^|[\\/])(\.git|\.vscode|\.github|\.cursor|\.claude|\.opencursor|\.husky|\.devcontainer)([\\/]|$)|(^|[\\/])(\.gitattributes|\.gitmodules|\.npmrc|\.yarnrc(\.yml)?|\.mcp\.json|\.bashrc|\.zshrc|\.profile|\.bash_profile)$|(^|[\\/])[^\\/]*\.code-workspace$/i;

/** Files whose content is executed or trusted by git, the editor or OpenCursor itself. Edits ask unless the user allow-listed the exact path or the session is on Full access (see fileAccessUnrestricted). */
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

/** What the caller knows about where a call would run. */
export interface ApprovalContext {
	/**
	 * Directories a Shell call without `working_directory` may start in: the directory each shell session of the
	 * conversation remembers after a `cd` (see `shellSessionCwds`). The workspace root always counts as well, and review
	 * mode allows a command only when it is read-only from every one of them.
	 */
	shellCwds?: readonly string[];
}

/** Where a shell command would run, for review mode. */
interface ShellPlace {
	/** git would use a repository whose config the agent could not have written silently. */
	gitTrusted: () => boolean;
	/** The remembered directory is still inside the workspace. */
	insideWorkspace: () => boolean;
}
const ANYWHERE: ShellPlace = { gitTrusted: () => true, insideWorkspace: () => true };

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

// ---- Shell words: shared by review mode, allow rules and deny rules ----

/** Blank characters a shell may split words on: PowerShell also splits on U+00A0, U+0085 and the other Unicode spaces. */
const SHELL_BLANK = /[\s\u0085]/;

interface ShellWords { words: string[]; clean: boolean }

/**
 * The words of one command (already split by `splitShellCommands`), quotes removed. `clean` is false when the text holds
 * something the two shells read differently or that is not plain words: an open quote, a variable or backtick, a
 * backslash in front of a quote or blank, or an unquoted operator. A discard or fd duplication (`2>&1`, `2>/dev/null`)
 * is dropped. A backslash stays in the word (PowerShell reads it literally): see `wordForms` for the POSIX reading.
 */
function shellWords(segment: string): ShellWords {
	const words: string[] = [];
	let clean = true;
	let buf = "";
	let started = false, quoted = false, meta = false;
	let quote: '"' | "'" | undefined;
	const end = () => {
		if (!started) return;
		if (meta && !quoted && /^\d*>+(?:&\d+|\/dev\/null|nul)$/i.test(buf)) { /* harmless redirection: not a word */ }
		else { if (meta) clean = false; words.push(buf); }
		buf = ""; started = false; quoted = false; meta = false;
	};
	for (let i = 0; i < segment.length; i++) {
		const c = segment[i];
		if (quote) {
			if (c === quote) { quote = undefined; continue; }
			if (quote === '"' && (c === "$" || c === "`" || (c === "\\" && segment[i + 1] === '"'))) clean = false;
			buf += c;
			continue;
		}
		if (c === '"' || c === "'") { quote = c; started = true; quoted = true; continue; }
		if (SHELL_BLANK.test(c)) { end(); continue; }
		if (c === "\\") {
			const next = segment[i + 1];
			if (next === undefined || next === '"' || next === "'" || SHELL_BLANK.test(next)) clean = false;
		} else if (c === "$" || c === "`") clean = false;
		else if ("<>|&;(){}".includes(c)) meta = true;
		buf += c;
		started = true;
	}
	if (quote) clean = false;
	end();
	return { words, clean };
}

/** A word as PowerShell reads it (backslash literal) and as a POSIX shell does (backslash dropped). */
const wordForms = (word: string): string[] => (word.includes("\\") ? [word, word.replace(/\\([\s\S])/g, "$1")] : [word]);

/** The program a command word names: directory and `.exe` removed, lower case. */
const programName = (word: string): string => word.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();

/** True for `--name` / `--name=value` where name is one of `names` or an abbreviation of one (git and GNU tools accept unique prefixes). */
const longOption = (word: string, names: string[]): boolean => {
	const m = /^--([^=]+)/.exec(word);
	return !!m && names.some((name) => name.startsWith(m[1]));
};

/** git options that sit before the subcommand and take the next word as their value. */
const GIT_PRE_VALUE = /^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--attr-source)$/;
const GIT_DIFF_FAMILY = new Set(["diff", "log", "show", "whatchanged", "format-patch", "diff-tree", "diff-index", "diff-files", "range-diff", "stash", "reflog"]);

/** `git [options] <subcommand> [args]` taken apart. */
function gitShape(args: string[]): { pre: string[]; sub: string | undefined; rest: string[] } {
	let i = 0;
	while (i < args.length && args[i].startsWith("-")) i += GIT_PRE_VALUE.test(args[i]) ? 2 : 1;
	return { pre: args.slice(0, i), sub: args[i], rest: args.slice(i + 1) };
}

/**
 * True when the command carries an option that makes an otherwise harmless program write a file or run another program:
 * `git log --output=FILE`, `git -c core.pager=CMD log`, `git fetch --upload-pack=CMD`, `go test -exec CMD`, `find -exec`, `rg --pre CMD`,
 * `sort -o FILE`. A prefix allow rule ("git log") and review mode's read-only list cannot vouch for these.
 */
function execOrWriteOption(words: string[]): boolean {
	const readings = words.some((w) => w.includes("\\")) ? [words, words.map((w) => w.replace(/\\([\s\S])/g, "$1"))] : [words];
	return readings.some((reading) => {
		const program = programName(reading[0] ?? "");
		const args = reading.slice(1);
		if (program === "git") {
			const { pre, sub, rest } = gitShape(args);
			if (pre.some((w) => /^-c/.test(w) || longOption(w, ["config-env", "exec-path", "git-dir", "work-tree"]))) return true;
			const family = sub !== undefined && GIT_DIFF_FAMILY.has(sub);
			for (const w of rest) {
				if (w === "--") break;
				if (longOption(w, ["output", "output-directory", "ext-diff", "upload-pack", "receive-pack", "exec", "open-files-in-pager"])) return true;
				if (sub === "grep" ? /^-[A-Za-z]*O/.test(w) : /^-O/.test(w)) return true;
				if (family && /^-o/.test(w)) return true;
				if ((sub === "clone" || sub === "ls-remote" || sub === "fetch-pack") && /^-u/.test(w)) return true;
			}
			return false;
		}
		if (program === "go") return args.some((w) => /^--?(?:exec|toolexec)(?:=|$)/.test(w));
		if (program === "find") return args.some((w) => /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(w));
		if (program === "rg") return args.some((w) => /^--(?:pre|hostname-bin)(?:=|$)/.test(w));
		if (program === "sort") return args.some((w) => /^-[A-Za-z]*o/.test(w) || longOption(w, ["output", "compress-program"]));
		return false;
	});
}

/** A protected location (see PROTECTED_EDIT) named anywhere in a command word: as an operand, an option value (`--output=.git/x`) or glued to a short option. */
const PROTECTED_TOKEN = /(?:^|[\\/=:,;@])(?:\.git|\.vscode|\.husky|\.devcontainer|\.opencursor|\.cursor[\\/]+hooks|\.claude[\\/]+(?:hooks|settings(?:\.local)?\.json))(?:[\\/.: ]|$)|(?:^|[\\/=:,;@])(?:\.gitattributes|\.gitmodules|\.mcp\.json)[.: ]*$|\.code-workspace[.: ]*$|(?:^|[\\/=:,;@])git~\d/i;

function protectedOperand(words: string[]): boolean {
	return words.slice(1).some((word) => wordForms(word).some((form) => PROTECTED_TOKEN.test(form) || PROTECTED_TOKEN.test(form.replace(/^--?[A-Za-z]/, ""))));
}

/** What an allow-list prefix rule must not cover: see `execOrWriteOption` and `protectedOperand`. */
function allowRuleEscapes(subject: string): boolean {
	const { words } = shellWords(subject);
	return execOrWriteOption(words) || protectedOperand(words);
}

// ---- Review mode for shell: an allow-list of read-only commands ----

const anyArgs = () => true;
const GIT_BRANCH_LIST = /^(?:-a|-r|-v|-vv|-l|-i|--all|--remotes|--verbose|--list|--show-current|--ignore-case|--no-color|--color(?:=\w+)?|--(?:no-)?(?:merged|contains)(?:=.*)?|--points-at=.*|--sort=.*|--format=.*|--column(?:=.*)?|--no-column|--abbrev(?:=\d+)?|--no-abbrev)$/;
const GIT_TAG_LIST = /^(?:-l|-i|-n\d*|--list|--ignore-case|--color(?:=\w+)?|--(?:no-)?(?:merged|contains)(?:=.*)?|--points-at=.*|--sort=.*|--format=.*|--column(?:=.*)?|--no-column)$/;
const GIT_READ_SUBCOMMANDS = new Set(["status", "diff", "log", "show", "whatchanged", "rev-parse", "rev-list", "ls-files", "ls-tree", "blame", "describe", "shortlog", "cat-file", "merge-base", "name-rev", "show-ref", "for-each-ref", "count-objects", "check-ignore", "grep", "diff-tree"]);

/** git subcommands that only read. Options before the subcommand are refused except the ones that change nothing. */
function gitReadOnly(args: string[]): boolean {
	let i = 0;
	while (i < args.length && /^(?:--no-pager|-P|--no-optional-locks|--literal-pathspecs)$/.test(args[i])) i++;
	const sub = args[i];
	const rest = args.slice(i + 1);
	if (sub === undefined) return false;
	if (sub === "--version" || sub === "version") return rest.length === 0;
	if (GIT_READ_SUBCOMMANDS.has(sub)) return true;
	// Listing forms only: with a name these create, move or delete.
	const listing = (allowed: RegExp) => { const list = rest.some((w) => w === "-l" || w === "--list"); return rest.every((w) => (w.startsWith("-") ? allowed.test(w) : list)); };
	if (sub === "branch") return listing(GIT_BRANCH_LIST);
	if (sub === "tag") return listing(GIT_TAG_LIST);
	if (sub === "remote") return rest.every((w) => w === "-v" || w === "--verbose") || (rest[0] === "get-url" && rest.length <= 3);
	if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
	if (sub === "reflog") return rest.length === 0 || rest[0] === "show";
	if (sub === "worktree") return rest.length === 1 && rest[0] === "list";
	return false;
}

/**
 * Commands that only list or read. Options that write or execute are refused separately by `execOrWriteOption`.
 * `cd` and its relatives are left out on purpose: the shell session keeps the directory for later calls, so the user sees
 * every change of directory. The checks here (relative paths, which repository git reads) then use the remembered
 * directory the caller reports (`ApprovalContext.shellCwds`).
 */
const READ_ONLY_COMMANDS: Record<string, (args: string[]) => boolean> = {
	ls: anyArgs, dir: anyArgs, pwd: anyArgs, cat: anyArgs, type: anyArgs, head: anyArgs, tail: anyArgs, wc: anyArgs, nl: anyArgs, cut: anyArgs,
	stat: anyArgs, basename: anyArgs, dirname: anyArgs, realpath: anyArgs, which: anyArgs, where: anyArgs,
	echo: anyArgs,
	grep: anyArgs, egrep: anyArgs, fgrep: anyArgs, findstr: anyArgs, rg: anyArgs, find: anyArgs, sort: anyArgs,
	// `uniq IN OUT` writes OUT; `tree -o FILE` writes FILE.
	uniq: (args) => args.filter((w) => !w.startsWith("-")).length <= 1,
	tree: (args) => !args.some((w) => /^-o/.test(w) || longOption(w, ["output"])),
	git: gitReadOnly,
	"get-childitem": anyArgs, gci: anyArgs, "get-content": anyArgs, gc: anyArgs, "select-string": anyArgs, sls: anyArgs,
	"test-path": anyArgs, "get-location": anyArgs, gl: anyArgs, "resolve-path": anyArgs, rvpa: anyArgs, "get-item": anyArgs, gi: anyArgs,
	"measure-object": anyArgs, measure: anyArgs, "select-object": anyArgs, select: anyArgs, "sort-object": anyArgs,
	"out-string": anyArgs, "write-output": anyArgs, "write-host": anyArgs,
};
/** Commands whose arguments are text, not paths. */
const TEXT_ARGS = new Set(["echo", "write-output", "write-host"]);
/** Windows programs that take `/x` switches. */
const SLASH_SWITCHES = new Set(["findstr", "where", "tree"]);

/** Version queries of common tools. Left out on purpose: tools that read the version to run from the project (yarn, pnpm, cargo, go). */
const VERSION_QUERY: Record<string, RegExp> = (() => {
	const dashV = /^(?:--version|-v)$/, capV = /^(?:--version|-V)$/;
	return {
		node: dashV, npm: dashV, bun: dashV, ruby: dashV, php: dashV, gcc: dashV, "g++": dashV, clang: dashV, make: dashV, docker: dashV,
		deno: capV, python: capV, python3: capV, py: capV, pip: capV, pip3: capV,
		java: /^(?:--version|-version)$/, javac: /^(?:--version|-version)$/, cmake: /^--version$/, dotnet: /^(?:--version|--info|--list-sdks|--list-runtimes)$/,
	};
})();

/**
 * A path argument review mode lets a read-only command touch: inside the workspace as far as the text shows. Refused:
 * home (`~`), absolute and UNC paths (a UNC path is a network request), drive and PowerShell provider paths (`env:`), `..`.
 */
function reviewArgSafe(word: string, slashSwitches: boolean): boolean {
	return wordForms(word).every((form) => {
		const candidates: string[] = [];
		const slash = slashSwitches ? /^\/[A-Za-z?]{1,2}(?::|$)/.exec(form) : null;
		if (slash) candidates.push(form.slice(slash[0].length));
		else {
			candidates.push(form);
			if (form.startsWith("-")) {
				const eq = form.indexOf("="), colon = form.indexOf(":");
				if (eq >= 0) candidates.push(form.slice(eq + 1));
				if (colon >= 0) candidates.push(form.slice(colon + 1));
				candidates.push(form.replace(/^--?[A-Za-z]/, ""));
			}
		}
		// PowerShell reads an unquoted `a,b` as two arguments: every piece is judged as a path of its own.
		return candidates.flatMap((v) => (v.includes(",") ? [v, ...v.split(",")] : [v])).every((v) => !(/^[~\\/]/.test(v) || /^[A-Za-z]:/.test(v) || v.includes("::") || /^(?:env|variable|function|alias|cert|registry|wsman|hk[a-z]{2,})\w*:/i.test(v) || /(^|[\\/])\.\.([\\/]|$)/.test(v)));
	});
}

// ---- Search commands: which words are the pattern, not a path ----

/**
 * Option tables of a grep-like program. They must be exact: a flag wrongly listed as taking a value would swallow the
 * pattern and make the first path look like one. Anything not listed makes `searchPatternWords` give up.
 */
interface SearchSyntax {
	/** Short options without a value. */
	bool: string;
	/** Short options whose value is the rest of the word or the next word. */
	value: string;
	boolLong: Set<string>;
	valueLong: Set<string>;
	/** Long options that take a value only as `--name=value`. */
	optionalLong: Set<string>;
	/** Options after which no operand is a pattern (the pattern comes from a file, or the command lists instead of searching). */
	noPatternShort: string;
	noPatternLong: Set<string>;
	/** Options whose value is optional in one implementation and required in another: only the unambiguous spelling is read. */
	ambiguousShort: string;
	ambiguousLong: Set<string>;
}

const wordSet = (text: string) => new Set(text.split(" "));
const GREP_SYNTAX: SearchSyntax = {
	bool: "EFGPiyvwxcLloqsbHhnTZaIrRUzV0123456789",
	value: "efmABDd",
	boolLong: wordSet("extended-regexp fixed-strings basic-regexp perl-regexp ignore-case no-ignore-case invert-match word-regexp line-regexp count files-without-match files-with-matches only-matching quiet silent no-messages byte-offset with-filename no-filename line-number initial-tab null null-data text recursive dereference-recursive line-buffered binary unix-byte-offsets no-group-separator version help"),
	valueLong: wordSet("regexp file max-count after-context before-context devices directories binary-files include exclude exclude-from exclude-dir label group-separator"),
	optionalLong: wordSet("color colour"),
	noPatternShort: "f",
	noPatternLong: wordSet("file version help"),
	// BSD grep: `-C[num]`, `--context[=num]`. GNU grep: `-C NUM`.
	ambiguousShort: "C",
	ambiguousLong: wordSet("context"),
};
const RG_SYNTAX: SearchSyntax = {
	bool: "abcFHhIiLlNnoPpqSsUuVvwxz0.",
	value: [...RG_VALUE_SHORT].join(""),
	boolLong: wordSet("ignore-case smart-case case-sensitive fixed-strings word-regexp line-regexp invert-match count count-matches files-with-matches files-without-match only-matching line-number no-line-number with-filename no-filename text search-zip follow hidden no-ignore no-ignore-vcs no-ignore-parent no-ignore-dot no-ignore-global no-ignore-files no-ignore-exclude no-ignore-messages no-messages no-config unrestricted multiline multiline-dotall pcre2 pretty quiet null null-data json vimgrep column no-column heading no-heading trim no-trim stats debug trace crlf binary glob-case-insensitive one-file-system no-unicode passthru byte-offset line-buffered block-buffered mmap no-mmap include-zero no-require-git stop-on-nonmatch max-columns-preview files type-list version help pcre2-version"),
	valueLong: new Set([...RG_VALUE_LONG].map((flag) => flag.slice(2))),
	optionalLong: new Set(),
	noPatternShort: "fhV",
	noPatternLong: wordSet("file files type-list generate version help pcre2-version"),
	ambiguousShort: "",
	ambiguousLong: new Set(),
};

/**
 * Indexes of the words of a grep or rg call that are a search pattern: the value of `-e` / `--regexp`, else the first
 * operand. Undefined when the options are not all known, so nothing is taken for a pattern by guessing.
 */
function posixSearchPatterns(syntax: SearchSyntax, args: string[]): Set<number> | undefined {
	const patterns = new Set<number>();
	let firstOperand = -1;
	let operandIsPattern = true;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--") { if (firstOperand < 0 && i + 1 < args.length) firstOperand = i + 1; break; }
		if (a.startsWith("--")) {
			const eq = a.indexOf("=");
			const flag = eq >= 0 ? a.slice(2, eq) : a.slice(2);
			if (syntax.noPatternLong.has(flag)) operandIsPattern = false;
			if (flag === "regexp") {
				operandIsPattern = false;
				if (eq >= 0) patterns.add(i);
				else if (i + 1 < args.length) patterns.add(++i);
				else return undefined;
			} else if (syntax.ambiguousLong.has(flag)) { if (eq < 0) return undefined; }
			else if (syntax.optionalLong.has(flag)) { /* the value, if any, is in this word */ }
			else if (syntax.valueLong.has(flag)) { if (eq < 0) i++; }
			else if (!syntax.boolLong.has(flag) || eq >= 0) return undefined;
			continue;
		}
		if (a.startsWith("-") && a.length > 1) {
			for (let j = 1; j < a.length; j++) {
				const ch = a[j];
				const glued = j + 1 < a.length;
				if (syntax.noPatternShort.includes(ch)) operandIsPattern = false;
				if (ch === "e" && syntax.value.includes("e")) {
					operandIsPattern = false;
					if (glued) patterns.add(i);
					else if (i + 1 < args.length) patterns.add(++i);
					else return undefined;
					break;
				}
				if (syntax.ambiguousShort.includes(ch)) { if (!/^\d+$/.test(a.slice(j + 1))) return undefined; break; }
				if (syntax.value.includes(ch)) { if (!glued) i++; break; }
				if (!syntax.bool.includes(ch)) return undefined;
			}
			continue;
		}
		if (firstOperand < 0) firstOperand = i;
	}
	if (operandIsPattern && firstOperand >= 0) patterns.add(firstOperand);
	return patterns;
}

/** findstr: `/C:text` is a literal search string; without `/C:` or `/G:` the first word that is not a switch is the pattern. */
function findstrPatterns(args: string[]): Set<number> | undefined {
	// findstr also accepts `-` in front of a switch: not modelled.
	if (args.some((w) => w.startsWith("-"))) return undefined;
	const patterns = new Set<number>();
	let explicit = false;
	args.forEach((w, i) => { if (/^\/c:/i.test(w)) { patterns.add(i); explicit = true; } else if (/^\/g:/i.test(w)) explicit = true; });
	const first = args.findIndex((w) => !w.startsWith("/"));
	if (!explicit && first >= 0) patterns.add(first);
	return patterns;
}

/** The text with every quoted span replaced by one placeholder character. */
function unquotedText(text: string): string {
	let out = "";
	let quote = "";
	for (const c of text) {
		if (quote) { if (c === quote) quote = ""; continue; }
		if (c === '"' || c === "'") { quote = c; out += "\u0001"; continue; }
		out += c;
	}
	return out;
}

const SELECT_STRING_SWITCH = wordSet("simplematch casesensitive quiet list noemphasis notmatch allmatches raw");
const SELECT_STRING_VALUE = wordSet("path literalpath include exclude encoding context culture inputobject");

/**
 * Select-String: the value of `-Pattern`, else the first positional word. PowerShell binds a quoted `"-Quiet"` as a
 * value and reads `a, b` as one array, so every parameter name must stand unquoted in the text and no word may carry a comma.
 */
function selectStringPatterns(args: string[], text: string): Set<number> | undefined {
	if (args.some((w) => w.includes(","))) return undefined;
	const patterns = new Set<number>();
	const named = new Map<string, number>();
	let firstPositional = -1;
	let patternNamed = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (!a.startsWith("-") || a.length < 2) { if (firstPositional < 0) firstPositional = i; continue; }
		named.set(a, (named.get(a) ?? 0) + 1);
		const name = a.slice(1).toLowerCase();
		if (name === "pattern") {
			if (patternNamed || i + 1 >= args.length) return undefined;
			patternNamed = true;
			patterns.add(++i);
		} else if (SELECT_STRING_VALUE.has(name)) i++;
		else if (!SELECT_STRING_SWITCH.has(name)) return undefined;
	}
	// Quoted text cannot stand in for a parameter name.
	const bare = unquotedText(text);
	for (const [name, count] of named) {
		const unquoted = bare.match(new RegExp(`(?<=\\s)${escapeRx(name)}(?=\\s|$)`, "g"))?.length ?? 0;
		if (unquoted < count) return undefined;
	}
	if (!patternNamed && firstPositional >= 0) patterns.add(firstPositional);
	return patterns;
}

const SEARCH_PATTERNS: Record<string, (args: string[], text: string) => Set<number> | undefined> = {
	grep: (args) => posixSearchPatterns(GREP_SYNTAX, args), egrep: (args) => posixSearchPatterns(GREP_SYNTAX, args), fgrep: (args) => posixSearchPatterns(GREP_SYNTAX, args),
	rg: (args) => posixSearchPatterns(RG_SYNTAX, args),
	findstr: findstrPatterns,
	"select-string": selectStringPatterns, sls: selectStringPatterns,
	// A format string is text for git to print: it names no file and runs nothing.
	git: (args) => new Set(args.flatMap((w, i) => (/^--(?:format|pretty)=/.test(w) ? [i] : []))),
};

/**
 * Indexes of the arguments that are search patterns or format strings, not paths, so the path rules of review mode do not
 * apply to them (`rg "/api" src`, `grep -n "/v1/" file.ts`, `git log --format=%H`). Both readings of a backslash must agree.
 * Under PowerShell a word with a comma may be an array whose later items are separate arguments: it stays a path.
 */
function patternWords(command: string, args: string[], text: string): Set<number> {
	const find = Object.prototype.hasOwnProperty.call(SEARCH_PATTERNS, command) ? SEARCH_PATTERNS[command] : undefined;
	if (!find) return new Set();
	const literal = find(args, text);
	if (!literal) return new Set();
	const posix = args.some((w) => w.includes("\\")) ? find(args.map((w) => w.replace(/\\([\s\S])/g, "$1")), text) : literal;
	if (!posix) return new Set();
	const windows = isWindowsShell();
	return new Set([...literal].filter((i) => posix.has(i) && !(windows && args[i].includes(","))));
}

type ReadOnlyKind = "plain" | "git";

/** One command (no chaining): which kind of read-only command it is, or undefined when it is not on the list. */
function readOnlyShellSegment(part: string): ReadOnlyKind | undefined {
	if (!shellAllowSafe(part) || hasShellRedirect(part)) return undefined;
	const { words, clean } = shellWords(part);
	if (!clean || !words.length || /[\\/:]/.test(words[0])) return undefined;
	const command = words[0].toLowerCase().replace(/\.exe$/, "");
	const args = words.slice(1);
	if (args.length === 1 && VERSION_QUERY[command]?.test(args[0])) return "plain";
	const check = Object.prototype.hasOwnProperty.call(READ_ONLY_COMMANDS, command) ? READ_ONLY_COMMANDS[command] : undefined;
	if (!check || execOrWriteOption(words)) return undefined;
	if (!TEXT_ARGS.has(command)) {
		const patterns = patternWords(command, args, part);
		if (!args.every((word, i) => patterns.has(i) || reviewArgSafe(word, SLASH_SWITCHES.has(command)))) return undefined;
	}
	if (!check(args)) return undefined;
	return command === "git" ? "git" : "plain";
}

/** Characters no read-only command needs and a shell may read as a blank or hide from view. */
const ODD_BLANK = /[^\S \t]|[\u0000-\u0008\u000b-\u001f\u007f\u0085\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/;

/**
 * Review mode for shell: allow only when every command in the line is on the read-only list, with no redirection,
 * substitution, variable or network path. `gitTrusted` says whether git would use the workspace's own repository from
 * where the command runs: git executes programs named by the config of whatever repository it finds, so a read-only git
 * command is only as safe as that config.
 */
function reviewShellReadOnly(subject: string, gitTrusted: () => boolean): boolean {
	if (ODD_BLANK.test(subject)) return false;
	const parts = splitShellCommands(subject);
	if (!parts.length) return false;
	let git = false;
	for (const part of parts) {
		const kind = readOnlyShellSegment(part);
		if (!kind) return false;
		if (kind === "git") git = true;
	}
	return !git || gitTrusted();
}

/**
 * Whether git, started in `start`, finds a repository whose config the agent could not have
 * written silently: the nearest `.git` (a protected path). A directory that itself looks like a bare repository
 * (HEAD, objects, refs: ordinary file names the edit tools may create) comes first for git and is not trusted.
 */
function gitRepositoryTrusted(start: string): boolean {
	if (currentRemote()) return false; // cannot be checked without a round trip to the host
	try {
		let dir = start;
		if (isNetworkPath(dir)) return false;
		for (;;) {
			if (existsSync(nodePath.join(dir, ".git"))) return true;
			if (existsSync(nodePath.join(dir, "HEAD")) && existsSync(nodePath.join(dir, "objects")) && existsSync(nodePath.join(dir, "refs"))) return false;
			const parent = nodePath.dirname(dir);
			if (parent === dir) return true;
			dir = parent;
		}
	} catch { return false; }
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
const WRAPPER_WORDS = /^(?:env|xargs|nohup|time|nice|sudo|doas|stdbuf|timeout|setsid|ionice|command|builtin|exec|busybox|toybox|wsl|call|start|!)$/i;
/** Shells that run the text handed to them (`sh -c "..."`, `cmd /c ...`, `powershell -Command ...`). */
const SHELL_WRAPPERS = /^(?:(?:ba|z|k|da|c|a)?sh|fish|cmd|pwsh|powershell)$/;

/** The command text a shell wrapper would run, when the words are such a call (other wrappers in front are skipped). */
function wrappedCommands(words: string[]): string[] {
	let k = 0;
	while (k < words.length && WRAPPER_WORDS.test(programName(words[k]))) {
		k++;
		while (k < words.length && (/^-/.test(words[k]) || /^\w+=/.test(words[k]))) k++;
	}
	const shell = programName(words[k] ?? "");
	if (!SHELL_WRAPPERS.test(shell)) return [];
	const tail = words.slice(k + 1);
	const powershell = shell === "pwsh" || shell === "powershell";
	const out: string[] = [];
	if (powershell) {
		const enc = tail.findIndex((w) => /^[-/]e(?:c|n[a-z]*)?$/i.test(w));
		if (enc >= 0 && tail[enc + 1]) { try { out.push(Buffer.from(tail[enc + 1], "base64").toString("utf16le")); } catch { /* not base64 */ } }
	}
	const flag = tail.findIndex((w) => (shell === "cmd" ? /^\/[ck]$/i.test(w) : powershell ? /^[-/]c[a-z]*$/i.test(w) : /^-[A-Za-z]*c$/.test(w)));
	if (flag >= 0) out.push(tail.slice(flag + 1).join(" "));
	else if (powershell) {
		// Without -Command or -File the remaining words are the command; an option may take one value.
		let i = 0;
		while (i < tail.length && /^-/.test(tail[i])) i++;
		out.push(tail.slice(i).join(" "), tail.slice(i + 1).join(" "));
	}
	return out.filter((text) => text.trim() !== "");
}

/**
 * Other spellings of the same command for deny matching: line continuations and runs of blanks collapsed, quotes and
 * backslash escapes inside words dropped (g\it, "git" push), wrapper programs and their option words removed (env, xargs, nohup,
 * time, sudo, busybox), a program's leading options dropped (git -C dir push, git --no-pager push), PowerShell backtick
 * and cmd caret escapes dropped (g`it), Unicode blanks read as spaces (PowerShell splits on U+00A0), and the command a
 * shell wrapper runs (cmd /c, sh -c, powershell -Command or -EncodedCommand). Extra variants can only add denials.
 */
function denyVariants(value: string, depth = 0): string[] {
	const joined = value.replace(/[\\`]\r?\n/g, "").replace(/[\s\u0085]+/g, " ").trim();
	const bare = joined.replace(/["']/g, "").replace(/\\(?=[A-Za-z])/g, "");
	const unescaped = bare.replace(/[`^]/g, "");
	const out = new Set<string>([joined, bare, unescaped]);
	if (depth < 3) {
		for (const text of new Set([joined, joined.replace(/[`^]/g, "")])) {
			for (const inner of wrappedCommands(shellWords(text).words)) {
				for (const part of new Set([inner, ...splitShellCommands(inner)])) for (const variant of denyVariants(part, depth + 1)) out.add(variant);
			}
		}
	}
	for (const base of [joined, bare, unescaped]) {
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
		// Options between the program and its subcommand: all dropped, then dropped with one value each.
		if (words.length > 1 && /^-/.test(words[1])) {
			let i = 1;
			while (i < words.length && /^-/.test(words[i])) i++;
			out.add([words[0], ...words.slice(i)].join(" "));
			let j = 1;
			while (j < words.length && /^-/.test(words[j])) j += words[j].includes("=") ? 1 : 2;
			if (j < words.length) out.add([words[0], ...words.slice(j)].join(" "));
			if (programName(words[0]) === "git") {
				const { sub, rest } = gitShape(words.slice(1));
				if (sub !== undefined) out.add([words[0], sub, ...rest].join(" "));
			}
		}
	}
	return [...out];
}

/**
 * The directories a shell call may start in. `working_directory` decides when given (the outside-workspace rule judges
 * it). Otherwise a Shell call starts where its session's last `cd` left it: the workspace root, or one of `shellCwds`.
 */
function shellStartDirs(toolName: string, input: any, root: string, context: ApprovalContext | undefined): { dirs: string[]; remembered: string[] } {
	const explicit = normalizePathInput(String(input?.working_directory ?? ""));
	if (explicit) return { dirs: [nodePath.resolve(root, explicit)], remembered: [] };
	const base = nodePath.resolve(root);
	const remembered: string[] = [];
	if (toolName === "Shell") {
		for (const cwd of context?.shellCwds ?? []) {
			const dir = cwd ? nodePath.resolve(root, cwd) : base;
			if (dir !== base && !remembered.includes(dir)) remembered.push(dir);
		}
	}
	return { dirs: [base, ...remembered], remembered };
}

function shellPlace(toolName: string, input: any, root: string | undefined, context: ApprovalContext | undefined): ShellPlace {
	if (!root) return ANYWHERE; // no workspace to compare with: nothing the edit tools could have prepared
	let places: ReturnType<typeof shellStartDirs> | undefined;
	const start = () => (places ??= shellStartDirs(toolName, input, root, context));
	let trusted: boolean | undefined;
	let inside: boolean | undefined;
	return {
		gitTrusted: () => (trusted ??= start().dirs.every(gitRepositoryTrusted)),
		insideWorkspace: () => (inside ??= start().remembered.every((dir) => { try { return !isOutsideWorkspace(dir, root); } catch { return false; } })),
	};
}

function decideSubject(r: ApprovalRule, type: ApprovalActionType, subject: string, prefixOk: boolean, canonical?: string, place: ShellPlace = ANYWHERE, unrestricted = false): ApprovalDecision {
	const matcher = (value: string) => (pattern: string) => {
		if (type !== "shell" || pattern.includes("*")) return matchPattern(pattern, value, prefixOk, type);
		const prefix = pattern.trim().toLowerCase();
		const v = value.trim().toLowerCase();
		return !!prefix && (v === prefix || v.startsWith(prefix + " ") || v.startsWith(prefix + "\t"));
	};
	const normalized = type === "shell" ? denyNormalize(subject) : undefined;
	if ((r.denylist ?? []).some((p) => matcher(subject)(p) || (canonical !== undefined && matcher(canonical)(p)) || (normalized !== undefined && matcher(normalized)(p)) || (type === "shell" && denyVariants(subject).some((variant) => matcher(variant)(p) || matcher(denyNormalize(variant))(p))))) return "deny";
	// A command prefix can't vouch for where a redirection reads or writes, nor for comments, line breaks or groups.
	// Nor for an option that makes the program write a file or run another one, or an operand inside a protected folder:
	// only a rule that spells out the whole command covers those.
	const spelledOut = type === "shell" && (r.allowlist ?? []).some((p) => !p.includes("*") && p.trim().toLowerCase() === subject.trim().toLowerCase());
	if ((r.allowlist ?? []).some(matcher(canonical ?? subject)) && !(type === "shell" && (hasShellRedirect(subject) || !shellAllowSafe(subject) || (!spelledOut && allowRuleEscapes(subject))))) return "allow";

	// Files that git, the editor or OpenCursor itself execute or trust: never silently writable. The one exception is
	// Full access, where the shell may already write them without asking, so a card on the edit tools protects nothing.
	if (!unrestricted && (type === "edits" || type === "delete") && (matchesPath(PROTECTED_EDIT, subject) || (canonical !== undefined && matchesPath(PROTECTED_EDIT, canonical)))) return r.mode === "deny" ? "deny" : "ask";
	const mode: ApprovalMode = r.mode ?? "ask";
	if (mode === "allow") return "allow";
	if (mode === "deny") return "deny";
	// Shell: an allow-list of read-only commands; the risky patterns stay as a second reason to ask.
	// A remembered directory outside the workspace: relative paths no longer stay inside it, so nothing is read-only by its text.
	if (mode === "review" && type === "shell") return looksRisky(type, subject) || !reviewShellReadOnly(subject, place.gitTrusted) || !place.insideWorkspace() ? "ask" : "allow";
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
	// Computer use has its own approval setting: it is not part of the agent's Full access and must not hold it back.
	const fullAccess = (["shell", "edits", "delete", "mcp", "web", "outside"] as const).every((key) => policy[key]?.mode === "allow");
	return { ...r, mode: fullAccess ? "allow" : "ask" };
}

/**
 * Full access over files: the shell, edits, deletes and paths outside the workspace all run without asking. A command
 * can then already write any file, so the prompts that guard protected paths on the edit tools would only interrupt.
 * Deny rules still apply.
 */
function fileAccessUnrestricted(policy: ApprovalPolicy): boolean {
	return (["shell", "edits", "delete", "outside"] as const).every((key) => policy[key]?.mode === "allow");
}

function decideAll(r: ApprovalRule, type: ApprovalActionType, toolName: string, input: any, root: string | undefined, context?: ApprovalContext, unrestricted = false): Array<{ subject: string; decision: ApprovalDecision }> {
	const prefixOk = type === "shell" || type === "mcp" || type === "web";
	const canonicalize = (type === "edits" || type === "delete") && !!root;
	const place = type === "shell" ? shellPlace(toolName, input, root, context) : ANYWHERE;
	return subjectsFor(type, toolName, input).map((subject) => ({
		subject,
		decision: decideSubject(r, type, subject, prefixOk, canonicalize ? canonicalSubject(subject, root!) : undefined, place, unrestricted),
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
		// The agent's own working folder is not app configuration, even where it sits inside the data folder: the
		// "No folder" scratch directory (<data>/no-folder) and a chat's git worktree (<data>/worktrees/<name>).
		if (root && (nodePath.basename(root) === "no-folder" || nodePath.basename(nodePath.dirname(nodePath.resolve(root))) === "worktrees")) {
			const rel = nodePath.relative(canonicalPath(root), target);
			if (rel === "" || (rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel))) return false;
		}
		return appDataRoots().some((dir) => {
			const rel = nodePath.relative(canonicalPath(dir), target);
			return rel === "" || (rel !== ".." && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel));
		});
	} catch { return false; }
}

export function evaluateApproval(policy: ApprovalPolicy, toolName: string, input: any, workspaceRoot?: string, context?: ApprovalContext): ApprovalDecision {
	let decision: ApprovalDecision = "allow";
	const types = actionTypesForCall(toolName, input, workspaceRoot);
	const unrestricted = fileAccessUnrestricted(policy);
	// Writing or deleting inside OpenCursor's own data folders asks in every mode but Full access (a denial still wins below).
	if (!unrestricted && (types.includes("edits") || types.includes("delete")) && pathsForCall(toolName, input, workspaceRoot).some((p) => isInsideAppData(p, workspaceRoot))) decision = "ask";
	for (const type of types) {
		const r = ruleFor(policy, type);
		for (const { decision: d } of decideAll(r, type, toolName, input, workspaceRoot, context, unrestricted)) {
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
export function deniedSubject(policy: ApprovalPolicy, toolName: string, input: any, workspaceRoot?: string, context?: ApprovalContext): string | undefined {
	for (const type of actionTypesForCall(toolName, input, workspaceRoot)) {
		const r = ruleFor(policy, type);
		// Report the subject a deny rule matched, not one that only fell through to a "deny" mode.
		const explicit = decideAll({ ...r, mode: "allow", allowlist: [] }, type, toolName, input, workspaceRoot, context).find((s) => s.decision === "deny");
		if (explicit) return explicit.subject;
		const hit = decideAll(r, type, toolName, input, workspaceRoot, context).find((s) => s.decision === "deny");
		if (hit) return hit.subject;
	}
	return undefined;
}
