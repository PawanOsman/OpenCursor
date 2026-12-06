/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import { opencursorHome, userContentDir } from "./dataHome";

const original = process.env.OPENCURSOR_HOME;
const originalContent = process.env.OPENCURSOR_CONTENT_DIR;
afterEach(() => {
  if (original === undefined) delete process.env.OPENCURSOR_HOME; else process.env.OPENCURSOR_HOME = original;
  if (originalContent === undefined) delete process.env.OPENCURSOR_CONTENT_DIR; else process.env.OPENCURSOR_CONTENT_DIR = originalContent;
});

describe("opencursorHome", () => {
  it("defaults to ~/.opencursor", () => {
    delete process.env.OPENCURSOR_HOME;
    expect(opencursorHome()).toBe(path.join(os.homedir(), ".opencursor"));
  });
  it("honours an absolute OPENCURSOR_HOME", () => {
    const dir = path.resolve("portable-root", "home");
    process.env.OPENCURSOR_HOME = dir;
    expect(opencursorHome()).toBe(dir);
  });
  it("ignores empty and relative values", () => {
    for (const value of ["", "relative/home"]) {
      process.env.OPENCURSOR_HOME = value;
      expect(opencursorHome()).toBe(path.join(os.homedir(), ".opencursor"));
    }
  });
});

describe("userContentDir", () => {
  it("follows OPENCURSOR_HOME when no content override is set", () => {
    delete process.env.OPENCURSOR_CONTENT_DIR;
    const dir = path.resolve("portable-root", "home");
    process.env.OPENCURSOR_HOME = dir;
    expect(userContentDir()).toBe(dir);
  });
  it("prefers an absolute OPENCURSOR_CONTENT_DIR", () => {
    const dir = path.resolve("data-root", "content");
    process.env.OPENCURSOR_HOME = path.resolve("other-home");
    process.env.OPENCURSOR_CONTENT_DIR = dir;
    expect(userContentDir()).toBe(dir);
  });
  it("ignores empty and relative overrides", () => {
    delete process.env.OPENCURSOR_HOME;
    for (const value of ["", "relative/content"]) {
      process.env.OPENCURSOR_CONTENT_DIR = value;
      expect(userContentDir()).toBe(path.join(os.homedir(), ".opencursor"));
    }
  });
});
