/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@opencursor/host", () => ({}));
vi.mock("../agent/provider", () => ({ streamChat: async function* () {} }));
vi.mock("../agent/docsPlanner", () => ({ abortable: (p: Promise<unknown>) => p, resolveRoute: async () => ({}) }));
vi.mock("../stores/usageStore", () => ({ recordUsage: async () => {} }));
vi.mock("../logging", () => ({ logError: () => {} }));
import { MAX_DIFF_CHARS, buildCommitPrompt, cleanCommitMessage, clipDiff } from "./commitMessage";
import { pickRepository, untrackedDiff } from "./commitCommand";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("untrackedDiff", () => {
  it("renders new files as diffs and marks binaries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-untracked-"));
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, "b.bin"), Buffer.from([1, 0, 2]));
    const repo = { rootUri: { fsPath: dir }, state: { workingTreeChanges: [
      { status: 7, uri: { fsPath: join(dir, "a.ts") } }, { status: 7, uri: { fsPath: join(dir, "b.bin") } }, { status: 5, uri: { fsPath: join(dir, "m.ts") } },
    ] } };
    const diff = await untrackedDiff({ ...repo, state: { ...repo.state, untrackedChanges: [] } });
    expect(diff).toContain("diff --git a/a.ts b/a.ts");
    expect(diff).toContain("+export const a = 1;");
    expect(diff).toContain("(binary file)");
    expect(diff).not.toContain("m.ts");
  });
});

describe("cleanCommitMessage", () => {
  it("keeps a plain message", () => {
    expect(cleanCommitMessage("fix(core): stop leaking timers\n\nThe timer was never cleared.")).toBe("fix(core): stop leaking timers\n\nThe timer was never cleared.");
  });
  it("removes code fences, labels and wrapping quotes", () => {
    expect(cleanCommitMessage("```\nfeat: add button\n```")).toBe("feat: add button");
    expect(cleanCommitMessage("Here is the commit message:\nfeat: add button")).toBe("feat: add button");
    expect(cleanCommitMessage("\"feat: add button\"")).toBe("feat: add button");
  });
  it("keeps body bullets tight", () => {
    expect(cleanCommitMessage("feat: x\n\n- add a\n\n- fix b\n- c")).toBe("feat: x\n\n- add a\n- fix b\n- c");
  });
  it("collapses runs of blank lines", () => {
    expect(cleanCommitMessage("a\n\n\n\nb")).toBe("a\n\nb");
  });
});

describe("buildCommitPrompt", () => {
  it("includes recent subjects and the diff", () => {
    const prompt = buildCommitPrompt("diff --git a/x b/x", ["feat: one", "  ", "fix: two"]);
    expect(prompt).toContain("- feat: one");
    expect(prompt).toContain("- fix: two");
    expect(prompt).toContain("diff --git a/x b/x");
  });
  it("cuts a long diff at a line boundary", () => {
    const diff = Array.from({ length: 5000 }, (_, i) => `+line ${i}`).join("\n");
    const clipped = clipDiff(diff);
    expect(clipped.length).toBeLessThan(MAX_DIFF_CHARS + 100);
    expect(clipped).toContain("diff truncated");
    expect(clipped.split("\n").every((line) => !line.startsWith("+line") || /^\+line \d+$/.test(line))).toBe(true);
  });
});

describe("pickRepository", () => {
  const repos = [{ rootUri: { fsPath: "/a" } }, { rootUri: { fsPath: "/b" } }];
  it("matches the source control's root", () => {
    expect(pickRepository(repos, { rootUri: { fsPath: "/b" } })).toBe(repos[1]);
  });
  it("falls back to the first repository", () => {
    expect(pickRepository(repos, undefined)).toBe(repos[0]);
    expect(pickRepository([], undefined)).toBeUndefined();
  });
});
