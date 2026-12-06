/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Skill package import and export.
 *
 * `inspectSkillSource` is a pure validation pass over a zip file, a folder or a single SKILL.md: it never writes
 * anything and returns a preview for the confirmation dialog plus the internal plan used by `installSkills`.
 * Every archive path is normalised and checked before it is mapped to a platform path (zip-slip, absolute paths,
 * drive letters, NTFS streams, reserved Windows names, case collisions, symlinks, special files, bombs).
 * Nothing is ever executed or marked executable by the importer.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { assertRealPathInside, isWithinDirectory, parseRuleFrontmatter } from "../context/scopedInstructions";
import { createZip, openZipFile, ZipError, type ZipReader, type ZipEntry, type ZipWriteEntry } from "./zipArchive";
import type { InstructionScope, SkillPreview, SkillPreviewEntry, SkillPreviewItem } from "./extensibilityContracts";

export const SKILL_LIMITS = {
  archiveBytes: 50 * 1024 * 1024,
  entries: 2000,
  totalBytes: 200 * 1024 * 1024,
  fileBytes: 25 * 1024 * 1024,
  ratio: 200,
  pathLength: 240,
  depth: 12,
  skillMdBytes: 256 * 1024,
  descriptionChars: 1000,
  skillRootDepth: 3,
} as const;

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const JUNK_SEGMENTS = new Set(["__macosx", ".git", "node_modules", ".svn", ".hg"]);
const JUNK_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const SCRIPT_EXT = new Set([".sh", ".bash", ".zsh", ".ps1", ".psm1", ".bat", ".cmd", ".vbs", ".js", ".mjs", ".cjs", ".py", ".rb", ".pl", ".php", ".lua"]);
const BINARY_EXECUTABLE_EXT = new Set([".exe", ".dll", ".so", ".dylib", ".msi", ".app", ".com", ".scr", ".sys", ".jar", ".apk"]);
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz", ".tar", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".wav", ".bin", ".dat", ".sqlite", ".xlsx", ".docx", ".pptx"]);

export type ConflictMode = "replace" | "skip" | "rename";

