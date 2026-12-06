/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Creation, discovery and import of user-level and project-level rules and skills.
 *
 * - "user" scope lives in the data dir (`userContentDir()`): `<content>/skills/<slug>/SKILL.md`, `<content>/rules/<slug>.md`.
 *   It works without any open folder.
 * - "project" scope lives in the folder: `<root>/.cursor/skills/<slug>/SKILL.md`, `<root>/.cursor/rules/<slug>.md`.
 * - Legacy and foreign locations (`~/.cursor`, `~/.claude`, `~/.agents`, `~/.codex`, `~/.opencursor` when it is not the
 *   data dir) are read-only "external" sources that can be imported (copied) into the data dir.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { assertRealPathInside, isWithinDirectory, parseRuleFrontmatter } from "../context/scopedInstructions";
import type { InstructionOrigin, InstructionScope } from "./extensibilityContracts";
import { importSkillFolder, type ConflictMode, type InstallResult } from "./skillArchive";

export const INSTRUCTION_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function slugifyInstruction(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 64).replace(/[-_]+$/, "");
}

export interface RuleEntry { file: string; path: string; alwaysApply: boolean; globs: string; description: string; origin: InstructionOrigin; source?: string; }

export interface CreateInstructionInput {
  kind: "rule" | "skill";
  name: string;
  scope: InstructionScope;
  description?: string;
  alwaysApply?: boolean;
  globs?: string;
  /** Workspace folder; required for project scope. */
  root?: string;
  /** User content directory (userContentDir()). */
  contentDir: string;
}

export function instructionBase(kind: "rule" | "skill", scope: InstructionScope, input: { root?: string; contentDir: string }): string {
  if (scope === "project") {
    if (!input.root) throw new Error("Open a folder to create project-level items.");
    return path.join(input.root, ".cursor", kind === "rule" ? "rules" : "skills");
  }
  return path.join(input.contentDir, kind === "rule" ? "rules" : "skills");
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const yamlScalar = (value: string) => (/^[\w][\w .,/()-]*$/.test(value) ? value : JSON.stringify(value));

export function ruleTemplate(title: string, options: { description?: string; alwaysApply?: boolean; globs?: string }): string {
  const globs = options.globs ? oneLine(options.globs) : "";
  return `---\ndescription: ${options.description ? yamlScalar(oneLine(options.description)) : ""}\nglobs: ${globs}\nalwaysApply: ${options.alwaysApply ? "true" : "false"}\n---\n\n# ${oneLine(title)}\n\nWrite the rule content here.\n`;
}

export function skillTemplate(slug: string, title: string, description?: string): string {
  const text = description ? oneLine(description) : "Describe when the agent should use this skill.";
  return `---\nname: ${slug}\ndescription: ${yamlScalar(text)}\n---\n\n# ${oneLine(title)}\n\nInstructions for the agent.\n`;
}

/** Create a rule or skill. An existing file is never overwritten (`created:false`). */
export async function createInstruction(input: CreateInstructionInput): Promise<{ path: string; created: boolean; slug: string }> {
  if (!input.name || !input.name.trim()) throw new Error("A name is required.");
  const slug = slugifyInstruction(input.name);
  if (!slug || !INSTRUCTION_SLUG.test(slug)) throw new Error("Use letters, digits, hyphens or underscores in the name.");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug)) throw new Error("That name is reserved on Windows; choose another.");
  const base = instructionBase(input.kind, input.scope, input);
  const file = input.kind === "rule" ? path.join(base, `${slug}.md`) : path.join(base, slug, "SKILL.md");
  if (!isWithinDirectory(base, file)) throw new Error("Invalid name.");
  // A repository can ship .cursor (or .cursor/skills, or the skill folder) as a link: never create anything through it.
  if (input.scope === "project") await assertRealPathInside(input.root!, path.dirname(file));
  await fs.mkdir(path.dirname(file), { recursive: true });
  const content = input.kind === "rule"
    ? ruleTemplate(input.name, { description: input.description, alwaysApply: input.alwaysApply, globs: input.globs })
    : skillTemplate(slug, input.name, input.description);
  try {
    await fs.writeFile(file, content, { encoding: "utf8", flag: "wx" });
    return { path: file, created: true, slug };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { path: file, created: false, slug };
    throw error;
  }
}

