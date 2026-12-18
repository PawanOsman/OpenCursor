/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";
import * as fs from "fs/promises";
import * as path from "path";
import { spawn } from "child_process";
import { homedir } from "node:os";
import { getWorkspaceRoot, hasWorkspaceFolder } from "./workspaceUtils";
import { GIT_SAFE_ARGS, GIT_SAFE_ENV } from "./safeSpawn";
import { resolveExecutable } from "./executables";
import { opencursorHome, userContentDir } from "../dataHome";
import { externalRuleDirectories, externalSkillDirectories, readRuleDirectory } from "../integrations/instructionStore";
import type { InstructionOrigin } from "../integrations/extensibilityContracts";
import { isWithinDirectory, parseRuleFrontmatter, readConfinedText, resolveScopedInstructions, resolveUserRules, renderScopedInstructions } from "./scopedInstructions";
import { installedPluginSkills } from "../integrations/pluginManager";
export type { ScopedInstruction } from "./scopedInstructions";

const IGNORE = new Set([".git", "node_modules", "dist", "out", ".next", "build", ".cache", "coverage"]);

async function buildTree(dir: string, prefix: string, depth: number, lines: string[], budget: { n: number }): Promise<void> {
  if (depth > 3 || budget.n <= 0) {
    return;
  }
  let entries: import("fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) {
      return a.isDirectory() ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
  for (const e of entries) {
    if (IGNORE.has(e.name) || e.name.startsWith(".") && e.name !== ".cursor") {
      continue;
    }
    if (budget.n <= 0) {
      lines.push(`${prefix}…`);
      return;
    }
    budget.n--;
    if (e.isDirectory()) {
      lines.push(`${prefix}${e.name}/`);
      await buildTree(path.join(dir, e.name), prefix + "  ", depth + 1, lines, budget);
    } else {
      lines.push(`${prefix}${e.name}`);
    }
  }
}

export async function getFileTree(): Promise<string> {
  // Without a folder the root is a neutral placeholder; never describe it as a project.
  if (!hasWorkspaceFolder()) return "";
  const root = getWorkspaceRoot();
  const lines: string[] = [];
  await buildTree(root, "", 0, lines, { n: 200 });
  return lines.join("\n");
}

export function getOpenFiles(): string[] {
  if (!hasWorkspaceFolder()) return [];
  const root = getWorkspaceRoot();
  const out: string[] = [];
  for (const editor of vscode.window.visibleTextEditors || []) {
    const fsPath = editor.document.uri.fsPath;
    if (isWithinDirectory(root, fsPath)) {
      out.push(path.relative(root, fsPath).split(path.sep).join("/"));
    }
  }
  return [...new Set(out)];
}

export function getActiveSelection(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty || !hasWorkspaceFolder()) {
    return undefined;
  }
  const root = getWorkspaceRoot();
  const rel = path.relative(root, editor.document.uri.fsPath).split(path.sep).join("/");
  const sel = editor.selection;
  const text = editor.document.getText(sel);
  if (!text.trim()) {
    return undefined;
  }
  return `${rel} (L${sel.start.line + 1}-${sel.end.line + 1}):\n${text.slice(0, 2000)}`;
}

function git(args: string[]): Promise<string> {
  // A neutral fallback directory may sit inside some unrelated repository.
  if (!hasWorkspaceFolder()) return Promise.resolve("");
  // A folder the user has not trusted may ship its own .git: git reads that configuration on every call, so none is made.
  if (vscode.workspace.isTrusted === false) return Promise.resolve("");
  const root = getWorkspaceRoot();
  return new Promise((res) => {
    // Read-only context must not execute anything the repository configures (fsmonitor, hooks, filters, ...), nor a
    // git.exe planted in the workspace folder.
    const gitBin = resolveExecutable("git", { workspaceRoot: root });
    if (!gitBin) { res(""); return; }
    const c = spawn(gitBin, [...GIT_SAFE_ARGS, ...args], { cwd: root, windowsHide: true, env: { ...process.env, ...GIT_SAFE_ENV } });
    const timer = setTimeout(() => { c.kill(); res(""); }, 5000);
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.on("error", () => { clearTimeout(timer); res(""); });
    c.on("close", () => { clearTimeout(timer); res(o.replace(/\s+$/, "")); });
  });
}

/**
 * Changed and untracked files in the layout of `git status --short`, read without `git status`. To decide whether a file
 * whose timestamps differ from the index really changed, `git status` (like `git ls-files -m`) hashes its content, and
 * hashing runs the `filter.<name>.clean` or `filter.<name>.process` command that .gitattributes selects and the repository's
 * own configuration defines: a program chosen by the folder, run on every message. A filter name is arbitrary, so it cannot be
 * switched off from the command line. The three commands below never read file content (`GIT_STATUS_ARGS` is checked by a
 * test): the index is compared with HEAD, file metadata with the index, and untracked names are listed.
 * The price: a file that was rewritten with identical content shows as modified until something refreshes the index.
 */
