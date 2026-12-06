/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { comparable, int, isInside, isPlainLocalPath, normalizeError, oneOf, opts, parseWorktrees, resolveInside, resolveRootFor, str, viewId } from "./guard";

let base: string, work: string, outside: string;
beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-guard-")));
  work = path.join(base, "work"); outside = path.join(base, "outside");
  await fs.mkdir(path.join(work, "src", "deep"), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(work, "src", "a.txt"), "a");
  await fs.writeFile(path.join(outside, "secret.txt"), "s");
});
afterAll(async () => { await fs.rm(base, { recursive: true, force: true }); });

const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return /^\[([A-Z_]+)\]/.exec((e as Error).message)?.[1] ?? "other"; } };

describe("resolveInside", () => {
  it("resolves the folder itself and nested files", async () => {
    expect((await resolveInside(work, "")).rel).toBe("");
    expect((await resolveInside(work, undefined)).abs).toBe(work);
    const file = await resolveInside(work, "src/a.txt");
    expect(file.rel).toBe("src/a.txt");
    expect(file.abs).toBe(path.join(work, "src", "a.txt"));
    expect((await resolveInside(work, "src\\deep\\")).rel).toBe("src/deep");
  });
  it("rejects traversal, absolute, drive and UNC paths", async () => {
    for (const bad of ["../outside/secret.txt", "src/../../outside", "..", "/etc/passwd", "\\\\server\\share", "//server/share", "C:\\Windows", "c:foo", path.join(outside, "secret.txt")]) {
      expect(await code(resolveInside(work, bad)), bad).toBe("BAD_PATH");
    }
  });
  it("rejects non-strings, NUL and very long input", async () => {
    expect(await code(resolveInside(work, 5))).toBe("BAD_PATH");
    expect(await code(resolveInside(work, "a\0b"))).toBe("BAD_PATH");
    expect(await code(resolveInside(work, "a".repeat(5000)))).toBe("BAD_PATH");
  });
  it("reports missing files, and allows not-yet-existing ones when asked", async () => {
    expect(await code(resolveInside(work, "nope.txt"))).toBe("NOT_FOUND");
    const future = await resolveInside(work, "src/new/file.txt", false);
    expect(future.rel).toBe("src/new/file.txt");
    expect(await code(resolveInside(work, "../x", false))).toBe("BAD_PATH");
  });
  it("refuses symlinks that leave the folder", async (context) => {
    const link = path.join(work, "escape");
    try { await fs.symlink(outside, link, "junction"); } catch { context.skip(); return; }
    expect(await code(resolveInside(work, "escape/secret.txt"))).toBe("BAD_PATH");
    expect(await code(resolveInside(work, "escape"))).toBe("BAD_PATH");
    expect(await code(resolveInside(work, "escape/new.txt", false))).toBe("BAD_PATH");
  });
});

describe("resolveRootFor", () => {
  const none = async () => [] as string[];
  it("defaults to the working folder", async () => {
    expect(await resolveRootFor(work, undefined, none)).toBe(work);
    expect(await code(resolveRootFor(undefined, undefined, none))).toBe("BAD_ROOT");
  });
  it("accepts the folder itself and listed worktrees only", async () => {
    expect(await resolveRootFor(work, work + path.sep, none)).toBe(work);
    expect(await code(resolveRootFor(work, outside, none))).toBe("BAD_ROOT");
    expect(await resolveRootFor(work, outside, async () => [outside])).toBe(outside);
    expect(await code(resolveRootFor(work, path.join(work, "src"), none))).toBe("BAD_ROOT");
  });
  it("rejects relative, non-string and missing roots", async () => {
    for (const bad of ["src", "", 5, {}, path.join(base, "missing")]) expect(await code(resolveRootFor(work, bad, async () => [outside])), String(bad)).toBe("BAD_ROOT");
  });
});

describe("helpers", () => {
  it("compares paths", () => {
    expect(isInside("/a/b", "/a/b/c", false)).toBe(true);
    expect(isInside("/a/b", "/a/bc", false)).toBe(false);
    expect(isInside("/a/b", "/a/b", false)).toBe(true);
    if (process.platform === "win32") expect(comparable("C:\\A\\B\\", true)).toBe("c:\\a\\b");
  });
  it("parses worktree list output", () => {
    expect(parseWorktrees("worktree /repo\0HEAD abc\0branch refs/heads/main\0\0worktree /repo-wt\0HEAD def\0detached\0\0")).toEqual(["/repo", "/repo-wt"]);
  });
  it("coerces arguments", () => {
    expect(str("a", "x")).toBe("a");
    expect(() => str(1, "x")).toThrow(/BAD_ARGUMENT/);
    expect(() => str("a\0", "x")).toThrow(/BAD_ARGUMENT/);
    expect(() => str("abc", "x", 2)).toThrow(/BAD_ARGUMENT/);
    expect(int(5, "n", 1, 5)).toBe(5);
    expect(() => int(1.5, "n", 1, 5)).toThrow();
    expect(() => int("5", "n", 1, 5)).toThrow();
    expect(oneOf("in", "a", ["in", "out"] as const)).toBe("in");
    expect(() => oneOf("x", "a", ["in"] as const)).toThrow();
    expect(opts(undefined)).toEqual({});
    expect(() => opts([])).toThrow();
    expect(viewId("tab_1-a")).toBe("tab_1-a");
    expect(() => viewId("../x")).toThrow();
    expect(() => viewId("a".repeat(41))).toThrow();
  });
  it("hides internal error details", () => {
    expect(normalizeError(new Error("[BAD_PATH] nope\nstack")).message).toBe("[BAD_PATH] nope");
    const raw = Object.assign(new Error("ENOENT: C:\\secret\\file"), { code: "ENOENT" });
    expect(normalizeError(raw).message).toBe("[INTERNAL] Unexpected error (ENOENT)");
    expect(normalizeError("boom").message).toBe("[INTERNAL] Unexpected error");
  });
});

describe("local path confinement", () => {
  const BS = path.win32.sep;
  const unc = BS + BS + "192.0.2.1" + BS + "share";
  const none = async () => [] as string[];
  it("recognises plain local paths", () => {
    expect(isPlainLocalPath("C:" + BS + "work", true)).toBe(true);
    expect(isPlainLocalPath("C:/work", true)).toBe(true);
    expect(isPlainLocalPath(unc, true)).toBe(false);
    expect(isPlainLocalPath("//host/share", true)).toBe(false);
    expect(isPlainLocalPath(BS + BS + "?" + BS + "C:" + BS, true)).toBe(false);
    expect(isPlainLocalPath(BS + BS + "." + BS + "pipe", true)).toBe(false);
    expect(isPlainLocalPath("relative", true)).toBe(false);
    expect(isPlainLocalPath("/home/a", false)).toBe(true);
    expect(isPlainLocalPath("a\0b", false)).toBe(false);
  });
  it.skipIf(process.platform !== "win32")("rejects a UNC root before any file system access", async () => {
    const started = Date.now();
    expect(await code(resolveRootFor(work, unc, none))).toBe("BAD_ROOT");
    expect(await code(resolveRootFor(work, "//192.0.2.1/share", none))).toBe("BAD_ROOT");
    // Unreachable hosts block realpath for ~20 s, so an early rejection is observable as speed.
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await resolveRootFor(work, work, none)).toBe(work);
  });
});
