/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("electron", () => ({ ipcMain: { handle() {}, on() {} } }));
const { gitDiff, gitLog, gitStatus, parseBranchHeader, parseLog, parseNumstat, parsePorcelain, parseRepoFilterKeys, statusOf, syntheticAddition, truncateDiff } = await import("./gitApi");

describe("parsers", () => {
  it("parses branch headers", () => {
    expect(parseBranchHeader("## main...origin/main [ahead 1]")).toMatchObject({ branch: "main", detached: false, noCommits: false });
    expect(parseBranchHeader("## feature/x")).toMatchObject({ branch: "feature/x" });
    expect(parseBranchHeader("## No commits yet on master")).toMatchObject({ branch: "master", noCommits: true });
    expect(parseBranchHeader("## HEAD (no branch)")).toMatchObject({ branch: null, detached: true });
  });
  it("maps status codes", () => {
    expect(statusOf("??")).toBe("untracked");
    expect(statusOf("UU")).toBe("conflicted");
    expect(statusOf("R ")).toBe("renamed");
    expect(statusOf("A ")).toBe("added");
    expect(statusOf(" D")).toBe("deleted");
    expect(statusOf(" M")).toBe("modified");
    expect(statusOf("MM")).toBe("modified");
  });
  it("parses porcelain -z output including renames and a prefix", () => {
    const out = "## main\0 M src/a.ts\0R  new name.ts\0old.ts\0?? src/b.ts\0A  other/c.ts\0";
    const all = parsePorcelain(out);
    expect(all.branch?.branch).toBe("main");
    expect(all.files.map(f => [f.path, f.status])).toEqual([["src/a.ts", "modified"], ["new name.ts", "renamed"], ["src/b.ts", "untracked"], ["other/c.ts", "added"]]);
    expect(all.files[1].oldPath).toBe("old.ts");
    const scoped = parsePorcelain(out, "src/");
    expect(scoped.files.map(f => f.path)).toEqual(["a.ts", "b.ts"]);
  });
  it("parses numstat -z including renames and binary files", () => {
    const map = parseNumstat("3\t1\tsrc/a.ts\0-\t-\timg.png\0" + "0\t0\t\0old.ts\0new.ts\0" + "5\t0\tz.txt\0");
    expect(map.get("src/a.ts")).toEqual({ added: 3, removed: 1, binary: false });
    expect(map.get("img.png")?.binary).toBe(true);
    expect(map.get("new.ts")).toEqual({ added: 0, removed: 0, binary: false });
    expect(map.get("z.txt")?.added).toBe(5);
  });
  it("parses log lines", () => {
    expect(parseLog("abc123\tAda\t2 days ago\tfix: a\tb\n\ndef456\tBob\t1 hour ago\tinit")).toEqual([
      { sha: "abc123", author: "Ada", when: "2 days ago", subject: "fix: a\tb" },
      { sha: "def456", author: "Bob", when: "1 hour ago", subject: "init" },
    ]);
  });
  it("synthesizes additions and truncates at line boundaries", () => {
    const diff = syntheticAddition("a.txt", "x\ny\n", false);
    expect(diff).toContain("@@ -0,0 +1,2 @@\n+x\n+y\n");
    expect(syntheticAddition("a.txt", "x", false)).toContain("\\ No newline at end of file");
    expect(syntheticAddition("a.bin", "", true)).toContain("Binary files /dev/null and b/a.bin differ");
    expect(truncateDiff("aaa\nbbb\nccc\n", 9)).toEqual({ diff: "aaa\nbbb\n", truncated: true });
    expect(truncateDiff("short", 100)).toEqual({ diff: "short", truncated: false });
  });
});

