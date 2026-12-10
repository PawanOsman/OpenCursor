import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { readGitBranch } from "./gitBranch";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "oc-branch-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("readGitBranch", () => {
  it("reads the branch from HEAD, also from a subfolder", async () => {
    await fs.mkdir(path.join(root, ".git"));
    await fs.writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/feature/login\n");
    await fs.mkdir(path.join(root, "src", "deep"), { recursive: true });
    expect(await readGitBranch(root)).toBe("feature/login");
    expect(await readGitBranch(path.join(root, "src", "deep"))).toBe("feature/login");
  });
  it("has no branch on a detached HEAD, outside a checkout, or without a folder", async () => {
    expect(await readGitBranch(undefined)).toBeUndefined();
    expect(await readGitBranch("relative/path")).toBeUndefined();
    const plain = path.join(root, "plain");
    await fs.mkdir(path.join(plain, ".git"), { recursive: true });
    await fs.writeFile(path.join(plain, ".git", "HEAD"), "3f2a9c0d1e4b5a6978877665544332211000ffee\n");
    expect(await readGitBranch(plain)).toBeUndefined();
  });
  it("follows the gitdir pointer of a worktree", async () => {
    const real = path.join(root, "repo", ".git", "worktrees", "wt");
    await fs.mkdir(real, { recursive: true });
    await fs.writeFile(path.join(real, "HEAD"), "ref: refs/heads/wt-branch\n");
    const tree = path.join(root, "wt");
    await fs.mkdir(tree);
    await fs.writeFile(path.join(tree, ".git"), "gitdir: " + real + "\n");
    expect(await readGitBranch(tree)).toBe("wt-branch");
  });
});