export function normalizeSkillName(raw: string): string {
  let name = raw.trim().toLowerCase().replace(/[\s.]+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-");
  name = name.replace(/^[^a-z0-9]+/, "").replace(/[-_]+$/, "");
  return name.slice(0, 64).replace(/[-_]+$/, "");
}

interface RawEntry { name: string; size: number; compressedSize?: number; isDirectory: boolean; isSymlink: boolean; isSpecial: boolean; }

/** Normalise an archive entry name. Returns the clean POSIX relative path or an error message. */
export function normalizeEntryPath(raw: string): { path: string; error?: undefined } | { error: string; path?: undefined } {
  if (raw.includes("\0")) return { error: `Entry name contains a NUL byte` };
  let name = raw.replace(/\\/g, "/");
  if (name.startsWith("/")) return { error: `Absolute path in archive: ${raw}` };
  if (/^[a-zA-Z]:/.test(name)) return { error: `Drive letter in archive path: ${raw}` };
  while (name.startsWith("./")) name = name.slice(2);
  name = name.replace(/\/+$/, "");
  if (!name) return { error: "Empty entry name" };
  const segments = name.split("/");
  for (const segment of segments) {
    if (segment === "" ) return { error: `Empty path segment in ${raw}` };
    if (segment === "..") return { error: `Path traversal ("..") in archive: ${raw}` };
    if (segment === ".") return { error: `Unexpected "." segment in ${raw}` };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f<>:"|?*]/.test(segment)) return { error: `Unsupported character in path: ${raw}` };
    if (/[. ]$/.test(segment)) return { error: `Path segment ends with a dot or space: ${raw}` };
    if (RESERVED.test(segment.split(".")[0])) return { error: `Reserved Windows name in path: ${raw}` };
  }
  if (name.length > SKILL_LIMITS.pathLength) return { error: `Path is too long: ${raw.slice(0, 80)}...` };
  if (segments.length > SKILL_LIMITS.depth) return { error: `Path is nested too deeply: ${raw.slice(0, 80)}...` };
  return { path: segments.join("/") };
}

const isJunk = (p: string) => {
  const segments = p.toLowerCase().split("/");
  return segments.some((s) => JUNK_SEGMENTS.has(s)) || JUNK_FILES.has(segments[segments.length - 1]);
};

function classify(file: string, size: number): SkillPreviewEntry["kind"] {
  const ext = path.posix.extname(file).toLowerCase();
  if (SCRIPT_EXT.has(ext) || BINARY_EXECUTABLE_EXT.has(ext)) return "script";
  if (BINARY_EXT.has(ext)) return "binary";
  return "text";
}

interface PlanFile { rel: string; source: string; size: number; }
export interface PlanItem { id: string; folderName: string; files: PlanFile[]; skillMd: string; }
export interface SkillImportPlan {
  source: "zip" | "folder" | "file";
  /** Absolute source path (zip file, folder or SKILL.md). */
  location: string;
  items: PlanItem[];
}

interface SourceReader {
  entries: RawEntry[];
  read(name: string, maxBytes: number): Promise<Buffer>;
  close(): Promise<void>;
}

async function zipSource(file: string): Promise<SourceReader> {
  const reader: ZipReader = await openZipFile(file);
  const byName = new Map<string, ZipEntry>(reader.entries.map((entry) => [entry.name, entry]));
  return {
    entries: reader.entries.map((e) => ({ name: e.name, size: e.uncompressedSize, compressedSize: e.compressedSize, isDirectory: e.isDirectory, isSymlink: e.isSymlink, isSpecial: e.isSpecial })),
    read: async (name, maxBytes) => {
      const entry = byName.get(name);
      if (!entry) throw new ZipError(`Missing entry ${name}`, "corrupt");
      return reader.readEntry(entry, maxBytes);
    },
    close: () => reader.close(),
  };
}

async function folderSource(folder: string): Promise<SourceReader> {
  const entries: RawEntry[] = [];
  const absolute = new Map<string, string>();
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > SKILL_LIMITS.depth + 1) { entries.push({ name: `${rel}/…`, size: 0, isDirectory: false, isSymlink: false, isSpecial: false }); return; }
    for (const dirent of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entries.length > SKILL_LIMITS.entries + 50) return;
      const abs = path.join(dir, dirent.name);
      const name = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isSymbolicLink()) { entries.push({ name, size: 0, isDirectory: false, isSymlink: true, isSpecial: false }); continue; }
      if (dirent.isDirectory()) {
        entries.push({ name: `${name}/`, size: 0, isDirectory: true, isSymlink: false, isSpecial: false });
        if (!JUNK_SEGMENTS.has(dirent.name.toLowerCase())) await walk(abs, name, depth + 1);
        continue;
      }
      if (!dirent.isFile()) { entries.push({ name, size: 0, isDirectory: false, isSymlink: false, isSpecial: true }); continue; }
      const stat = await fs.lstat(abs);
      absolute.set(name, abs);
      entries.push({ name, size: stat.size, isDirectory: false, isSymlink: false, isSpecial: false });
    }
  };
  await walk(folder, "", 0);
  return {
    entries,
    read: async (name, maxBytes) => {
      const abs = absolute.get(name);
      if (!abs) throw new Error(`Missing file ${name}`);
      const stat = await fs.lstat(abs);
      if (!stat.isFile()) throw new Error(`${name} is not a regular file`);
      if (stat.size > maxBytes) throw new ZipError(`${name} is larger than ${maxBytes} bytes`, "too-large");
      return fs.readFile(abs);
    },
    close: async () => undefined,
  };
}