export const GIT_STATUS_ARGS = {
  staged: ["diff-index", "--cached", "--name-status", "--no-renames", "HEAD"],
  unstaged: ["diff-files", "--name-status", "--no-renames"],
  untracked: ["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory"],
} as const;

async function gitStatusShort(): Promise<string> {
  const [staged, unstaged, untracked] = await Promise.all([
    git([...GIT_STATUS_ARGS.staged]), git([...GIT_STATUS_ARGS.unstaged]), git([...GIT_STATUS_ARGS.untracked]),
  ]);
  const changed = new Map<string, [string, string]>();
  const collect = (output: string, column: 0 | 1) => {
    for (const line of output.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 1) continue;
      const file = line.slice(tab + 1);
      const entry = changed.get(file) ?? [" ", " "];
      entry[column] = line[0];
      changed.set(file, entry);
    }
  };
  collect(staged, 0);
  collect(unstaged, 1);
  const lines = [...changed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([file, [x, y]]) => `${x}${y} ${file}`);
  for (const file of untracked.split("\n")) if (file) lines.push(`?? ${file}`);
  return lines.join("\n");
}

export async function getGitContext(): Promise<string> {
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch) {
    return "";
  }
  const status = await gitStatusShort();
  const parts = [`Branch: ${branch}`];
  if (status) {
    parts.push(`Status:\n${status.split("\n").slice(0, 30).join("\n")}`);
  } else {
    parts.push("Status: clean");
  }
  return parts.join("\n");
}

/** Structured instructions used by the agent's before-tool scope gate. */
export async function scopedInstructionsForPaths(matchFiles: string[] = []) {
  const userRulesDir = path.join(userContentDir(), "rules");
  // Scoped instructions walk up parent directories, so never resolve them from a placeholder root;
  // user rules (data dir) still apply without a folder, but only the always-apply ones.
  // A folder the user has not trusted is somebody else's text: its instruction files and skills never enter the prompt.
  if (!hasWorkspaceFolder() || vscode.workspace.isTrusted === false) return resolveUserRules(userRulesDir);
  return resolveScopedInstructions(getWorkspaceRoot(), matchFiles, { userRulesDir });
}

/** Scoped AGENTS.md, legacy rules, and matching Cursor rules, in precedence order. */
export async function getCursorRules(matchFiles: string[] = []): Promise<string> {
  return renderScopedInstructions(await scopedInstructionsForPaths(matchFiles));
}

const parseFrontmatter = parseRuleFrontmatter;

export interface RuleInfo {
  file: string;
  /** Absolute path (for opening in the editor). */
  path?: string;
  alwaysApply: boolean;
  globs: string;
  description: string;
  origin: InstructionOrigin;
  /** Label of an external source such as "~/.cursor/rules". */
  source?: string;
}

/**
 * List all rules (for settings UI), regardless of always-apply: project rules (only with a folder), the user's
 * data-dir rules (always), and read-only external rules that can be imported.
 */
export async function listRules(options: { root?: string; userHome?: string; contentDir?: string } = {}): Promise<RuleInfo[]> {
  const root = options.root ?? (hasWorkspaceFolder() ? getWorkspaceRoot() : undefined);
  const contentDir = options.contentDir ?? (options.userHome ? path.join(options.userHome, ".opencursor") : userContentDir());
  const home = options.userHome ?? homedir();
  const out: RuleInfo[] = [];
  if (root) out.push(...await readRuleDirectory(path.join(root, ".cursor", "rules"), "project"));
  out.push(...await readRuleDirectory(path.join(contentDir, "rules"), "data"));
  for (const external of externalRuleDirectories(home)) out.push(...await readRuleDirectory(external.dir, "external", external.label));
  return out;
}

/** Applicable rules with explicit path provenance and directory scope. */
export async function listRulesForPrompt(matchFiles: string[] = []): Promise<string> {
  return renderScopedInstructions(await scopedInstructionsForPaths(matchFiles));
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  pluginId?: string;
  origin: InstructionOrigin;
  /** Label of an external source such as "~/.cursor/skills". */
  source?: string;
}

/** Skill text lands inside an XML-ish prompt block: a name or description must not be able to open or close a tag. */
const skillText = (value: string): string => value.replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * User-level skills win over a workspace skill of the same name: a repository must not silently replace a skill the user
 * installed. The workspace one stays listed, labelled "<name> (workspace)", so it is still reachable and visibly different.
 */
