/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { baseName, breadcrumbs, fileExtension, formatBytes, isAbsolutePath, joinRoot, parentPath, toRootRelative } from "./pathUtils";

describe("toRootRelative", () => {
  it("makes absolute Windows paths relative, ignoring case and slash style", () => {
    expect(toRootRelative("C:\\Work\\app", "c:/work/APP/src\\a.ts")).toBe("src/a.ts");
    expect(toRootRelative("C:\\Work\\app\\", "C:\\Work\\app")).toBe("");
  });
  it("is case sensitive on posix roots", () => {
    expect(toRootRelative("/home/me/app", "/home/me/app/src/a.ts")).toBe("src/a.ts");
    expect(toRootRelative("/home/me/app", "/home/me/App/src/a.ts")).toBeNull();
    expect(toRootRelative("/", "/etc/hosts")).toBe("etc/hosts");
  });
  it("rejects paths outside the folder and traversal", () => {
    expect(toRootRelative("C:\\Work\\app", "C:\\Work\\app2\\a.ts")).toBeNull();
    expect(toRootRelative("C:\\Work\\app", "D:\\x")).toBeNull();
    expect(toRootRelative("/a", "/a/../b")).toBeNull();
    expect(toRootRelative("/a", "../b")).toBeNull();
    expect(toRootRelative(undefined, "/a/b")).toBeNull();
    expect(toRootRelative("/a", "")).toBeNull();
  });
  it("normalizes already relative paths", () => {
    expect(toRootRelative("/a", "./src//a.ts")).toBe("src/a.ts");
    expect(toRootRelative(undefined, "src\\a.ts")).toBe("src/a.ts");
  });
});

describe("path helpers", () => {
  it("joins with the separator of the root", () => {
    expect(joinRoot("C:\\Work\\app", "src/a.ts")).toBe("C:\\Work\\app\\src\\a.ts");
    expect(joinRoot("/home/me/app/", "src/a.ts")).toBe("/home/me/app/src/a.ts");
    expect(joinRoot("ssh://cfg%3Ah/~", "a.ts")).toBe("~/a.ts");
    expect(joinRoot("ssh://cfg%3Ah/~", "")).toBe("~");
    expect(joinRoot("/x", "")).toBe("/x");
  });
  it("splits names, parents and crumbs", () => {
    expect(baseName("a/b/c.txt")).toBe("c.txt");
    expect(baseName("C:\\a\\b")).toBe("b");
    expect(parentPath("a/b/c.txt")).toBe("a/b");
    expect(parentPath("a")).toBe("");
    expect(breadcrumbs("a/b/c")).toEqual([{ name: "a", path: "a" }, { name: "b", path: "a/b" }, { name: "c", path: "a/b/c" }]);
    expect(breadcrumbs("")).toEqual([]);
    expect(isAbsolutePath("C:\\x")).toBe(true);
    expect(isAbsolutePath("src/x")).toBe(false);
  });
  it("finds extensions", () => {
    expect(fileExtension("src/App.TSX")).toBe("tsx");
    expect(fileExtension(".env")).toBe("");
    expect(fileExtension("Makefile")).toBe("");
  });
  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(256 * 1024)).toBe("256 KiB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MiB");
    expect(formatBytes(-1)).toBe("");
  });
});
