/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({ workspace: {}, Uri: {} }));
import { safeUserRegex } from "./shared";

describe("safeUserRegex", () => {
  it("compiles ordinary patterns with their flags", () => {
    expect(safeUserRegex("error \\d+", "m").test("an error 42")).toBe(true);
    expect(safeUserRegex("(foo|bar)baz").test("barbaz")).toBe(true);
    expect(safeUserRegex("^ready$", "m").flags).toBe("m");
  });
  it.each(["(a+)+$", "(.*)*x", "(\\w+\\s?)*$", "(a*){2,}"])("refuses the nested quantifier %s", (pattern) => {
    expect(() => safeUserRegex(pattern)).toThrow(/pattern too complex/);
  });
  it("refuses a very long pattern", () => {
    expect(() => safeUserRegex("a".repeat(501))).toThrow(/pattern too complex/);
    expect(() => safeUserRegex("a".repeat(500))).not.toThrow();
  });
  it("still reports a syntax error as an error", () => {
    expect(() => safeUserRegex("(")).toThrow(/Invalid regular expression/);
  });
});