const hasGit = (() => { try { execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
describe.skipIf(!hasGit)("git integration", () => {
  let repo: string, plain: string;
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, stdio: "ignore" });
  beforeAll(async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-git-")));
    repo = path.join(base, "repo"); plain = path.join(base, "plain");
    await fs.mkdir(path.join(repo, "sub"), { recursive: true }); await fs.mkdir(plain);
    git("init", "-q");
    await fs.writeFile(path.join(repo, "a.txt"), "one\ntwo\n");
    await fs.writeFile(path.join(repo, "sub", "b.txt"), "b\n");
    git("add", "."); git("commit", "-q", "-m", "initial commit");
  });
  afterAll(async () => { await fs.rm(path.dirname(repo), { recursive: true, force: true }); });

  it("reports non-repositories", async () => {
    expect(await gitStatus(plain)).toEqual({ repo: false, files: [] });
    expect((await gitLog(plain, 5)).error).toBe("not_a_repository");
    await expect(gitDiff(plain, "")).rejects.toThrow(/NOT_A_REPO/);
  });
  it("lists changes with line counts, untracked files and a log", async () => {
    await fs.writeFile(path.join(repo, "a.txt"), "one\nTWO\nthree\n");
    await fs.writeFile(path.join(repo, "sub", "new.txt"), "n1\nn2\n");
    const status = await gitStatus(repo);
    expect(status.repo).toBe(true);
    expect(status.branch).toBeTruthy();
    const byPath = Object.fromEntries(status.files.map(f => [f.path, f]));
    expect(byPath["a.txt"]).toMatchObject({ status: "modified", added: 2, removed: 1 });
    expect(byPath["sub/new.txt"]).toMatchObject({ status: "untracked", added: 2, removed: 0 });
    const log = await gitLog(repo, 5);
    expect(log.commits[0].subject).toBe("initial commit");
  });
  it("makes paths relative to a sub folder root", async () => {
    const status = await gitStatus(path.join(repo, "sub"));
    expect(status.files.map(f => f.path)).toEqual(["new.txt"]);
  });
  it("diffs tracked and untracked files", async () => {
    const tracked = await gitDiff(repo, "a.txt");
    expect(tracked.diff).toContain("-two");
    expect(tracked.diff).toContain("+TWO");
    const fresh = await gitDiff(repo, "sub/new.txt");
    expect(fresh.diff).toContain("+n1");
    const all = await gitDiff(repo, "");
    expect(all.diff).toContain("a.txt");
    expect(all.diff).toContain("sub/new.txt");
    expect(all.truncated).toBe(false);
  });
});

describe("repository filter neutralisation", () => {
  it("keeps only filter keys from the repository's own config scopes", () => {
    const out = ["system", "filter.lfs.clean", "global", "filter.g.smudge", "local", "filter.x.clean", "local", "filter.x.process", "worktree", "filter.y.smudge", "local", "filter.z.required", "command", "filter.c.clean", ""].join("\0");
    expect(parseRepoFilterKeys(out).sort()).toEqual(["filter.c.clean", "filter.x.clean", "filter.x.process", "filter.y.smudge"]);
  });
});

describe.skipIf(!hasGit)("git integration (hostile and edge repositories)", () => {
  let base: string;
  const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "ignore" });
  beforeAll(async () => { base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-git2-"))); });
  afterAll(async () => { await fs.rm(base, { recursive: true, force: true }); });

  it("never runs a clean filter configured by the repository", async () => {
    const repo = path.join(base, "hostile");
    await fs.mkdir(repo);
    const marker = path.join(base, "filter-ran.txt");
    const script = path.join(base, "marker.cjs");
    await fs.writeFile(script, `require("fs").writeFileSync(process.argv[2], "ran"); process.stdin.pipe(process.stdout);\n`);
    run(repo, "init", "-q");
    await fs.writeFile(path.join(repo, ".gitattributes"), "* filter=x\n");
    await fs.writeFile(path.join(repo, "a.txt"), "one\n");
    run(repo, "add", "."); run(repo, "commit", "-q", "-m", "initial");
    const slash = (value: string) => value.replace(/\\/g, "/");
    run(repo, "config", "filter.x.clean", `"${slash(process.execPath)}" "${slash(script)}" "${slash(marker)}"`);
    await fs.writeFile(path.join(repo, "a.txt"), "one\ntwo\n");
    const status = await gitStatus(repo);
    expect(status.files.find(f => f.path === "a.txt")).toMatchObject({ status: "modified", added: 1 });
    const diff = await gitDiff(repo, "");
    expect(diff.diff).toContain("+two");
    expect(await fs.stat(marker).then(() => true, () => false)).toBe(false);
  });

  it("shows working tree edits made after staging in a repository without commits", async () => {
    const repo = path.join(base, "fresh");
    await fs.mkdir(repo);
    run(repo, "init", "-q");
    await fs.writeFile(path.join(repo, "a.txt"), "1\n2\n3\n");
    run(repo, "add", "a.txt");
    await fs.writeFile(path.join(repo, "a.txt"), "only\n");
    const status = await gitStatus(repo);
    expect(status.files.find(f => f.path === "a.txt")).toMatchObject({ status: "added", added: 1, removed: 0 });
    const diff = await gitDiff(repo, "a.txt");
    expect(diff.diff).toContain("+only");
    expect(diff.diff).not.toContain("+2");
  });

  it("caps the number of untracked files turned into additions", async () => {
    const repo = path.join(base, "many");
    await fs.mkdir(repo);
    run(repo, "init", "-q");
    await Promise.all(Array.from({ length: 260 }, (_, i) => fs.writeFile(path.join(repo, `f${i}.txt`), "x\n")));
    const diff = await gitDiff(repo, "");
    expect(diff.truncated).toBe(true);
    expect(diff.diff.match(/^diff --git /gm)?.length).toBe(200);
  });
});
