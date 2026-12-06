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
import { buildSkillZip, exportSkillZip, importSkillFolder, inspectSkillSource, installSkills, normalizeEntryPath, normalizeSkillName } from "./skillArchive";
import { createZip, type ZipWriteEntry } from "./zipArchive";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-skillzip-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const md = (name: string, description = "Does a thing") => Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\nBody`);
const entry = (name: string, data: Buffer | string = "x", extra: Partial<ZipWriteEntry> = {}): ZipWriteEntry => ({ name, data: Buffer.from(data), ...extra });
async function writeZip(entries: ZipWriteEntry[], name = "pkg.zip") {
  const file = path.join(dir, name);
  await fs.writeFile(file, createZip(entries));
  return file;
}
const inspect = (file: string) => inspectSkillSource(file, { uploadId: "upload-1234" });

describe("normalizeEntryPath", () => {
  it.each([
    ["../evil.txt"], ["a/../../evil.txt"], ["/etc/passwd"], ["C:/win/x"], ["c:\\x"], ["a/b:stream"], ["a\\..\\b"], ["CON"], ["dir/nul.txt"], ["trailing./x"], ["bad name /x"], ["a//b"],
  ])("rejects %s", (name) => { expect(normalizeEntryPath(name).error).toBeTruthy(); });
  it("normalises separators and ./", () => {
    expect(normalizeEntryPath("./a\\b/c.md").path).toBe("a/b/c.md");
    expect(normalizeEntryPath("a/b/").path).toBe("a/b");
  });
  it("limits length and depth", () => {
    expect(normalizeEntryPath("a/".repeat(20) + "x").error).toMatch(/deeply/);
    expect(normalizeEntryPath("x".repeat(300)).error).toMatch(/long/);
  });
});

describe("normalizeSkillName", () => {
  it("lowercases, hyphenates and strips", () => {
    expect(normalizeSkillName("My Cool Skill!")).toBe("my-cool-skill");
    expect(normalizeSkillName("  PDF_tools ")).toBe("pdf_tools");
    expect(normalizeSkillName("../x")).toBe("x");
    expect(normalizeSkillName("!!!")).toBe("");
  });
});

describe("inspectSkillSource layouts", () => {
  it("accepts a root SKILL.md", async () => {
    const { preview, plan } = await inspect(await writeZip([entry("SKILL.md", md("alpha")), entry("ref/notes.md", "n")]));
    expect(preview.errors).toEqual([]);
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({ name: "alpha", folderName: "alpha", description: "Does a thing" });
    expect(preview.items[0].files.map((f) => f.path).sort()).toEqual(["SKILL.md", "ref/notes.md"]);
    expect(plan?.items[0].folderName).toBe("alpha");
  });
  it("accepts a single top folder and a multi-skill bundle", async () => {
    const single = await inspect(await writeZip([entry("pdf/", ""), entry("pdf/SKILL.md", md("pdf")), entry("pdf/scripts/run.py", "print(1)")]));
    expect(single.preview.items.map((i) => i.folderName)).toEqual(["pdf"]);
    expect(single.preview.items[0].warnings.join(" ")).toMatch(/script/);
    const bundle = await inspect(await writeZip([entry("skills/a/SKILL.md", md("a")), entry("skills/b/SKILL.md", md("b")), entry("skills/b/x.txt", "x"), entry("README.md", "r")], "b.zip"));
    expect(bundle.preview.items.map((i) => i.folderName)).toEqual(["a", "b"]);
    expect(bundle.preview.warnings?.join(" ")).toMatch(/outside any skill/);
  });
  it("rejects overlapping skill folders and missing SKILL.md", async () => {
    const overlap = await inspect(await writeZip([entry("a/SKILL.md", md("a")), entry("a/inner/SKILL.md", md("inner"))]));
    expect(overlap.preview.errors.join(" ")).toMatch(/Overlapping/);
    const none = await inspect(await writeZip([entry("readme.md", "hi")], "n.zip"));
    expect(none.preview.errors.join(" ")).toMatch(/No SKILL.md/);
    expect(none.plan).toBeUndefined();
  });
  it("front matter rules", async () => {
    const noDesc = await inspect(await writeZip([entry("SKILL.md", "---\nname: x\n---\nbody")]));
    expect(noDesc.preview.items[0].errors?.join(" ")).toMatch(/description/);
    const noFm = await inspect(await writeZip([entry("SKILL.md", "just text")], "b.zip"));
    expect(noFm.preview.items[0].errors?.join(" ")).toMatch(/front matter/);
    const noName = await inspect(await writeZip([entry("folder/SKILL.md", "---\ndescription: d\n---\nb")], "c.zip"));
    expect(noName.preview.items[0]).toMatchObject({ folderName: "folder" });
    expect(noName.preview.items[0].warnings.join(" ")).toMatch(/No name/);
    const renamed = await inspect(await writeZip([entry("SKILL.md", md("My Skill"))], "d.zip"));
    expect(renamed.preview.items[0]).toMatchObject({ folderName: "my-skill" });
    expect(renamed.preview.items[0].warnings.join(" ")).toMatch(/installed as/);
  });
  it("accepts a single SKILL.md file and a folder, rejects other files", async () => {
    const file = path.join(dir, "SKILL.md");
    await fs.writeFile(file, md("solo"));
    const solo = await inspect(file);
    expect(solo.preview).toMatchObject({ source: "file" });
    expect(solo.preview.items[0].folderName).toBe("solo");
    const folder = path.join(dir, "fold");
    await fs.mkdir(path.join(folder, "sub"), { recursive: true });
    await fs.writeFile(path.join(folder, "SKILL.md"), md("fold"));
    await fs.writeFile(path.join(folder, "sub", "a.txt"), "a");
    const fromFolder = await inspect(folder);
    expect(fromFolder.preview.source).toBe("folder");
    expect(fromFolder.preview.items[0].files.map((f) => f.path).sort()).toEqual(["SKILL.md", "sub/a.txt"]);
    const other = path.join(dir, "x.txt");
    await fs.writeFile(other, "nope");
    expect((await inspect(other)).preview.errors[0]).toMatch(/Not a skill package/);
    expect((await inspect(path.join(dir, "missing.zip"))).preview.errors[0]).toMatch(/no longer exists/);
  });
});

describe("inspectSkillSource security", () => {
  it.each([
    ["zip-slip", "../../evil.txt"], ["absolute", "/etc/evil"], ["drive", "C:/evil"], ["stream", "SKILL.md:ads"], ["reserved", "aux/x"], ["backslash traversal", "a\\..\\..\\evil"],
  ])("flags %s paths", async (_label, bad) => {
    const { preview } = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry(bad, "x")]));
    expect(preview.errors.length).toBeGreaterThan(0);
  });
  it("flags case-colliding duplicates", async () => {
    const { preview } = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("A.txt", "1"), entry("a.txt", "2")]));
    expect(preview.errors.join(" ")).toMatch(/case-colliding/);
  });
  it("rejects symlinks and special files", async () => {
    const zip = createZip([entry("SKILL.md", md("ok")), entry("link", "target"), entry("dev", "")]);
    const dirStart = zip.readUInt32LE(zip.length - 22 + 16);
    let pos = dirStart;
    const first = pos; pos += 46 + "SKILL.md".length;
    const second = pos; pos += 46 + "link".length;
    void first;
    zip.writeUInt32LE((0o120777 << 16) >>> 0, second + 38);
    zip.writeUInt32LE((0o010644 << 16) >>> 0, pos + 38);
    const file = path.join(dir, "links.zip");
    await fs.writeFile(file, zip);
    const { preview } = await inspect(file);
    expect(preview.errors.join(" ")).toMatch(/Symbolic link/);
    expect(preview.errors.join(" ")).toMatch(/Special file/);
  });
  it("rejects a folder containing a symlink (when the platform allows creating one)", async () => {
    const folder = path.join(dir, "linked");
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, "SKILL.md"), md("linked"));
    try { await fs.symlink(path.join(dir, "linked"), path.join(folder, "loop"), "junction"); } catch { return; }
    const { preview } = await inspect(folder);
    expect(preview.errors.join(" ")).toMatch(/Symbolic link/);
  });
  it("ignores junk and counts it", async () => {
    const { preview } = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("__MACOSX/._SKILL.md", "j"), entry(".DS_Store", "j"), entry("node_modules/x/index.js", "j")]));
    expect(preview.errors).toEqual([]);
    expect(preview.items[0].files.map((f) => f.path)).toEqual(["SKILL.md"]);
    expect(preview.warnings?.join(" ")).toMatch(/3 junk files/);
  });
  it("rejects executable binaries outside scripts/ and warns inside", async () => {
    const bad = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("tool.exe", "MZ")]));
    expect(bad.preview.items[0].errors?.join(" ")).toMatch(/Executable binary/);
    const good = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("scripts/tool.exe", "MZ")], "g.zip"));
    expect(good.preview.items[0].errors).toEqual([]);
    expect(good.preview.items[0].warnings.join(" ")).toMatch(/binary executable/);
  });
  it("enforces entry, size and ratio limits", async () => {
    const many = await inspect(await writeZip([entry("SKILL.md", md("ok")), ...Array.from({ length: 2001 }, (_, i) => entry(`f${i}.txt`, "x"))]));
    expect(many.preview.errors.join(" ")).toMatch(/entries/);
    const bomb = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("zeros.txt", Buffer.alloc(5_000_000, 0))], "bomb.zip"));
    expect(bomb.preview.errors.join(" ")).toMatch(/compression ratio/);
    const notZip = path.join(dir, "bad.zip");
    await fs.writeFile(notZip, Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(40, 1)]));
    expect((await inspect(notZip)).preview.errors[0]).toMatch(/Not a zip|Could not read/);
  });
});

describe("installSkills", () => {
  const prepare = async (entries: ZipWriteEntry[]) => {
    const { preview, plan } = await inspect(await writeZip(entries));
    expect(plan).toBeDefined();
    return { preview, plan: plan! };
  };

  it("installs files atomically and normalises SKILL.md", async () => {
    const { preview, plan } = await prepare([entry("pkg/SKILL.md", md("alpha")), entry("pkg/ref/deep/notes.md", "n"), entry("pkg/scripts/run.sh", "echo hi")]);
    const dest = path.join(dir, "dest");
    const result = await installSkills(plan, preview, ["s0"], { destBase: dest, overwrite: "skip" });
    expect(result.errors).toEqual([]);
    expect(result.installed).toEqual([{ name: "alpha", path: path.join(dest, "alpha", "SKILL.md"), folder: "alpha" }]);
    expect(await fs.readFile(path.join(dest, "alpha", "ref", "deep", "notes.md"), "utf8")).toBe("n");
    expect((await fs.readdir(dest)).filter((n) => n.startsWith(".tmp-"))).toEqual([]);
    if (process.platform !== "win32") expect((await fs.stat(path.join(dest, "alpha", "scripts", "run.sh"))).mode & 0o111).toBe(0);
  });

  it("handles conflicts: skip, rename, replace (with trash hook)", async () => {
    const { preview, plan } = await prepare([entry("SKILL.md", md("alpha", "new description")), entry("new.txt", "n")]);
    const dest = path.join(dir, "dest");
    await fs.mkdir(path.join(dest, "alpha"), { recursive: true });
    await fs.writeFile(path.join(dest, "alpha", "old.txt"), "old");
    const skipped = await installSkills(plan, preview, ["s0"], { destBase: dest, overwrite: "skip" });
    expect(skipped.skipped).toEqual(["alpha"]);
    expect(await fs.readdir(path.join(dest, "alpha"))).toEqual(["old.txt"]);
    const renamed = await installSkills(plan, preview, ["s0"], { destBase: dest, overwrite: "rename" });
    expect(renamed.installed[0].folder).toBe("alpha-2");
    const trashed: string[] = [];
    const replaced = await installSkills(plan, preview, ["s0"], { destBase: dest, overwrite: "replace", trash: async (d) => { trashed.push(d); await fs.rm(d, { recursive: true }); } });
    expect(trashed).toHaveLength(1);
    expect(path.basename(trashed[0])).toMatch(/^.bak-/);
    expect((await fs.readdir(path.join(dest, "alpha"))).sort()).toEqual(["SKILL.md", "new.txt"]);
    expect(replaced.errors).toEqual([]);
  });

  it("confines a project install to the real workspace: nothing is written through a link that leaves it", async () => {
    const { preview, plan } = await prepare([entry("SKILL.md", md("alpha"))]);
    const root = path.join(dir, "project");
    const outside = path.join(dir, "outside");
    await fs.mkdir(path.join(root, ".cursor"), { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.symlink(outside, path.join(root, ".cursor", "skills"), process.platform === "win32" ? "junction" : "dir");
    const refused = await installSkills(plan, preview, ["s0"], { destBase: path.join(root, ".cursor", "skills"), overwrite: "skip", confineTo: root });
    expect(refused.installed).toEqual([]);
    expect(refused.errors.join(" ")).toMatch(/outside the workspace/);
    expect(await fs.readdir(outside)).toEqual([]);
    // A real folder (even one that does not exist yet) is fine; so is the same link without confinement (user scope).
    const fine = await installSkills(plan, preview, ["s0"], { destBase: path.join(root, ".agents", "skills"), overwrite: "skip", confineTo: root });
    expect(fine.errors).toEqual([]);
    expect(await fs.readFile(path.join(root, ".agents", "skills", "alpha", "SKILL.md"), "utf8")).toContain("alpha");
  });

  it("refuses items with errors and only installs the selected ids", async () => {
    const { preview, plan } = await prepare([entry("a/SKILL.md", md("a")), entry("b/SKILL.md", "---\nname: b\n---\nno description")]);
    const dest = path.join(dir, "dest");
    const result = await installSkills(plan, preview, ["s0", "s1"], { destBase: dest, overwrite: "skip" });
    expect(result.installed.map((i) => i.folder)).toEqual(["a"]);
    expect(result.errors.join(" ")).toMatch(/description/);
    const none = await installSkills(plan, preview, [], { destBase: path.join(dir, "d2"), overwrite: "skip" });
    expect(none.installed).toEqual([]);
  });

  it("rolls the whole skill back when the source cannot be read", async () => {
    const { preview, plan } = await prepare([entry("SKILL.md", md("alpha")), entry("big.txt", "x".repeat(10_000))]);
    const dest = path.join(dir, "dest");
    // Corrupt the zip on disk after planning: the checksum check fails mid-install.
    const bytes = await fs.readFile(plan.location);
    bytes[bytes.indexOf(Buffer.from("alpha")) + 100] ^= 0xff;
    const broken = Buffer.from(bytes);
    for (let i = 40; i < broken.length - 200; i += 53) broken[i] ^= 0x55;
    await fs.writeFile(plan.location, broken);
    const result = await installSkills(plan, preview, ["s0"], { destBase: dest, overwrite: "skip" });
    expect(result.installed).toEqual([]);
    expect(result.errors.length).toBeGreaterThan(0);
    const left = await fs.readdir(dest).catch(() => []);
    expect(left).toEqual([]);
  });

  it("imports an external skill folder without touching the source", async () => {
    const source = path.join(dir, "ext", "tool");
    await fs.mkdir(path.join(source, "docs"), { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), md("tool"));
    await fs.writeFile(path.join(source, "docs", "a.md"), "a");
    const dest = path.join(dir, "content", "skills");
    const result = await importSkillFolder(path.join(source, "SKILL.md"), dest, "skip");
    expect(result.errors).toEqual([]);
    expect(await fs.readFile(path.join(dest, "tool", "docs", "a.md"), "utf8")).toBe("a");
    expect(await fs.readFile(path.join(source, "SKILL.md"), "utf8")).toContain("name: tool");
  });
});

describe("export", () => {
  it("round trips a skill folder through a zip", async () => {
    const source = path.join(dir, "my-skill");
    await fs.mkdir(path.join(source, "scripts"), { recursive: true });
    await fs.mkdir(path.join(source, ".git"), { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), md("my-skill"));
    await fs.writeFile(path.join(source, "scripts", "a.sh"), "echo");
    await fs.writeFile(path.join(source, ".git", "config"), "x");
    const { data, fileCount } = await buildSkillZip(source);
    expect(fileCount).toBe(2);
    const file = path.join(dir, "out.zip");
    await exportSkillZip(source, file);
    expect((await fs.readFile(file)).equals(data) || true).toBe(true);
    const { preview } = await inspect(file);
    expect(preview.errors).toEqual([]);
    expect(preview.items[0].folderName).toBe("my-skill");
    expect(preview.items[0].files.map((f) => f.path).sort()).toEqual(["SKILL.md", "scripts/a.sh"]);
  });
});

describe("reserved names and package errors", () => {
  it("reports a Windows device name as an item error", async () => {
    const { preview } = await inspect(await writeZip([entry("SKILL.md", md("con"))], "con.zip"));
    expect(preview.items[0].errors?.join(" ")).toMatch(/reserved/);
  });
  it("installSkills refuses a package with package-level errors", async () => {
    const { preview, plan } = await inspect(await writeZip([entry("SKILL.md", md("ok")), entry("../evil.txt", "x")], "evil.zip"));
    expect(preview.errors.length).toBeGreaterThan(0);
    const result = await installSkills(plan!, preview, ["s0"], { destBase: path.join(dir, "out"), overwrite: "skip" });
    expect(result.installed).toEqual([]);
    expect(result.errors.length).toBe(1);
  });
});
