/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
vi.mock("node:crypto", async (original) => ({ ...(await original<typeof import("node:crypto")>()), randomUUID: () => "fixed-uuid-for-test-0000" }));
import { createConversationWorktree } from "./worktrees";
const execute = promisify(execFile);
let fixture: string, repository: string, storage: string;
async function git(...args: string[]) { return (await execute("git", ["-C", repository, ...args], { windowsHide: true })).stdout.trim(); }
beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(tmpdir(), "ocursor-worktree-clean-")); repository = path.join(fixture, "repo"); storage = path.join(fixture, "managed");
  await fs.mkdir(repository); await git("init"); await git("config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repository, "app.txt"), "x\n"); await git("add", "app.txt");
  await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
});
afterEach(async () => { await fs.rm(fixture, { recursive: true, force: true }); });

it("removes the branch and ownership record when the checkout fails, and keeps foreign directories", async () => {
  await fs.mkdir(storage, { recursive: true });
  const seed = await createConversationWorktree(repository, storage, "seed");
  const bucket = path.dirname(seed.path);
  // Git refuses a non-empty destination; that directory is not ours and must survive.
  const target = path.join(bucket, "again-fixed-uuid-f");
  await fs.mkdir(target); await fs.writeFile(path.join(target, "foreign.txt"), "keep");
  await expect(createConversationWorktree(repository, storage, "again")).rejects.toThrow("Git worktree operation failed");
  expect(await fs.readFile(path.join(target, "foreign.txt"), "utf8")).toBe("keep");
  expect(await fs.readdir(bucket)).not.toContain("again-fixed-uuid-f.json");
  expect(await git("branch", "--list", "opencursor/again-fixed-uuid-f")).toBe("");
});

it("refuses to create a worktree when its ownership record cannot be written first", async () => {
  const seed = await createConversationWorktree(repository, storage, "same");
  // Same title and (mocked) uuid: the record already exists, so no second checkout may be attempted.
  await expect(createConversationWorktree(repository, storage, "same")).rejects.toThrow("ownership record");
  expect((await fs.stat(seed.path)).isDirectory()).toBe(true);
});
