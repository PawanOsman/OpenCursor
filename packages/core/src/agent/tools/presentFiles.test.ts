/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const editor = vi.hoisted(() => ({ root: "" }));
vi.mock("vscode", () => ({ workspace: { get workspaceFolders() { return [{ uri: { fsPath: editor.root } }]; }, get textDocuments() { return []; } } }));
import { presentFilesTool } from "./present";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "ocursor-present-")); editor.root = dir; });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

it("reports existing result files with their sizes and names the ones that are missing", async () => {
  const pdf = path.join(dir, "cv.pdf");
  await fs.writeFile(pdf, "12345");
  const { output } = await presentFilesTool.execute({ files: [pdf, pdf, path.join(dir, "gone.pdf"), dir] }, new AbortController().signal, "c1");
  const parsed = JSON.parse(output.slice(0, output.lastIndexOf("}") + 1));
  expect(parsed.files).toEqual([{ path: path.resolve(pdf), size: 5 }]);
  expect(parsed.missing).toHaveLength(2);
  expect(output).toContain("call PresentFiles again");
});

it("requires at least one path", async () => {
  expect((await presentFilesTool.execute({ files: [] }, new AbortController().signal, "c2")).output).toMatch(/^error:/);
});