async function fileSourceFor(file: string): Promise<SourceReader> {
  const stat = await fs.lstat(file);
  return {
    entries: [{ name: "SKILL.md", size: stat.size, isDirectory: false, isSymlink: false, isSpecial: false }],
    read: async (_name, maxBytes) => {
      if (stat.size > maxBytes) throw new ZipError("SKILL.md is too large", "too-large");
      return fs.readFile(file);
    },
    close: async () => undefined,
  };
}

async function isZipFile(file: string): Promise<boolean> {
  const handle = await fs.open(file, "r");
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return bytesRead === 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05);
  } finally { await handle.close(); }
}

export interface InspectResult { preview: SkillPreview; plan?: SkillImportPlan; }

/** Validate a zip file, a folder or a single SKILL.md. Never writes. `existing(folderName)` lets the caller flag conflicts. */
export async function inspectSkillSource(
  location: string,
  options: { uploadId: string; existing?: (folderName: string) => Promise<{ existingPath: string; scope: InstructionScope } | undefined>; /** Original file name of a staged upload (the staged path has no extension). */ displayName?: string },
): Promise<InspectResult> {
  const preview: SkillPreview = { uploadId: options.uploadId, source: "zip", items: [], errors: [] };
  let source: SourceReader | undefined;
  try {
    const stat = await fs.lstat(location).catch(() => undefined);
    if (!stat) { preview.errors.push("The selected file no longer exists."); return { preview }; }
    if (stat.isSymbolicLink()) { preview.errors.push("Symbolic links are not accepted."); return { preview }; }
    if (stat.isDirectory()) { preview.source = "folder"; source = await folderSource(location); }
    else if (stat.isFile()) {
      if (stat.size > SKILL_LIMITS.archiveBytes) { preview.errors.push(`The file is larger than ${SKILL_LIMITS.archiveBytes / 1024 / 1024} MiB.`); return { preview }; }
      if (await isZipFile(location)) { preview.source = "zip"; source = await zipSource(location); }
      else if (/\.md$/i.test(options.displayName ?? location)) { preview.source = "file"; source = await fileSourceFor(location); }
      else { preview.errors.push("Not a skill package: expected a .zip archive, a folder containing SKILL.md, or a SKILL.md file."); return { preview }; }
    } else { preview.errors.push("Not a file or folder."); return { preview }; }
  } catch (error) {
    preview.errors.push(error instanceof ZipError ? error.message : `Could not read the selection: ${(error as Error).message}`);
    return { preview };
  }
  try {
    const analysed = await analyse(source, preview, options.displayName ?? location);
    if (!analysed) return { preview };
    // Conflict flags need the destination, which depends on the chosen scope: callers provide a lookup for the default scope.
    if (options.existing) {
      for (const item of preview.items) {
        const hit = await options.existing(item.folderName);
        if (hit) item.conflict = hit;
      }
    }
    return { preview, plan: { source: preview.source, location, items: analysed } };
  } catch (error) {
    preview.errors.push(error instanceof ZipError ? error.message : `Could not read the package: ${(error as Error).message}`);
    return { preview };
  } finally {
    await source.close().catch(() => undefined);
  }
}

