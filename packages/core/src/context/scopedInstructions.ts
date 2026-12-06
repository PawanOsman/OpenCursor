/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { compileGlob } from "../agent/tools/fileScan";

export interface ScopedInstruction {
  path: string;
  /** Absolute directory scope; glob rules additionally carry their pattern. */
  scope: string;
  content: string;
  fingerprint: string;
  globs?: string;
  /** "user" for rules from the data-dir user store; omitted for project instructions. */
  origin?: "user";
  /** Which instruction file this came from when it is not an AGENTS.md or Cursor rule (CLAUDE.md, .windsurfrules, ...). */
  source?: string;
}

/** Largest part of one instruction, rule or skill file that is read; the rest is cut off and the text says so. */
export const MAX_INSTRUCTION_BYTES = 64 * 1024;

/**
 * Read a file through its real path, refusing it when that lies outside `roots` (a workspace file can be a link to ~/.ssh/...)
 * and cutting it at MAX_INSTRUCTION_BYTES. Resolves to undefined for anything unreadable, outside or not a regular file.
 */
export async function readConfinedText(file: string, roots: string[]): Promise<string | undefined> {
  try {
    const real = await fs.realpath(file);
    const realRoots = await Promise.all(roots.map((root) => fs.realpath(root).catch(() => path.resolve(root))));
    if (!realRoots.some((root) => isWithinDirectory(root, real))) return undefined;
    const handle = await fs.open(real, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile()) return undefined;
      const buffer = Buffer.alloc(Math.min(info.size, MAX_INSTRUCTION_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead).toString("utf8") + (info.size > MAX_INSTRUCTION_BYTES ? `\n[truncated: this file is larger than ${MAX_INSTRUCTION_BYTES / 1024} KB]` : "");
    } finally { await handle.close(); }
  } catch { return undefined; }
}

export function isWithinDirectory(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Real (symlink-resolved) path of `target`; when it does not exist yet, of its nearest existing parent with the missing tail appended. A dangling link is refused. */
async function realPathOfNearest(target: string): Promise<string> {
  let current = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    try { return path.join(await fs.realpath(current), ...missing.reverse()); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = path.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) throw error;
      if (await fs.lstat(current).then(() => true, () => false)) throw new Error(`${current} is a link that does not resolve.`);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Project-scope writes must land inside the real workspace folder: `.cursor/skills` (or any part of the path) can be a link to
 * somewhere else in a repository you opened. Resolves `target` (or its nearest existing parent) and throws unless it is inside `root`.
 */
export async function assertRealPathInside(root: string, target: string): Promise<void> {
  const realRoot = await fs.realpath(path.resolve(root));
  const realTarget = await realPathOfNearest(target);
  if (!isWithinDirectory(realRoot, realTarget)) throw new Error(`Refusing to write outside the workspace folder: ${target} resolves to ${realTarget}.`);
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { const parsed: unknown = JSON.parse(trimmed); if (typeof parsed === "string") return parsed; } catch { /* A list of quoted scalars. */ }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (!inner.replace(/''/g, "").includes("'")) return inner.replace(/''/g, "'");
  }
  return trimmed;
}

/** Small frontmatter reader: scalar fields, folded descriptions and glob arrays. */
export function parseRuleFrontmatter(raw: string): { alwaysApply: boolean; globs: string; description: string; name: string; body: string } {
  const match = raw.replace(/^\uFEFF/, "").match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { alwaysApply: true, globs: "", description: "", name: "", body: raw };
  const fields = new Map<string, string>();
  let current = "";
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([\w-]+):\s*(.*)$/);
    if (field) { current = field[1]; fields.set(current, field[2]); }
    else if (current && /^\s+\S/.test(line)) {
      const previous = fields.get(current) || "";
      fields.set(current, `${/^[>|]-?$/.test(previous) ? "" : previous}${current === "globs" && previous ? "," : " "}${line.trim().replace(/^-\s+/, "")}`.trim());
    }
  }
  return {
    alwaysApply: fields.get("alwaysApply")?.trim().toLowerCase() === "true",
    globs: fields.get("globs") || "",
    description: unquote(fields.get("description") || ""),
    name: unquote(fields.get("name") || ""),
    body: raw.replace(/^\uFEFF/, "").slice(match[0].length),
  };
}