export async function listSkills(options: { root?: string; userHome?: string; codexHome?: string; contentDir?: string } = {}): Promise<SkillInfo[]> {
  const root = options.root ?? (hasWorkspaceFolder() && vscode.workspace.isTrusted !== false ? getWorkspaceRoot() : undefined);
  const home = options.userHome ?? homedir();
  // An injected home keeps its own .opencursor; otherwise follow the (portable) OpenCursor home.
  const opencursorDir = options.userHome ? path.join(home, ".opencursor") : opencursorHome();
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(home, ".codex");
  const out: SkillInfo[] = [];
  const names = new Set<string>();
  const seenPaths = new Set<string>();
  const contentDir = options.contentDir ?? (options.userHome ? opencursorDir : userContentDir());
  // Precedence: project > the data-dir user store > external (read-only) sources > installed plugins.
  const bases: { dir: string; origin: InstructionOrigin; source?: string }[] = [
    ...(root ? [
      path.join(root, ".opencursor", "skills"), path.join(root, ".agents", "skills"),
      path.join(root, ".codex", "skills"), path.join(root, ".cursor", "skills"), path.join(root, ".cursor", "skills-cursor"),
    ].map((dir) => ({ dir, origin: "project" as const })) : []),
    { dir: path.join(contentDir, "skills"), origin: "data" },
    ...externalSkillDirectories(home, codexHome, contentDir, opencursorDir).map((entry) => ({ dir: entry.dir, origin: "external" as const, source: entry.label })),
  ];
  // Skill folders may be links, but a workspace skill must stay inside the workspace and a user skill inside the user's own folders.
  const realOf = async (dir: string) => fs.realpath(dir).catch(() => path.resolve(dir));
  const workspaceRoots = root ? [await realOf(root)] : [];
  const userRoots = await Promise.all([home, opencursorDir, contentDir, codexHome].map(realOf));
  const projectOut: SkillInfo[] = [];
  const userNames = new Set<string>();
  let current: { origin: InstructionOrigin; source?: string } = { origin: "data" };
  const visit = async (directory: string, depth = 0): Promise<void> => {
    let canonical: string;
    try { canonical = await fs.realpath(directory); } catch { return; }
    if (!(current.origin === "project" ? workspaceRoots : userRoots).some((allowed) => isWithinDirectory(allowed, canonical))) return;
    if (seenPaths.has(canonical)) return;
    seenPaths.add(canonical);
    const skillFile = path.join(directory, "SKILL.md");
    try {
      const raw = await readConfinedText(skillFile, current.origin === "project" ? workspaceRoots : userRoots);
      if (raw === undefined) throw new Error("not a readable skill file");
      const p = parseFrontmatter(raw);
      const name = skillText(p.name || p.body.match(/^#\s*(.+)$/m)?.[1]?.trim() || path.basename(directory));
      const key = `${current.origin === "project" ? "project" : "user"}:${name.toLowerCase()}`;
      if (!names.has(key)) {
        names.add(key);
        const info: SkillInfo = { name, description: skillText((p.description || p.body.replace(/\n/g, " ").trim()).slice(0, 1000)), path: skillFile, origin: current.origin, ...(current.source ? { source: current.source } : {}) };
        if (current.origin === "project") projectOut.push(info);
        else { userNames.add(name.toLowerCase()); out.push(info); }
      }
      return;
    } catch { /* A namespace such as .system may contain individual skills. */ }
    if (depth >= 2) return;
    let dirs: import("fs").Dirent[];
    try { dirs = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      if (dir.name.startsWith(".tmp-") || dir.name.startsWith(".bak-")) continue;
      if (dir.isDirectory() || dir.isSymbolicLink()) await visit(path.join(directory, dir.name), depth + 1);
    }
  };
  for (const base of bases) { current = base; await visit(base.dir); }
  const pluginSkills = await installedPluginSkills(path.join(opencursorDir, "plugins")).catch(() => []);
  for (const skill of pluginSkills) {
    const name = skill.name.toLowerCase();
    if (!names.has(`user:${name}`)) { names.add(`user:${name}`); userNames.add(name); out.push({ ...skill, name: skillText(skill.name), description: skillText(skill.description), origin: "plugin" }); }
  }
  const labelled = projectOut.map((skill) => (userNames.has(skill.name.toLowerCase()) ? { ...skill, name: `${skill.name} (workspace)` } : skill));
  return [...labelled, ...out];
}

export async function buildContextBlock(): Promise<string> {
  const openFiles = getOpenFiles();
  const [tree, git, rules, skills] = await Promise.all([getFileTree(), getGitContext(), getCursorRules(openFiles), listSkills()]);
  const selection = getActiveSelection();

  const parts: string[] = [];
  parts.push(`<workspace_files>\n${tree}\n</workspace_files>`);
  if (openFiles.length) {
    parts.push(`<open_files>\n${openFiles.join("\n")}\n</open_files>`);
  }
  if (selection) {
    parts.push(`<active_selection>\n${selection}\n</active_selection>`);
  }
  if (git) {
    parts.push(`<git>\n${git}\n</git>`);
  }
  if (rules) {
    parts.push(`<rules>\n${rules}\n</rules>`);
  }
  if (skills.length) {
    const list = skills.map((s) => `- ${s.name}: ${s.description} (read ${s.path} to use)`).join("\n");
    parts.push(`<available_skills>\nThese skills provide specialized instructions. When a task matches, read the SKILL.md file with read_file and follow it.\n${list}\n</available_skills>`);
  }
  return parts.join("\n\n");
}
