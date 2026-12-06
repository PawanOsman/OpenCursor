/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import { trustedExe } from "./trustedExe";
import * as fs from "node:fs/promises";
import { DESKTOP_LIMITS, type GitCommit, type GitDiff, type GitFile, type GitFileStatus, type GitLog, type GitStatus } from "@opencursor/ui/shared/desktopApi";
import { fail, handle, int, opts, optStr, resolveInside, resolveRoot, type IpcHost } from "./ipcCommon";
import { hasNul } from "./fsApi";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { assertKnownRemoteRef } from "./ssh/remoteRoots";
import { remoteRawGit, remoteReadUntracked } from "./ssh/remoteGit";
import { confineRemote } from "./ssh/remoteFsApi";
import { parseRemoteRef } from "@opencursor/core/remote/ref";
import { getRemoteRuntime } from "@opencursor/core/remote/runtime";

/** Folder on the host a remote ref points at; a host with no folder chosen resolves to its home directory. */
const remoteRootPath = (ref: string): string => { const parsed = parseRemoteRef(ref)!; return getRemoteRuntime()?.resolveRoot(parsed.hostId, parsed.path) ?? parsed.path; };

const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "diff.external=", "-c", "core.pager=cat", "-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "log.showSignature=false", "-c", "gpg.program=", "-c", "core.hooksPath=/dev/null", "-c", "core.sshCommand=", "-c", "credential.helper=", "--no-optional-locks"];
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1", GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C" };
const UNTRACKED_LINE_BYTES = 256 * 1024;
const MAX_UNTRACKED_DIFFS = 200;
const UNTRACKED_DIFF_BUDGET_MS = 4000;
const FILTER_TTL_MS = 3000;

interface GitRun { stdout: string; stderr: string; code: number; overflow: boolean; missing: boolean }

/**
 * Names of the content filters (clean/smudge/process) that the repository's own config defines.
 * `--show-scope -z --name-only` prints "scope NUL name NUL" pairs.
 */
export function parseRepoFilterKeys(output: string): string[] {
  const fields = output.split("\0");
  const keys = new Set<string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i], name = fields[i + 1];
    if ((scope === "local" || scope === "worktree" || scope === "command") && /^filter\..+\.(clean|smudge|process)$/i.test(name)) keys.add(name);
  }
  return [...keys];
}
const filterCache = new Map<string, { at: number; env: Record<string, string> }>();
/**
 * Git runs a repository-configured clean filter (selected by .gitattributes) whenever it compares the
 * working tree with HEAD, which would run a hostile folder's command. Config in the repository itself is
 * therefore neutralised for every call (the user's global config, e.g. git-lfs, is left alone).
 */
