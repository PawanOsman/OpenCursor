/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { describeComputerAction } from "./computerPresentation";

describe("describeComputerAction for batches and waits", () => {
  it("lists every step of a batch", () => {
    expect(describeComputerAction({ action: "batch", actions: [{ action: "left_click", coordinate: [400, 300] }, { action: "type", text: "hello" }, { action: "key", text: "Return" }, { action: "wait", until: "stable" }] }))
      .toBe('Batch (4): Click (400, 300); Type "hello"; Press Return; Wait until stable');
    const many = describeComputerAction({ action: "batch", actions: Array.from({ length: 8 }, () => ({ action: "key" as const, text: "a" })) });
    expect(many).toContain("Batch (8):");
    expect(many.split("; ")).toHaveLength(8);
    expect(many).not.toContain("more");
  });
  it("describes wait variants", () => {
    expect(describeComputerAction({ action: "wait", duration_ms: 500 })).toBe("Wait 0.5s");
    expect(describeComputerAction({ action: "wait", until: "change" })).toBe("Wait until the screen changes");
    expect(describeComputerAction({ action: "wait" })).toBe("Wait 1s");
  });
});
