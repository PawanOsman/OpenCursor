/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Unified diff parser for the Changes pane. Tolerant: it accepts `git diff`
// output (several files, renames, binary notices) and bare "---/+++/@@" diffs.
// Hunk line counts decide where a hunk ends, so removed lines that start with
// "-- " or added lines that start with "++ " are never taken for headers.

export type DiffLineKind = "context" | "add" | "del" | "note";
export interface DiffLine { kind: DiffLineKind; oldNo?: number; newNo?: number; text: string }
export interface DiffHunk { header: string; lines: DiffLine[] }
export type DiffFileStatus = "modified" | "added" | "deleted" | "renamed";
export interface DiffFile {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  binary: boolean;
  hunks: DiffHunk[];
  added: number;
  removed: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Git quotes unusual names as "a/\303\251.txt": undo the quotes and the octal escapes. */
export function unquoteGitPath(raw: string): string {
  const value = raw.trim();
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const bytes: number[] = [];
  const body = value.slice(1, -1);
  const encoder = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") { bytes.push(...encoder.encode(ch)); continue; }
    const next = body[++i];
    const octal = /^[0-7]{3}/.exec(body.slice(i, i + 3));
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 2; }
    else if (next === "n") bytes.push(10);
    else if (next === "t") bytes.push(9);
    else if (next !== undefined) bytes.push(...encoder.encode(next));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripPrefix(path: string): string {
  const value = unquoteGitPath(path);
  return /^[ab]\//.test(value) ? value.slice(2) : value;
}

/** Both paths of a "diff --git a/X b/Y" line (without the "diff --git " prefix). */
function gitHeaderPaths(body: string): [string, string] | null {
  if (body.length % 2 === 1) {
    const half = (body.length - 1) / 2;
    const a = body.slice(0, half), b = body.slice(half + 1);
    if (body[half] === " " && a.startsWith("a/") && b.startsWith("b/") && a.slice(2) === b.slice(2)) return [a, b];
  }
  const match = /^(\S+) (\S+)$/.exec(body);
  return match ? [match[1], match[2]] : null;
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  if (!text) return files;
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  let file: DiffFile | undefined, hunk: DiffHunk | undefined;
  let oldNo = 0, newNo = 0, oldLeft = 0, newLeft = 0;
  const start = (path = ""): DiffFile => {
    const created: DiffFile = { path, status: "modified", binary: false, hunks: [], added: 0, removed: 0 };
    files.push(created);
    file = created; hunk = undefined; oldLeft = newLeft = 0;
    return created;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");
    if (hunk && file && (oldLeft > 0 || newLeft > 0)) {
      const sign = line[0];
      if (sign === "\\") { hunk.lines.push({ kind: "note", text: line.slice(2) || line }); continue; }
      if (sign === "+" && newLeft > 0) { hunk.lines.push({ kind: "add", newNo: newNo++, text: line.slice(1) }); newLeft--; file.added++; continue; }
      if (sign === "-" && oldLeft > 0) { hunk.lines.push({ kind: "del", oldNo: oldNo++, text: line.slice(1) }); oldLeft--; file.removed++; continue; }
      if (sign === " " || (line === "" && oldLeft > 0 && newLeft > 0)) {
        hunk.lines.push({ kind: "context", oldNo: oldNo++, newNo: newNo++, text: line.slice(1) });
        if (oldLeft > 0) oldLeft--;
        if (newLeft > 0) newLeft--;
        continue;
      }
      // Malformed hunk (counts disagree): close it and treat this line as a header.
      oldLeft = newLeft = 0;
    }
    if (hunk && line[0] === "\\") { hunk.lines.push({ kind: "note", text: line.slice(2) || line }); continue; }

    if (line.startsWith("diff --git ")) {
      const created = start();
      const paths = gitHeaderPaths(line.slice("diff --git ".length));
      if (paths) {
        created.path = stripPrefix(paths[1]);
        const old = stripPrefix(paths[0]);
        if (old !== created.path) created.oldPath = old;
      }
      continue;
    }
    const m = HUNK.exec(line);
    if (m) {
      const current = file ?? start();
      hunk = { header: line, lines: [] };
      current.hunks.push(hunk);
      oldNo = parseInt(m[1], 10); newNo = parseInt(m[3], 10);
      oldLeft = m[2] === undefined ? 1 : parseInt(m[2], 10);
      newLeft = m[4] === undefined ? 1 : parseInt(m[4], 10);
      continue;
    }
    if (line.startsWith("--- ") && (!file || file.hunks.length > 0)) start();
    const current = file as DiffFile | undefined;
    if (!current) continue;
    if (line.startsWith("new file mode")) current.status = "added";
    else if (line.startsWith("deleted file mode")) current.status = "deleted";
    else if (line.startsWith("rename from ")) { current.status = "renamed"; current.oldPath = unquoteGitPath(line.slice(12)); }
    else if (line.startsWith("rename to ")) current.path = unquoteGitPath(line.slice(10));
    else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) current.binary = true;
    else if (line.startsWith("--- ") && current.hunks.length === 0) {
      const value = line.slice(4).replace(/\t.*$/, "");
      if (value === "/dev/null") current.status = "added";
      else if (!current.path) current.path = stripPrefix(value);
    } else if (line.startsWith("+++ ") && current.hunks.length === 0) {
      const value = line.slice(4).replace(/\t.*$/, "");
      if (value === "/dev/null") current.status = "deleted";
      else current.path = stripPrefix(value);
    }
  }
  return files;
}

/** Digits needed for the old/new line-number gutters of a file. */
export function gutterDigits(file: DiffFile): number {
  let max = 0;
  for (const hunk of file.hunks) for (const line of hunk.lines) max = Math.max(max, line.oldNo ?? 0, line.newNo ?? 0);
  return Math.max(2, String(max).length);
}