// --- Discovery -----------------------------------------------------------------------------------------------------

export async function readRuleDirectory(dir: string, origin: InstructionOrigin, source?: string): Promise<RuleEntry[]> {
  const out: RuleEntry[] = [];
  let files: string[] = [];
  try { files = (await fs.readdir(dir)).sort(); } catch { return out; }
  for (const file of files) {
    if (!/\.mdc?$/.test(file)) continue;
    try {
      const full = path.join(dir, file);
      if (!(await fs.stat(full)).isFile()) continue;
      const parsed = parseRuleFrontmatter(await fs.readFile(full, "utf8"));
      out.push({ file, path: full, alwaysApply: parsed.alwaysApply, globs: parsed.globs, description: parsed.description, origin, source });
    } catch { /* skip */ }
  }
  return out;
}

export interface ExternalDirectory { dir: string; label: string; }

export function externalRuleDirectories(home: string): ExternalDirectory[] {
  return [
    { dir: path.join(home, ".cursor", "rules"), label: "~/.cursor/rules" },
    { dir: path.join(home, ".claude", "rules"), label: "~/.claude/rules" },
  ];
}

/** Read-only skill sources outside the data dir, in precedence order. `legacyOpencursor` is omitted when it is the data dir. */
export function externalSkillDirectories(home: string, codexHome: string, contentDir: string, opencursorDir: string): ExternalDirectory[] {
  const sameDir = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  return [
    ...(sameDir(opencursorDir, contentDir) ? [] : [{ dir: path.join(opencursorDir, "skills"), label: "~/.opencursor/skills" }]),
    { dir: path.join(home, ".agents", "skills"), label: "~/.agents/skills" },
    { dir: path.join(codexHome, "skills"), label: "~/.codex/skills" },
    { dir: path.join(home, ".cursor", "skills"), label: "~/.cursor/skills" },
    { dir: path.join(home, ".claude", "skills"), label: "~/.claude/skills" },
  ];
}

/** Import (copy) an external rule file into `<content>/rules`. The source is never modified. */
export async function importExternalRule(file: string, contentDir: string, overwrite: ConflictMode): Promise<{ installed?: string; skipped?: string; error?: string }> {
  const base = path.join(contentDir, "rules");
  let stem = slugifyInstruction(path.basename(file).replace(/\.mdc?$/, ""));
  if (!stem) stem = "rule";
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 512 * 1024) return { error: "Only regular rule files up to 512 KiB can be imported." };
    const data = await fs.readFile(file);
    await fs.mkdir(base, { recursive: true });
    let name = `${stem}.md`;
    const taken = async (n: string) => fs.lstat(path.join(base, n)).then(() => true, () => false);
    if (await taken(name)) {
      if (overwrite === "skip") return { skipped: name };
      if (overwrite === "rename") {
        for (let i = 2; i < 1000 && await taken(name); i++) name = `${stem}-${i}.md`;
      }
    }
    const target = path.join(base, name);
    if (!isWithinDirectory(base, target)) return { error: "Invalid file name." };
    await fs.writeFile(target, data);
    return { installed: target };
  } catch (error) { return { error: (error as Error).message }; }
}

export async function importExternalSkill(skillFile: string, contentDir: string, overwrite: ConflictMode, trash?: (dir: string) => Promise<void>): Promise<InstallResult> {
  return importSkillFolder(skillFile, path.join(contentDir, "skills"), overwrite, trash);
}

/** True when `folder` is `<base>/<name>` for a skills directory the user owns (data dir or project), never an external one. */
export function isDeletableSkillFolder(folder: string, contentDir: string, root?: string): boolean {
  const resolved = path.resolve(folder);
  const bases = [path.join(contentDir, "skills"), ...(root ? [path.join(root, ".cursor", "skills"), path.join(root, ".opencursor", "skills"), path.join(root, ".agents", "skills")] : [])];
  return bases.some((base) => path.dirname(resolved).toLowerCase() === path.resolve(base).toLowerCase());
}
