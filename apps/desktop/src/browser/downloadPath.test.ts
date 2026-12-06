/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { uniqueDownloadPath } from "./downloadPath";

describe("uniqueDownloadPath", () => {
  const dir = path.join("x", "dl");
  it("adds a counter instead of overwriting", () => {
    const taken = new Set([path.join(dir, "a.txt"), path.join(dir, "a (1).txt")]);
    expect(uniqueDownloadPath(dir, "a.txt", p => taken.has(p))).toBe(path.join(dir, "a (2).txt"));
  });
  it("renames reserved names and trims trailing dots and spaces", () => {
    expect(uniqueDownloadPath(dir, "CON.txt", () => false)).toBe(path.join(dir, "download.txt"));
    expect(uniqueDownloadPath(dir, "nul", () => false)).toBe(path.join(dir, "download"));
    expect(uniqueDownloadPath(dir, "report. . ", () => false)).toBe(path.join(dir, "report"));
    expect(uniqueDownloadPath(dir, "..\\..\\evil:name.txt", () => false)).toBe(path.join(dir, "evil_name.txt"));
  });
});
