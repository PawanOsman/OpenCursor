/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { acceptsSelectValue, parseTypedContext } from "./contextBudget";

describe("typed context budgets", () => {
  it.each([["262144", 262_144], [" 262,144 ", 262_144], ["1,048,576", 1_048_576], ["256k", 256_000], ["1.5M", 1_500_000], ["32", 32]])("reads %s", (text, tokens) => {
    expect(parseTypedContext(text)).toBe(tokens);
  });

  it.each(["", "k", "-32k", "1.2.3", "1,5m", "26,2144", "256kb", "banana300k", "9".repeat(30)])("rejects %j", (text) => {
    expect(parseTypedContext(text)).toBeUndefined();
  });

  it("only takes unlisted values for options with a custom range", () => {
    expect(acceptsSelectValue({ values: ["low"] }, "high")).toBe(false);
    expect(acceptsSelectValue({ values: ["128k"], custom: { min: 4096 } }, "262144")).toBe(true);
    expect(acceptsSelectValue({ values: ["128k"], custom: { min: 4096, max: 200_000 } }, "262144")).toBe(false);
  });
});
