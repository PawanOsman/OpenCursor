/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import { blockedInShortCluster, rgTool } from "./search";

describe("Rg short flag clusters", () => {
  it.each(["-L", "-nL", "-.L", "-.z", "-.r", "-iz", "-zi", "-n.r", "-sL", "-uuuL"])("blocks %s", (flag) => {
    expect(blockedInShortCluster(flag)).toBeDefined();
  });
  it.each(["-n", "-i", "-.", "-in", "-A3", "-eL", "-g*.ts", "-tjs", "--files", "--pre", "pattern", "-"])("does not misjudge %s", (flag) => {
    expect(blockedInShortCluster(flag)).toBeUndefined();
  });
  it.each([["-.L"], ["-.z"], ["-.r"], ["--pre=cmd"], ["--pre", "cmd"], ["--pre-glob=*.x"], ["--follow"], ["--search-zip"], ["-L"], ["-z"]])("the tool refuses %j", async (...flags: string[]) => {
    const result = await rgTool.execute({ args: ["pattern", ...flags, "."] } as never, undefined as never, "id", {} as never);
    expect(result.output).toContain("is not permitted");
  });
});
