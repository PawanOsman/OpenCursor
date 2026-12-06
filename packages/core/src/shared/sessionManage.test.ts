/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { NO_FOLDER_LABEL, SESSION_TITLE_MAX, normalizeGroupOrder, normalizeSessionTitle } from "./sessionManage";

describe("normalizeSessionTitle", () => {
  it("trims, collapses whitespace and drops control characters", () => {
    expect(normalizeSessionTitle("  Fix   the\tbug \n now ")).toBe("Fix the bug now");
    expect(normalizeSessionTitle("a\u0000b\u007fc")).toBe("a b c");
  });
  it("empty means reset, non-strings are rejected, long titles are cut", () => {
    expect(normalizeSessionTitle("   ")).toBe("");
    expect(normalizeSessionTitle("")).toBe("");
    expect(normalizeSessionTitle(5)).toBeUndefined();
    expect(normalizeSessionTitle(undefined)).toBeUndefined();
    expect(normalizeSessionTitle("x".repeat(500))!.length).toBe(SESSION_TITLE_MAX);
  });
});

describe("normalizeGroupOrder", () => {
  it("keeps folder keys only, once", () => {
    expect(normalizeGroupOrder(["folder:a", "pinned", "folder:b", "folder:a", 3, "date:today"])).toEqual(["folder:a", "folder:b"]);
    expect(normalizeGroupOrder("nope")).toEqual([]);
  });
  it("uses the one label everywhere", () => { expect(NO_FOLDER_LABEL).toBe("No folder"); });
});
