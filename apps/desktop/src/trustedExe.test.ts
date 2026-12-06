/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import { initTrustedExecutables, resolveOnPath, trustedExe } from "./trustedExe";

/** Windows paths written with "/" and converted, so no escape sequences are needed. */
const w = (text: string) => text.split("/").join("\u005c");
const files = new Set(["c:/tools/git.exe", "c:/work/git.exe", "c:/windows/system32/cmd.exe"].map(w));
const isFile = (file: string) => files.has(file.toLowerCase());
const base = { platform: "win32" as const, isFile, cwd: w("C:/Work"), env: { PATH: [".", w("C:/Work"), w("relative/bin"), w("C:/Tools"), w("C:/Windows/System32")].join(";"), PATHEXT: ".COM;.EXE;.CMD" } };

afterEach(() => initTrustedExecutables(false, []));

describe("resolveOnPath", () => {
  it("skips the working folder and relative entries", () => {
    expect(resolveOnPath("git", base)).toBe(w("C:/Tools/git.exe"));
    expect(resolveOnPath("cmd.exe", base)).toBe(w("C:/Windows/System32/cmd.exe"));
    expect(resolveOnPath("nothing", base)).toBeUndefined();
  });
  it("is case-insensitive about the working folder on Windows", () => {
    expect(resolveOnPath("git", { ...base, cwd: w("c:/tools"), env: { PATH: w("C:/Tools") } })).toBeUndefined();
  });
});

describe("trustedExe", () => {
  it("passes names through unless elevated", () => {
    initTrustedExecutables(false, ["git"], base);
    expect(trustedExe("git")).toBe("git");
  });
  it("uses the absolute path once elevated, and keeps unknown names", () => {
    initTrustedExecutables(true, ["git", "missing"], base);
    expect(trustedExe("git")).toBe(w("C:/Tools/git.exe"));
    expect(trustedExe("GIT")).toBe(w("C:/Tools/git.exe"));
    expect(trustedExe("missing")).toBe("missing");
  });
});