async function filterOverrides(cwd: string): Promise<Record<string, string>> {
  const hit = filterCache.get(cwd);
  if (hit && Date.now() - hit.at < FILTER_TTL_MS) return hit.env;
  const run = await rawGit(cwd, ["config", "--show-scope", "--name-only", "-z", "--get-regexp", "^filter[.]"], 1024 * 1024, {});
  const keys = run.code === 0 ? parseRepoFilterKeys(run.stdout) : [];
  const env: Record<string, string> = {};
  if (keys.length) {
    env.GIT_CONFIG_COUNT = String(keys.length * 2);
    keys.forEach((key, index) => {
      const subsection = key.slice(0, key.lastIndexOf("."));
      env[`GIT_CONFIG_KEY_${index * 2}`] = key; env[`GIT_CONFIG_VALUE_${index * 2}`] = "";
      env[`GIT_CONFIG_KEY_${index * 2 + 1}`] = `${subsection}.required`; env[`GIT_CONFIG_VALUE_${index * 2 + 1}`] = "false";
    });
  }
  filterCache.set(cwd, { at: Date.now(), env });
  return env;
}

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<GitRun> {
  return rawGit(cwd, [...SAFE, ...args], maxBuffer, await filterOverrides(cwd));
}
function rawGit(cwd: string, args: string[], maxBuffer: number, extraEnv: Record<string, string>): Promise<GitRun> {
  // A remote workspace reference is the "cwd": the same commands run on the host over ssh.
  if (isRemoteRef(cwd)) return remoteRawGit(cwd, args, maxBuffer, { ...GIT_ENV, ...extraEnv });
  return new Promise((resolve, reject) => {
    execFile(trustedExe("git"), args, { cwd, timeout: DESKTOP_LIMITS.gitTimeoutMs, maxBuffer, windowsHide: true, shell: false, encoding: "utf8", env: { ...process.env, ...GIT_ENV, ...extraEnv } },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr, code: 0, overflow: false, missing: false });
        const e = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stdout?: string; stderr?: string };
        if (e.code === "ENOENT") return resolve({ stdout: "", stderr: "", code: -1, overflow: false, missing: true });
        if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ stdout: String(e.stdout ?? ""), stderr: "", code: 0, overflow: true, missing: false });
        if (e.killed || e.signal === "SIGTERM") return reject(new Error("[TIMEOUT] Git took too long"));
        resolve({ stdout: String(stdout ?? e.stdout ?? ""), stderr: String(stderr ?? e.stderr ?? ""), code: typeof e.code === "number" ? e.code : 1, overflow: false, missing: false });
      });
  });
}

// ---------------------------------------------------------------- parsers (pure)

export interface ParsedBranch { branch: string | null; detached: boolean; noCommits: boolean }
export function parseBranchHeader(line: string): ParsedBranch {
  const text = line.replace(/^## /, "");
  const initial = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(text);
  if (initial) return { branch: initial[1], detached: false, noCommits: true };
  if (/^HEAD \(no branch\)/.test(text)) return { branch: null, detached: true, noCommits: false };
  const end = text.search(/\.\.\.|\s\[/);
  return { branch: end < 0 ? text : text.slice(0, end), detached: false, noCommits: false };
}
const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
export function statusOf(xy: string): GitFileStatus {
  if (xy === "??") return "untracked";
  if (CONFLICTS.has(xy)) return "conflicted";
  if (xy[0] === "R" || xy[1] === "R" || xy[0] === "C" || xy[1] === "C") return "renamed";
  if (xy[0] === "A") return "added";
  if (xy[0] === "D" || xy[1] === "D") return "deleted";
  return "modified";
}
/** `status --porcelain=v1 -b -z` -> branch + files (paths are repository-root relative; `prefix` is stripped). */
export function parsePorcelain(output: string, prefix = ""): { branch: ParsedBranch | undefined; files: GitFile[] } {
  const fields = output.split("\0");
  let branch: ParsedBranch | undefined;
  const files: GitFile[] = [];
  const strip = (p: string) => prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    if (field.startsWith("## ")) { branch = parseBranchHeader(field); continue; }
    if (field.length < 4 || field[2] !== " ") continue;
    const xy = field.slice(0, 2);
    const filePath = field.slice(3);
    let oldPath: string | undefined;
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") oldPath = fields[++i];
    if (xy === "!!") continue;
    if (prefix && !filePath.startsWith(prefix)) continue;
    const file: GitFile = { path: strip(filePath), status: statusOf(xy), added: 0, removed: 0 };
    if (oldPath) file.oldPath = strip(oldPath);
    files.push(file);
  }
  return { branch, files };
}
/** `diff --numstat -z`: "a\tr\tpath\0" or, for renames, "a\tr\t\0old\0new\0". */
export function parseNumstat(output: string): Map<string, { added: number; removed: number; binary: boolean }> {
  const out = new Map<string, { added: number; removed: number; binary: boolean }>();
  const fields = output.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(fields[i]);
    if (!match) continue;
    let filePath = match[3];
    if (filePath === "") { i += 2; filePath = fields[i] ?? ""; }
    if (!filePath) continue;
    const binary = match[1] === "-";
    out.set(filePath, { added: binary ? 0 : Number(match[1]), removed: binary ? 0 : Number(match[2]), binary });
  }
  return out;
}
export function parseLog(output: string): GitCommit[] {
  return output.split("\n").filter(Boolean).map(line => {
    const [sha = "", author = "", when = "", ...subject] = line.split("\t");
    return { sha, author, when, subject: subject.join("\t") };
  }).filter(commit => commit.sha);
}
/** Unified diff that shows a whole new file as additions. */
export function syntheticAddition(relPath: string, text: string, binary: boolean): string {
  const header = `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n`;
  if (binary) return `${header}Binary files /dev/null and b/${relPath} differ\n`;
  if (!text) return `${header}`;
  const lines = text.split("\n");
  const noEol = !text.endsWith("\n");
  if (!noEol) lines.pop();
  return `${header}--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join("\n")}\n${noEol ? "\\ No newline at end of file\n" : ""}`;
}
export function truncateDiff(text: string, limit: number): { diff: string; truncated: boolean } {
  if (text.length <= limit) return { diff: text, truncated: false };
  const cut = text.lastIndexOf("\n", limit);
  return { diff: text.slice(0, cut > 0 ? cut + 1 : limit), truncated: true };
}

