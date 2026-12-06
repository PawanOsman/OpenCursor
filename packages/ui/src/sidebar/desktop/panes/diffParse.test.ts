/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { gutterDigits, parseDiff, unquoteGitPath } from "./diffParse";

const modified = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,4 +1,4 @@ function x()",
  " keep",
  "-old line",
  "+new line",
  " tail",
  "@@ -20 +20,2 @@",
  "-single",
  "+two",
  "+lines",
  "\\ No newline at end of file",
].join("\n");

describe("parseDiff", () => {
  it("parses hunks with old and new line numbers", () => {
    const [file] = parseDiff(modified);
    expect(file).toMatchObject({ path: "src/a.ts", status: "modified", added: 3, removed: 2, binary: false });
    expect(file.hunks).toHaveLength(2);
    expect(file.hunks[0].lines).toEqual([
      { kind: "context", oldNo: 1, newNo: 1, text: "keep" },
      { kind: "del", oldNo: 2, text: "old line" },
      { kind: "add", newNo: 2, text: "new line" },
      { kind: "context", oldNo: 3, newNo: 3, text: "tail" },
    ]);
    expect(file.hunks[1].lines.map(l => l.kind)).toEqual(["del", "add", "add", "note"]);
    expect(gutterDigits(file)).toBe(2);
  });

  it("does not mistake content that looks like headers for headers", () => {
    const text = ["diff --git a/x.sql b/x.sql", "--- a/x.sql", "+++ b/x.sql", "@@ -1,2 +1,2 @@", "--- a comment", "+++ b comment", " end"].join("\n");
    const files = parseDiff(text);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ added: 1, removed: 1 });
    expect(files[0].hunks[0].lines[0]).toMatchObject({ kind: "del", text: "-- a comment" });
  });

  it("reads several files, renames, new, deleted and binary entries", () => {
    const text = [
      "diff --git a/new.txt b/new.txt", "new file mode 100644", "--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,2 @@", "+a", "+b",
      "diff --git a/gone.txt b/gone.txt", "deleted file mode 100644", "--- a/gone.txt", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye",
      "diff --git a/old.ts b/renamed.ts", "similarity index 90%", "rename from old.ts", "rename to renamed.ts",
      "diff --git a/img.png b/img.png", "Binary files a/img.png and b/img.png differ",
    ].join("\n");
    const files = parseDiff(text);
    expect(files.map(f => [f.path, f.status])).toEqual([["new.txt", "added"], ["gone.txt", "deleted"], ["renamed.ts", "renamed"], ["img.png", "modified"]]);
    expect(files[2].oldPath).toBe("old.ts");
    expect(files[3].binary).toBe(true);
    expect(files[0].added).toBe(2);
  });

  it("accepts a bare unified diff and empty input", () => {
    const files = parseDiff("--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-a\n+b\n");
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("f.txt");
    expect(parseDiff("")).toEqual([]);
  });

  it("handles paths with spaces and CRLF line endings", () => {
    const [file] = parseDiff("diff --git a/my file.txt b/my file.txt\r\n--- a/my file.txt\r\n+++ b/my file.txt\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n");
    expect(file.path).toBe("my file.txt");
    expect(file.hunks[0].lines.map(l => l.text)).toEqual(["a", "b"]);
  });

  it("tolerates blank context lines whose leading space was stripped", () => {
    const [file] = parseDiff("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,3 +1,3 @@\n x\n\n-y\n+z\n");
    expect(file.hunks[0].lines.map(l => l.kind)).toEqual(["context", "context", "del", "add"]);
  });
});

describe("unquoteGitPath", () => {
  it("decodes quoted octal names", () => {
    expect(unquoteGitPath('"a/\\303\\251.txt"')).toBe("a/é.txt");
    expect(unquoteGitPath("plain.txt")).toBe("plain.txt");
  });
});