async function analyse(source: SourceReader, preview: SkillPreview, location: string): Promise<PlanItem[] | undefined> {
  const globalWarnings: string[] = [];
  const raw = source.entries;
  if (raw.length > SKILL_LIMITS.entries) { preview.errors.push(`The package has ${raw.length} entries (limit ${SKILL_LIMITS.entries}).`); return undefined; }
  const files: { rel: string; entry: RawEntry }[] = [];
  const seen = new Map<string, string>();
  let total = 0;
  let ignored = 0;
  for (const entry of raw) {
    const normalised = normalizeEntryPath(entry.name);
    if (normalised.error !== undefined) { preview.errors.push(normalised.error); continue; }
    if (entry.isSymlink) { preview.errors.push(`Symbolic link in package: ${normalised.path}`); continue; }
    if (entry.isSpecial) { preview.errors.push(`Special file in package: ${normalised.path}`); continue; }
    if (entry.isDirectory) continue;
    if (isJunk(normalised.path)) { ignored++; continue; }
    const key = normalised.path.toLowerCase();
    if (seen.has(key)) { preview.errors.push(`Duplicate or case-colliding path: ${normalised.path}`); continue; }
    seen.set(key, normalised.path);
    if (entry.size > SKILL_LIMITS.fileBytes) { preview.errors.push(`File is larger than ${SKILL_LIMITS.fileBytes / 1024 / 1024} MiB: ${normalised.path}`); continue; }
    if (entry.compressedSize !== undefined && entry.size > 4096 && entry.size / Math.max(1, entry.compressedSize) > SKILL_LIMITS.ratio) {
      preview.errors.push(`Suspicious compression ratio (possible zip bomb): ${normalised.path}`); continue;
    }
    total += entry.size;
    files.push({ rel: normalised.path, entry });
  }
  if (total > SKILL_LIMITS.totalBytes) { preview.errors.push(`The package expands to ${Math.round(total / 1024 / 1024)} MiB (limit ${SKILL_LIMITS.totalBytes / 1024 / 1024} MiB).`); return undefined; }
  if (ignored) globalWarnings.push(`${ignored} junk file${ignored === 1 ? "" : "s"} (such as __MACOSX, .git, node_modules) will not be installed.`);

  // Locate skills.
  const skillMds = files.filter((f) => path.posix.basename(f.rel).toLowerCase() === "skill.md").map((f) => f.rel);
  const roots: string[] = [];
  const rootMd = skillMds.find((p) => p.toLowerCase() === "skill.md");
  if (rootMd) roots.push("");
  else {
    const candidates = skillMds.filter((p) => p.split("/").length - 1 <= SKILL_LIMITS.skillRootDepth).map((p) => path.posix.dirname(p)).sort();
    for (const candidate of candidates) {
      if (roots.some((root) => candidate === root || candidate.startsWith(`${root}/`))) {
        preview.errors.push(`Overlapping skill folders: ${candidate}`);
        continue;
      }
      roots.push(candidate);
    }
    if (skillMds.length > candidates.length) globalWarnings.push("SKILL.md files nested deeper than three folders were ignored.");
  }
  if (!roots.length) {
    preview.errors.push("No SKILL.md found. A skill package needs a SKILL.md with name and description in its front matter.");
    return undefined;
  }

  const plan: PlanItem[] = [];
  const usedFolders = new Set<string>();
  const outside = files.filter((f) => !roots.some((root) => root === "" || f.rel.startsWith(`${root}/`)));
  if (outside.length) globalWarnings.push(`${outside.length} file${outside.length === 1 ? "" : "s"} outside any skill folder will not be installed.`);

  for (const root of roots) {
    const mine = files.filter((f) => root === "" || f.rel.startsWith(`${root}/`));
    const skillMdRel = root ? `${root}/SKILL.md` : "SKILL.md";
    const skillMdFile = mine.find((f) => f.rel.toLowerCase() === skillMdRel.toLowerCase());
    if (!skillMdFile) continue;
    const errors: string[] = [];
    const warnings: string[] = [];
    let description = "";
    let name = "";
    try {
      const body = await source.read(skillMdFile.entry.name, SKILL_LIMITS.skillMdBytes);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(body);
      const parsed = parseRuleFrontmatter(text);
      const hasFrontmatter = /^﻿?---\s*\r?\n/.test(text);
      const folderGuess = root ? path.posix.basename(root) : path.basename(location).replace(/\.(zip|md)$/i, "");
      if (!hasFrontmatter) errors.push("SKILL.md has no front matter (--- name: ... description: ... ---).");
      description = parsed.description.trim();
      if (!description) errors.push("SKILL.md front matter needs a description.");
      if (description.length > SKILL_LIMITS.descriptionChars) { description = description.slice(0, SKILL_LIMITS.descriptionChars); warnings.push(`The description was longer than ${SKILL_LIMITS.descriptionChars} characters and is truncated in the list.`); }
      name = parsed.name.trim();
      if (!name) { name = folderGuess; warnings.push(`No name in the front matter; using "${folderGuess}".`); }
    } catch (error) {
      errors.push(error instanceof ZipError ? `SKILL.md: ${error.message}` : `Could not read SKILL.md: ${(error as Error).message}`);
    }
    let folderName = normalizeSkillName(name);
    if (!folderName || !SKILL_NAME_PATTERN.test(folderName)) {
      errors.push(`"${name}" is not a usable skill name (use letters, digits, hyphens and underscores).`);
      folderName = normalizeSkillName(path.posix.basename(root) || "skill") || "skill";
    } else if (RESERVED.test(folderName)) {
      errors.push(`"${folderName}" is a reserved device name on Windows; choose another skill name.`);
    } else if (folderName !== name) warnings.push(`The name "${name}" is installed as the folder "${folderName}".`);
    if (usedFolders.has(folderName.toLowerCase())) errors.push(`Another skill in this package is also named "${folderName}".`);
    usedFolders.add(folderName.toLowerCase());

    const entries: SkillPreviewEntry[] = [];
    const planFiles: PlanFile[] = [];
    let scripts = 0;
    for (const file of mine) {
      const rel = root ? file.rel.slice(root.length + 1) : file.rel;
      const kind = classify(rel, file.entry.size);
      const ext = path.posix.extname(rel).toLowerCase();
      if (BINARY_EXECUTABLE_EXT.has(ext)) {
        const inAllowed = /^(scripts|bin)\//i.test(rel);
        if (!inAllowed) { errors.push(`Executable binary outside scripts/ or bin/: ${rel}`); continue; }
        warnings.push(`Contains a binary executable (${rel}); review before use.`);
      }
      if (kind === "script") scripts++;
      entries.push({ path: rel, size: file.entry.size, kind });
      planFiles.push({ rel, source: file.entry.name, size: file.entry.size });
    }
    if (scripts) warnings.push(`Contains ${scripts} script/executable file${scripts === 1 ? "" : "s"}; review before use. Nothing is run during install.`);
    const item: SkillPreviewItem = {
      id: `s${plan.length}`, name: name || folderName, description, folderName, files: entries,
      totalBytes: planFiles.reduce((sum, f) => sum + f.size, 0), warnings, errors,
    };
    preview.items.push(item);
    plan.push({ id: item.id, folderName, files: planFiles, skillMd: skillMdFile.entry.name });
  }
  if (globalWarnings.length) preview.warnings = globalWarnings;
  if (!plan.length) { preview.errors.push("No installable skill found."); return undefined; }
  return plan;
}