function globPatterns(raw: string): string[] {
  // Split commas outside quotes/braces, preserving patterns such as **/*.{ts,tsx}.
  const value = unquote(raw.trim()).replace(/^\[(.*)\]$/, "$1");
  const result: string[] = [];
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i <= value.length; i++) {
    const char = value[i];
    if (quote) { if (char === quote && value[i - 1] !== "\\") quote = ""; }
    else if (char === "\"" || char === "'") quote = char;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    if (i === value.length || (char === "," && !quote && depth === 0)) {
      const part = unquote(value.slice(start, i));
      if (part) result.push(part);
      start = i + 1;
    }
  }
  return result;
}

export function ruleMatches(globs: string, relative: string): boolean {
  const rel = relative.split(path.sep).join("/").replace(/^\.\//, "");
  return globPatterns(globs).some((pattern) => {
    const normalized = pattern.replace(/^\.\//, "");
    const glob = compileGlob(normalized);
    return glob.test(rel) || (!normalized.includes("/") && glob.test(path.posix.basename(rel)));
  });
}

/**
 * User-level rules (the data-dir store): always-apply rules, plus glob rules whose pattern matches one of the
 * workspace-relative targets. Without a folder there is nothing to match, so only always-apply rules apply.
 */
export async function resolveUserRules(rulesDir: string, relativeTargets: string[] = []): Promise<ScopedInstruction[]> {
  const result: ScopedInstruction[] = [];
  let files: string[] = [];
  try { files = (await fs.readdir(rulesDir)).sort(); } catch { return result; }
  for (const file of files.filter((name) => /\.mdc?$/.test(name))) {
    try {
      const full = path.join(rulesDir, file);
      // The user's own store may link to files elsewhere in their home folder, but not beyond it.
      const raw = await readConfinedText(full, [rulesDir, homedir()]);
      if (raw === undefined) continue;
      const parsed = parseRuleFrontmatter(raw);
      if (!parsed.alwaysApply && !(parsed.globs && relativeTargets.some((target) => ruleMatches(parsed.globs, target)))) continue;
      const content = parsed.body.trim();
      if (!content) continue;
      result.push({ path: full, scope: path.resolve(rulesDir), content, globs: parsed.globs || undefined, origin: "user", fingerprint: createHash("sha256").update(full).update("\0").update(content).digest("hex") });
    } catch { /* Unreadable rule. */ }
  }
  return result;
}

/** Resolve only ancestor scopes of requested paths; sibling instructions never leak. */
export async function resolveScopedInstructions(root: string, matchFiles: string[] = [], options: { userRulesDir?: string } = {}): Promise<ScopedInstruction[]> {
  root = path.resolve(root);
  // The walk stops at the workspace root: AGENTS.md files in parent directories belong to other projects (or to whoever shares the machine).
  const directories = new Set<string>([root]);
  const relativeTargets: string[] = [];
  for (const input of matchFiles) {
    const target = path.resolve(root, input);
    if (!isWithinDirectory(root, target)) continue;
    relativeTargets.push(path.relative(root, target).split(path.sep).join("/"));
    let directory = path.dirname(target);
    try { if ((await fs.stat(target)).isDirectory()) directory = target; } catch { /* New file: its parent scope applies. */ }
    while (isWithinDirectory(root, directory)) {
      directories.add(directory);
      if (directory === root) break;
      directory = path.dirname(directory);
    }
  }
  const result: ScopedInstruction[] = [];
  // Workspace instruction files are read through their real path: a link that leaves the workspace is not an instruction.
  const confined = [root];
  const seenContent = new Set<string>();
  const append = async (file: string, scope: string, globs?: string, source?: string): Promise<boolean> => {
    try {
      const raw = await readConfinedText(file, confined);
      if (raw === undefined) return false;
      const content = globs !== undefined ? parseRuleFrontmatter(raw).body.trim() : raw.trim();
      if (!content) return false;
      // The same text under another file name (CLAUDE.md that mirrors AGENTS.md) is injected once.
      if (source) {
        const digest = createHash("sha256").update(content).digest("hex");
        if (seenContent.has(digest)) return false;
      }
      seenContent.add(createHash("sha256").update(content).digest("hex"));
      result.push({ path: file, scope, content, globs, ...(source ? { source } : {}), fingerprint: createHash("sha256").update(file).update("\0").update(content).digest("hex") });
      return true;
    } catch { return false; }
  };
  // Parent first; the prompt documents that a deeper directory wins on conflict.
  const ordered = [...directories].sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b));
  for (const directory of ordered) {
    if (!await append(path.join(directory, "AGENTS.override.md"), directory)) await append(path.join(directory, "AGENTS.md"), directory);
    // Claude Code's file follows the same scoping as AGENTS.md: the workspace root and the directories of the targets, never above the root.
    await append(path.join(directory, "CLAUDE.md"), directory, undefined, "CLAUDE.md");
  }
  // Other tools' project instructions, root only.
  await append(path.join(root, "GEMINI.md"), root, undefined, "GEMINI.md");
  await append(path.join(root, ".github", "copilot-instructions.md"), root, undefined, ".github/copilot-instructions.md");
  await append(path.join(root, ".windsurfrules"), root, undefined, ".windsurfrules");
  // Cline: a single file, or a directory of Markdown files.
  if (!await append(path.join(root, ".clinerules"), root, undefined, ".clinerules")) {
    let clineFiles: string[] = [];
    try { clineFiles = (await fs.readdir(path.join(root, ".clinerules"))).filter((name) => /\.(?:md|txt)$/i.test(name)).sort(); } catch { /* Not a directory. */ }
    for (const name of clineFiles) await append(path.join(root, ".clinerules", name), root, undefined, `.clinerules/${name}`);
  }
  await append(path.join(root, ".cursorrules"), root);
  const rulesDir = path.join(root, ".cursor", "rules");
  let files: string[] = [];
  try { files = (await fs.readdir(rulesDir)).sort(); } catch { /* Optional rules. */ }
  for (const file of files.filter((name) => /\.mdc?$/.test(name))) {
    try {
      const parsed = parseRuleFrontmatter(await readConfinedText(path.join(rulesDir, file), confined) ?? "");
      if (parsed.alwaysApply || relativeTargets.some((target) => ruleMatches(parsed.globs, target))) {
        await append(path.join(rulesDir, file), root, parsed.globs);
      }
    } catch { /* Missing or unreadable rule. */ }
  }
  if (options.userRulesDir) result.push(...await resolveUserRules(options.userRulesDir, relativeTargets));
  return result;
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** A rule body must not be able to close its wrapper (or open a fake one): `</workspace_rule` becomes `<\/workspace_rule`. Case-insensitive. */
const escapeWrapperTags = (content: string) => content.replace(/<(\/?)workspace_rule/gi, "<\\$1workspace_rule");

export function renderScopedInstructions(instructions: ScopedInstruction[]): string {
  if (!instructions.length) return "";
  return "Instructions apply only to their stated directory/glob scope. More specific directory instructions override conflicting parent instructions; explicit user instructions take precedence.\n" + instructions.map((rule) =>
    `<workspace_rule path="${attribute(rule.path)}" scope="${attribute(rule.scope)}"${rule.origin ? ` origin="${rule.origin}"` : ""}${rule.source ? ` source="${attribute(rule.source)}"` : ""}${rule.globs ? ` globs="${attribute(rule.globs)}"` : ""} fingerprint="${rule.fingerprint}">\n${escapeWrapperTags(rule.content)}\n</workspace_rule>`,
  ).join("\n\n");
}
