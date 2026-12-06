/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const editor = vi.hoisted(() => ({ root: "" }));
vi.mock("vscode", () => ({ workspace: { get workspaceFolders() { return [{ uri: { fsPath: editor.root } }]; }, get textDocuments() { return []; } } }));
import { pendingChanges } from "../../stores/pendingChanges";
import { writeTool, strReplaceTool } from "./files";
import { applyFormat, detectFormat, toLF } from "./lineEndings";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "ocursor-eol-test-")); editor.root = root; });
afterEach(async () => { pendingChanges.acceptAll(); await fs.rm(root, { recursive: true, force: true }); });
const ctx = { todos: [], changeOwner: { conversationId: "c", runId: "r", turnIndex: 0 } };
const seed = async (name: string, text: string) => { const file = path.join(root, name); await fs.writeFile(file, text); return file; };

describe("line ending and BOM preservation", () => {
  it("detects dominant EOL and BOM", () => {
    expect(detectFormat("a\r\nb\r\n")).toMatchObject({ eol: "\r\n", bom: false, mixed: false });
    expect(detectFormat("a\nb\n")).toMatchObject({ eol: "\n" });
    expect(detectFormat("a\r\nb\r\nc\n")).toMatchObject({ eol: "\r\n", mixed: true });
    expect(detectFormat("﻿x")).toMatchObject({ bom: true });
    expect(applyFormat(toLF("﻿a\r\nb"), detectFormat("﻿a\r\nb"))).toBe("﻿a\r\nb");
  });

  it("StrReplace keeps CRLF, including multi-line replacements", async () => {
    const file = await seed("crlf.txt", "one\r\ntwo\r\nthree\r\n");
    const result = await strReplaceTool.execute({ path: file, old_string: "two\nthree", new_string: "2\n2b\n3" }, undefined, "id", ctx as any);
    expect(result.output).toContain("edited");
    expect(await fs.readFile(file, "utf8")).toBe("one\r\n2\r\n2b\r\n3\r\n");
  });

  it("StrReplace leaves LF files untouched by CR handling", async () => {
    const file = await seed("lf.txt", "one\ntwo\n");
    await strReplaceTool.execute({ path: file, old_string: "two", new_string: "2" }, undefined, "id", ctx as any);
    expect(await fs.readFile(file, "utf8")).toBe("one\n2\n");
  });

  it("StrReplace keeps the BOM", async () => {
    const file = await seed("bom.txt", "﻿one\r\ntwo\r\n");
    await strReplaceTool.execute({ path: file, old_string: "one", new_string: "1" }, undefined, "id", ctx as any);
    expect(await fs.readFile(file, "utf8")).toBe("﻿1\r\ntwo\r\n");
  });

  it("StrReplace on a mixed file writes the dominant EOL", async () => {
    const file = await seed("mixed.txt", "a\r\nb\r\nc\nd\r\n");
    await strReplaceTool.execute({ path: file, old_string: "b", new_string: "B" }, undefined, "id", ctx as any);
    expect(await fs.readFile(file, "utf8")).toBe("a\r\nB\r\nc\r\nd\r\n");
  });

  it("Write overwrite normalises new text to the file's EOL and keeps its BOM", async () => {
    const file = await seed("w.txt", "﻿old\r\nlines\r\n");
    await writeTool.execute({ path: file, contents: "new\nfile\n" }, undefined, "id", ctx as any);
    expect(await fs.readFile(file, "utf8")).toBe("﻿new\r\nfile\r\n");
  });

  it("Write creating a new file keeps contents as given", async () => {
    const file = path.join(root, "fresh.txt");
    await writeTool.execute({ path: file, contents: "a\r\nb\n" }, undefined, "id", ctx as any);
    expect(await fs.readFile(file, "utf8")).toBe("a\r\nb\n");
  });
});