// --- Install -------------------------------------------------------------------------------------------------------

export interface InstallOptions {
  /** Directory that will contain `<folder>/SKILL.md` (e.g. `<contentDir>/skills`). */
  destBase: string;
  overwrite: ConflictMode;
  /** Remove a replaced folder reversibly when possible (VS Code trash). Defaults to deleting it. */
  trash?: (dir: string) => Promise<void>;
  /** Project-scope installs: the workspace folder. Nothing is written unless `destBase` really resolves (through links) to a place inside it. */
  confineTo?: string;
}
export interface InstallResult { installed: { name: string; path: string; folder: string }[]; skipped: string[]; errors: string[]; }

async function exists(p: string): Promise<boolean> { try { await fs.lstat(p); return true; } catch { return false; } }

async function findFreeName(base: string, folder: string): Promise<string> {
  for (let n = 2; n < 1000; n++) {
    const candidate = `${folder}-${n}`.slice(0, 64);
    if (!await exists(path.join(base, candidate))) return candidate;
  }
  throw new Error("Could not find a free folder name");
}

/** Remove `.tmp-*` / `.bak-*` folders left by an interrupted install (older than an hour). */
async function sweepStaleTemp(base: string): Promise<void> {
  try {
    for (const dirent of await fs.readdir(base, { withFileTypes: true })) {
      if (!dirent.isDirectory() || !/^\.(tmp|bak)-[0-9a-f]+$/.test(dirent.name)) continue;
      const full = path.join(base, dirent.name);
      const stat = await fs.stat(full).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > 60 * 60 * 1000) await fs.rm(full, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch { /* best effort */ }
}

/** Keep the front-matter name in step with the folder so a "Keep both" copy is not hidden by name de-duplication. */
function withSkillName(text: string, name: string): string {
  const match = /^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---)/.exec(text);
  if (!match) return text;
  const nl = match[1].endsWith("\r\n") ? "\r\n" : "\n";
  const block = /^name[ \t]*:.*$/m.test(match[2]) ? match[2].replace(/^name[ \t]*:.*$/m, `name: ${name}`) : `name: ${name}${nl}${match[2]}`;
  return `${match[1]}${block}${text.slice(match[0].length - match[3].length)}`;
}

export async function installSkills(plan: SkillImportPlan, preview: SkillPreview, itemIds: string[], options: InstallOptions): Promise<InstallResult> {
  const result: InstallResult = { installed: [], skipped: [], errors: [] };
  const wanted = new Set(itemIds);
  if (preview.errors.length) { result.errors.push(`The package is invalid: ${preview.errors[0]}`); return result; }
  if (options.confineTo) {
    try { await assertRealPathInside(options.confineTo, options.destBase); }
    catch (error) { result.errors.push((error as Error).message); return result; }
  }
  let source: SourceReader;
  try {
    source = plan.source === "zip" ? await zipSource(plan.location) : plan.source === "folder" ? await folderSource(plan.location) : await fileSourceFor(plan.location);
  } catch (error) { result.errors.push(`Could not reopen the package: ${(error as Error).message}`); return result; }
  try {
    await fs.mkdir(options.destBase, { recursive: true });
    await sweepStaleTemp(options.destBase);
    for (const item of plan.items) {
      if (!wanted.has(item.id)) continue;
      const info = preview.items.find((candidate) => candidate.id === item.id);
      if (info?.errors?.length) { result.errors.push(`${info.name}: ${info.errors[0]}`); continue; }
      let folder = item.folderName;
      let target = path.join(options.destBase, folder);
      if (!isWithinDirectory(options.destBase, target) || path.dirname(target) !== path.resolve(options.destBase)) { result.errors.push(`${item.folderName}: invalid destination`); continue; }
      const present = await exists(target);
      if (present) {
        if (options.overwrite === "skip") { result.skipped.push(info?.name ?? folder); continue; }
        if (options.overwrite === "rename") { folder = await findFreeName(options.destBase, folder); target = path.join(options.destBase, folder); }
      }
      const temp = path.join(options.destBase, `.tmp-${randomBytes(6).toString("hex")}`);
      try {
        await fs.mkdir(temp, { recursive: true });
        let written = 0;
        for (const file of item.files) {
          const destination = path.join(temp, ...file.rel.split("/"));
          if (!isWithinDirectory(temp, destination) || destination === path.resolve(temp)) throw new Error(`Unsafe path ${file.rel}`);
          const data = await source.read(file.source, SKILL_LIMITS.fileBytes);
          written += data.length;
          if (written > SKILL_LIMITS.totalBytes) throw new Error("Package is too large");
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.writeFile(destination, data, { flag: "wx" });
        }
        // Normalise the entry file name so every reader finds it.
        const wrote = (await fs.readdir(temp)).find((name) => name.toLowerCase() === "skill.md");
        if (!wrote) throw new Error("SKILL.md was not written");
        if (wrote !== "SKILL.md") await fs.rename(path.join(temp, wrote), path.join(temp, "SKILL.md"));
        if (folder !== item.folderName) {
          const skillFile = path.join(temp, "SKILL.md");
          await fs.writeFile(skillFile, withSkillName(await fs.readFile(skillFile, "utf8"), folder));
        }
        if (present && options.overwrite === "replace") {
          // Move the old copy aside first so a failed rename cannot lose it.
          const backup = path.join(options.destBase, `.bak-${randomBytes(6).toString("hex")}`);
          await fs.rename(target, backup);
          try { await fs.rename(temp, target); }
          catch (error) { await fs.rename(backup, target).catch(() => undefined); throw error; }
          if (options.trash) await options.trash(backup).catch(() => fs.rm(backup, { recursive: true, force: true }));
          else await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
        } else await fs.rename(temp, target);
        result.installed.push({ name: info?.name ?? folder, path: path.join(target, "SKILL.md"), folder });
      } catch (error) {
        await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
        result.errors.push(`${info?.name ?? folder}: ${(error as Error).message}`);
      }
    }
  } finally { await source.close().catch(() => undefined); }
  return result;
}

/** Copy a skill folder that lives outside the data dir into `destBase` (used by "Import" on external skills). Never touches the source. */
export async function importSkillFolder(skillFile: string, destBase: string, overwrite: ConflictMode, trash?: (dir: string) => Promise<void>): Promise<InstallResult> {
  // Skill folders are commonly symlinks (~/.claude/skills/foo -> elsewhere): inspect the real folder.
  const folder = await fs.realpath(path.dirname(skillFile)).catch(() => path.dirname(skillFile));
  const { preview, plan } = await inspectSkillSource(folder, { uploadId: "import-external" });
  if (!plan) return { installed: [], skipped: [], errors: preview.errors.length ? preview.errors : ["Nothing to import."] };
  return installSkills(plan, preview, preview.items.map((item) => item.id), { destBase, overwrite, trash });
}

// --- Export --------------------------------------------------------------------------------------------------------

/** Zip a skill folder as `<folder>/SKILL.md` + files (the single-top-folder layout). Symlinks, junk and oversized files are skipped. */
export async function buildSkillZip(skillFolder: string): Promise<{ data: Buffer; fileCount: number; skipped: string[] }> {
  const root = path.resolve(skillFolder);
  const top = normalizeSkillName(path.basename(root)) || "skill";
  const entries: ZipWriteEntry[] = [{ name: `${top}/`, data: Buffer.alloc(0) }];
  const skipped: string[] = [];
  let total = 0;
  let count = 0;
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > SKILL_LIMITS.depth) { skipped.push(rel); return; }
    for (const dirent of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, dirent.name);
      const name = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isSymbolicLink() || (!dirent.isFile() && !dirent.isDirectory()) || isJunk(name)) { skipped.push(name); continue; }
      if (dirent.isDirectory()) { await walk(abs, name, depth + 1); continue; }
      const stat = await fs.lstat(abs);
      if (stat.size > SKILL_LIMITS.fileBytes || total + stat.size > SKILL_LIMITS.totalBytes || ++count > SKILL_LIMITS.entries) { skipped.push(name); continue; }
      total += stat.size;
      entries.push({ name: `${top}/${name}`, data: await fs.readFile(abs), mtime: stat.mtime });
    }
  };
  await walk(root, "", 0);
  return { data: createZip(entries), fileCount: entries.length - 1, skipped };
}

export async function exportSkillZip(skillFolder: string, destFile: string): Promise<{ fileCount: number; skipped: string[] }> {
  const { data, fileCount, skipped } = await buildSkillZip(skillFolder);
  await fs.mkdir(path.dirname(destFile), { recursive: true });
  await fs.writeFile(destFile, data);
  return { fileCount, skipped };
}