// ---------------------------------------------------------------- operations

interface RepoInfo { repo: boolean; prefix: string; missing?: boolean }
async function repoInfo(root: string): Promise<RepoInfo> {
  const run = await git(root, ["rev-parse", "--show-toplevel", "--show-prefix"]);
  if (run.missing) return { repo: false, prefix: "", missing: true };
  if (run.code !== 0) return { repo: false, prefix: "" };
  const lines = run.stdout.split("\n");
  return { repo: true, prefix: (lines[1] ?? "").trim() };
}
async function hasHead(root: string): Promise<boolean> { return (await git(root, ["rev-parse", "--verify", "-q", "HEAD"])).code === 0; }
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/**
 * What the working tree is compared with: HEAD, or in a repository without commits the empty tree, so
 * edits made after staging still show (`--cached` would show the stale index). SHA-256 repositories keep `--cached`.
 */
async function diffBase(root: string, head: boolean): Promise<string> {
  if (head) return "HEAD";
  return (await git(root, ["rev-parse", "--show-object-format"])).stdout.trim() === "sha256" ? "--cached" : EMPTY_TREE_SHA1;
}

async function readUntracked(root: string, rel: string): Promise<{ text: string; binary: boolean } | undefined> {
  if (isRemoteRef(root)) return remoteReadUntracked(root, rel, UNTRACKED_LINE_BYTES);
  try {
    const file = await resolveInside(root, rel);
    const handle = await fs.open(file.abs, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile()) return undefined;
      const buffer = Buffer.alloc(Math.min(info.size, UNTRACKED_LINE_BYTES));
      const { bytesRead } = buffer.length ? await handle.read(buffer, 0, buffer.length, 0) : { bytesRead: 0 };
      const head = buffer.subarray(0, bytesRead);
      return hasNul(head) ? { text: "", binary: true } : { text: head.toString("utf8"), binary: false };
    } finally { await handle.close().catch(() => undefined); }
  } catch { return undefined; }
}
function countLines(text: string): number {
  if (!text) return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

export async function gitStatus(root: string): Promise<GitStatus> {
  const info = await repoInfo(root);
  if (info.missing) return { repo: false, files: [], error: "git_not_found" };
  if (!info.repo) return { repo: false, files: [] };
  const run = await git(root, ["status", "--porcelain=v1", "-b", "-z", "--untracked-files=all", "--", "."]);
  if (run.code !== 0 && !run.stdout) return { repo: true, files: [], error: "git_failed" };
  const { branch, files } = parsePorcelain(run.stdout, info.prefix);
  const numstat = await git(root, ["diff", await diffBase(root, !branch?.noCommits), "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", "--relative"]);
  const counts = parseNumstat(numstat.stdout);
  let truncated = files.length > DESKTOP_LIMITS.gitFiles;
  const limited = truncated ? files.slice(0, DESKTOP_LIMITS.gitFiles) : files;
  const untracked: GitFile[] = [];
  for (const file of limited) {
    const count = counts.get(file.path);
    if (count) { file.added = count.added; file.removed = count.removed; if (count.binary) file.binary = true; }
    else if (file.status === "untracked") untracked.push(file);
  }
  for (let i = 0; i < untracked.length && i < 200; i += 16) {
    await Promise.all(untracked.slice(i, i + 16).map(async file => {
      const data = await readUntracked(root, file.path);
      if (!data) return;
      if (data.binary) file.binary = true; else file.added = countLines(data.text);
    }));
  }
  return { repo: true, branch: branch ? branch.branch : null, detached: branch?.detached || undefined, files: limited, ...(truncated ? { truncated: true } : {}) };
}

export async function gitDiff(root: string, relPath: string): Promise<GitDiff> {
  const info = await repoInfo(root);
  if (info.missing) fail("GIT_FAILED", "Git is not installed");
  if (!info.repo) fail("NOT_A_REPO", "Not a Git repository");
  const spec = relPath || ".";
  const head = await hasHead(root);
  const tracked = await git(root, ["diff", await diffBase(root, head), "--no-color", "--no-ext-diff", "--no-textconv", "--relative", "-M", "--", spec], 4 * 1024 * 1024);
  let text = tracked.stdout;
  let truncated = tracked.overflow;
  const others = await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", spec]);
  const names = others.stdout.split("\0").filter(Boolean);
  if (others.overflow) truncated = true;
  // A folder full of untracked files (a node_modules without .gitignore) must not keep the main process reading.
  const deadline = Date.now() + UNTRACKED_DIFF_BUDGET_MS;
  let handled = 0;
  for (const name of names) {
    if (text.length >= DESKTOP_LIMITS.gitDiffBytes || handled >= MAX_UNTRACKED_DIFFS || Date.now() > deadline) { truncated = true; break; }
    handled++;
    const data = await readUntracked(root, name);
    if (data) text += syntheticAddition(name, data.text, data.binary);
  }
  const cut = truncateDiff(text, DESKTOP_LIMITS.gitDiffBytes);
  return { diff: cut.diff, truncated: truncated || cut.truncated };
}

export async function gitLog(root: string, count: number): Promise<GitLog> {
  const info = await repoInfo(root);
  if (info.missing || !info.repo) return { commits: [], error: "not_a_repository" };
  if (!(await hasHead(root))) return { commits: [], error: "no_commits" };
  const run = await git(root, ["log", `-n${count}`, "--no-color", "--no-show-signature", "--no-ext-diff", "--no-textconv", "--pretty=format:%h%x09%an%x09%ar%x09%s"]);
  if (run.code !== 0) return { commits: [], error: "no_commits" };
  return { commits: parseLog(run.stdout) };
}

export function registerGitApi(host: IpcHost): void {
  const rootOf = async (value: unknown) => isRemoteRef(value) ? assertKnownRemoteRef(value) : resolveRoot(host, value);
  handle(host, "desktop:git:status", async (_event, raw) => gitStatus(await rootOf(opts(raw).root)));
  handle(host, "desktop:git:diff", async (_event, raw) => {
    const o = opts(raw);
    const root = await rootOf(o.root);
    const relPath = optStr(o.path, "path");
    const resolved = relPath ? (isRemoteRef(root) ? confineRemote(remoteRootPath(root), relPath) : await resolveInside(root, relPath, false)) : { rel: "" };
    return gitDiff(root, resolved.rel);
  });
  handle(host, "desktop:git:log", async (_event, raw) => {
    const o = opts(raw);
    const count = o.count === undefined ? 20 : int(o.count, "count", 1, DESKTOP_LIMITS.gitLogMax);
    return gitLog(await rootOf(o.root), count);
  });
}
