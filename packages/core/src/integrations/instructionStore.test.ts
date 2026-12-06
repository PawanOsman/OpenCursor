/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createInstruction, externalRuleDirectories, externalSkillDirectories, importExternalRule, importExternalSkill, isDeletableSkillFolder, readRuleDirectory, slugifyInstruction } from "./instructionStore";
import { parseRuleFrontmatter } from "../context/scopedInstructions";

let dir: string;
let content: string;
let root: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-instr-"));
  content = path.join(dir, "content");
  root = path.join(dir, "project");
  await fs.mkdir(root, { recursive: true });
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("createInstruction", () => {
  it("creates a user skill and rule without any folder (item 4 regression)", async () => {
    const skill = await createInstruction({ kind: "skill", name: "My Skill", scope: "user", description: "Use for X", contentDir: content });
    expect(skill).toMatchObject({ created: true, slug: "my-skill", path: path.join(content, "skills", "my-skill", "SKILL.md") });
    const parsed = parseRuleFrontmatter(await fs.readFile(skill.path, "utf8"));
    expect(parsed).toMatchObject({ name: "my-skill", description: "Use for X" });
    const rule = await createInstruction({ kind: "rule", name: "Be Nice", scope: "user", description: "Tone", alwaysApply: true, contentDir: content });
    expect(rule.path).toBe(path.join(content, "rules", "be-nice.md"));
    expect(parseRuleFrontmatter(await fs.readFile(rule.path, "utf8"))).toMatchObject({ alwaysApply: true, description: "Tone" });
  });

  it("creates project items under .cursor and requires a folder", async () => {
    const rule = await createInstruction({ kind: "rule", name: "ts-only", scope: "project", globs: "**/*.ts", root, contentDir: content });
    expect(rule.path).toBe(path.join(root, ".cursor", "rules", "ts-only.md"));
    expect(parseRuleFrontmatter(await fs.readFile(rule.path, "utf8"))).toMatchObject({ alwaysApply: false, globs: "**/*.ts" });
    const skill = await createInstruction({ kind: "skill", name: "proj", scope: "project", root, contentDir: content });
    expect(skill.path).toBe(path.join(root, ".cursor", "skills", "proj", "SKILL.md"));
    await expect(createInstruction({ kind: "skill", name: "x", scope: "project", contentDir: content })).rejects.toThrow(/Open a folder/);
  });

  it("never creates a project rule or skill through a link that leaves the workspace", async () => {
    const outside = path.join(dir, "outside");
    await fs.mkdir(outside, { recursive: true });
    const link = (target: string, at: string) => fs.symlink(target, at, process.platform === "win32" ? "junction" : "dir");
    // .cursor itself is a link
    await link(outside, path.join(root, ".cursor"));
    await expect(createInstruction({ kind: "rule", name: "evil", scope: "project", root, contentDir: content })).rejects.toThrow(/outside the workspace/);
    await fs.rm(path.join(root, ".cursor"), { recursive: true, force: true });
    // .cursor/skills is a link (the folder may not exist behind it yet)
    await fs.mkdir(path.join(root, ".cursor"));
    await link(outside, path.join(root, ".cursor", "skills"));
    await expect(createInstruction({ kind: "skill", name: "evil", scope: "project", root, contentDir: content })).rejects.toThrow(/outside the workspace/);
    // the skill's own folder is a link
    await fs.rm(path.join(root, ".cursor", "skills"), { recursive: true, force: true });
    await fs.mkdir(path.join(root, ".cursor", "skills"));
    await link(outside, path.join(root, ".cursor", "skills", "evil"));
    await expect(createInstruction({ kind: "skill", name: "evil", scope: "project", root, contentDir: content })).rejects.toThrow(/outside the workspace/);
    expect(await fs.readdir(outside)).toEqual([]);
    // The workspace itself may be reached through a link: only where the real path lands matters.
    const viaLink = path.join(dir, "root-link");
    await link(root, viaLink);
    await fs.rm(path.join(root, ".cursor"), { recursive: true, force: true });
    expect((await createInstruction({ kind: "rule", name: "fine", scope: "project", root: viaLink, contentDir: content })).created).toBe(true);
  });

  it("validates names and never overwrites", async () => {
    await expect(createInstruction({ kind: "rule", name: "   ", scope: "user", contentDir: content })).rejects.toThrow(/name/);
    await expect(createInstruction({ kind: "rule", name: "!!!", scope: "user", contentDir: content })).rejects.toThrow(/letters/);
    const first = await createInstruction({ kind: "rule", name: "dup", scope: "user", contentDir: content });
    await fs.writeFile(first.path, "custom");
    const again = await createInstruction({ kind: "rule", name: "dup", scope: "user", contentDir: content });
    expect(again).toMatchObject({ created: false, path: first.path });
    expect(await fs.readFile(first.path, "utf8")).toBe("custom");
  });

  it("neutralises traversal in names", async () => {
    const result = await createInstruction({ kind: "rule", name: "../../escape", scope: "user", contentDir: content });
    expect(path.dirname(result.path)).toBe(path.join(content, "rules"));
    expect(slugifyInstruction("A  B/C")).toBe("a-b-c");
  });
});

