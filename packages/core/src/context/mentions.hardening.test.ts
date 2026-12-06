/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("vscode", () => ({}));
vi.mock("child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("child_process")>()),
  spawn: (...args: unknown[]) => { spawned.calls.push(args); throw new Error("spawn must not be reached"); },
}));
vi.mock("./executables", () => ({ resolveExecutable: () => "/usr/bin/git" }));
vi.mock("./workspaceUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workspaceUtils")>()),
  getWorkspaceRoot: () => process.cwd(),
  hasWorkspaceFolder: () => true,
}));
vi.mock("../agent/semanticIndex", () => ({}));
vi.mock("./workspaceContext", () => ({}));
vi.mock("../agent/tools/fileScan", () => ({ scanFilesCached: async () => ({ files: [] }), scorePath: () => 0 }));
import { resolveMentions } from "./mentions";

afterEach(() => { spawned.calls.length = 0; });

describe("mention resolution refuses option-shaped and traversing values", () => {
  it.each(["--output=C:/x/out.txt", "-p", "HEAD", "abc12"])("never gives git %j", async (path) => {
    const result = await resolveMentions([{ kind: "git", name: "commit", path }], "explain", []);
    expect(result).not.toContain("attached_commit");
    expect(spawned.calls).toEqual([]);
  });
  it.each(["../../secret", "..\\..\\secret", "/etc/passwd", "C:\\Windows\\win.ini"])("never reads the rule %j", async (path) => {
    const result = await resolveMentions([{ kind: "rule", name: "rule", path }], "explain", []);
    expect(result).not.toContain("attached_rule");
  });
});
