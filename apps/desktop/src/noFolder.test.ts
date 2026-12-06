/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { noFolderDir, persistWorkspace, savedWorkspacePath, terminalCwd } from "./noFolder";

describe("no-folder helpers", () => {
  it("places the neutral directory under the data root", () => {
    expect(noFolderDir(path.join("data", "root"))).toBe(path.join("data", "root", "no-folder"));
  });
  it("runs terminals in the folder, then the neutral directory, never the cwd", () => {
    expect(terminalCwd("/project", "/data/no-folder")).toBe("/project");
    expect(terminalCwd(undefined, "/data/no-folder")).toBe("/data/no-folder");
    expect(terminalCwd(undefined, undefined)).toBe(os.homedir());
  });
  it("treats null, missing and malformed saved workspaces as no folder", () => {
    expect(savedWorkspacePath({ workspace: null })).toBeUndefined();
    expect(savedWorkspacePath({})).toBeUndefined();
    expect(savedWorkspacePath(undefined)).toBeUndefined();
    expect(savedWorkspacePath({ workspace: 3 })).toBeUndefined();
    expect(savedWorkspacePath({ workspace: "  " })).toBeUndefined();
    expect(savedWorkspacePath({ workspace: "/project" })).toBe("/project");
  });
});

describe("persistWorkspace", () => {
  const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oc-nf-")), "workspace.json");
  it("writes the folder, then { workspace: null } for no folder", async () => {
    const target = file();
    await persistWorkspace(target, "/project");
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ workspace: "/project" });
    expect(savedWorkspacePath(JSON.parse(fs.readFileSync(target, "utf8")))).toBe("/project");
    await persistWorkspace(target, null);
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ workspace: null });
    expect(savedWorkspacePath(JSON.parse(fs.readFileSync(target, "utf8")))).toBeUndefined();
    expect(fs.existsSync(target + ".tmp")).toBe(false);
  });
});