describe("discovery and import", () => {
  it("reads rule directories with origin and source", async () => {
    await fs.mkdir(path.join(dir, "home", ".cursor", "rules"), { recursive: true });
    await fs.writeFile(path.join(dir, "home", ".cursor", "rules", "a.mdc"), "---\nalwaysApply: true\ndescription: x\n---\nbody");
    await fs.writeFile(path.join(dir, "home", ".cursor", "rules", "notes.txt"), "ignored");
    const [ext] = externalRuleDirectories(path.join(dir, "home"));
    const rules = await readRuleDirectory(ext.dir, "external", ext.label);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ file: "a.mdc", origin: "external", source: "~/.cursor/rules", alwaysApply: true });
  });

  it("lists external skill sources and hides the legacy dir when it is the data dir", () => {
    const home = path.join(dir, "home");
    const labels = (opencursor: string) => externalSkillDirectories(home, path.join(home, ".codex"), content, opencursor).map((e) => e.label);
    expect(labels(path.join(home, ".opencursor"))).toEqual(["~/.opencursor/skills", "~/.agents/skills", "~/.codex/skills", "~/.cursor/skills", "~/.claude/skills"]);
    expect(labels(content)).not.toContain("~/.opencursor/skills");
  });

  it("imports an external rule as .md without touching the source and honours conflict modes", async () => {
    const source = path.join(dir, "src", "Style Guide.mdc");
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, "---\nalwaysApply: true\n---\nrule");
    const first = await importExternalRule(source, content, "skip");
    expect(first.installed).toBe(path.join(content, "rules", "style-guide.md"));
    expect((await importExternalRule(source, content, "skip")).skipped).toBe("style-guide.md");
    expect((await importExternalRule(source, content, "rename")).installed).toBe(path.join(content, "rules", "style-guide-2.md"));
    expect((await importExternalRule(source, content, "replace")).installed).toBe(first.installed);
    expect(await fs.readFile(source, "utf8")).toContain("rule");
    expect((await importExternalRule(path.join(dir, "nope.md"), content, "skip")).error).toBeTruthy();
  });

  it("imports an external skill folder into the data dir", async () => {
    const skillDir = path.join(dir, "home", ".claude", "skills", "tool");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: tool\ndescription: d\n---\nbody");
    const result = await importExternalSkill(path.join(skillDir, "SKILL.md"), content, "skip");
    expect(result.errors).toEqual([]);
    expect(await fs.readFile(path.join(content, "skills", "tool", "SKILL.md"), "utf8")).toContain("name: tool");
    expect(await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8")).toContain("name: tool");
  });

  it("only treats data-dir and project skill folders as deletable", () => {
    expect(isDeletableSkillFolder(path.join(content, "skills", "a"), content, root)).toBe(true);
    expect(isDeletableSkillFolder(path.join(root, ".cursor", "skills", "a"), content, root)).toBe(true);
    expect(isDeletableSkillFolder(path.join(dir, "home", ".claude", "skills", "a"), content, root)).toBe(false);
    expect(isDeletableSkillFolder(path.join(content, "skills"), content, root)).toBe(false);
    expect(isDeletableSkillFolder(path.join(content, "skills", "a", "b"), content, root)).toBe(false);
  });
});
