/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { sheetOf } from "./phone";

describe("sheetOf (phone: chat or one full-screen pane)", () => {
  it("shows the chat when nothing is open or the chat was picked", () => {
    expect(sheetOf([], null, false)).toBeNull();
    expect(sheetOf(["terminal"], "terminal", true)).toBeNull();
  });

  it("shows the picked pane while it stays open", () => {
    expect(sheetOf(["terminal", "files"], "terminal", false)).toBe("terminal");
  });

  it("falls back to the most recently opened pane", () => {
    expect(sheetOf(["terminal", "files"], null, false)).toBe("files");
    expect(sheetOf(["files"], "terminal", false)).toBe("files");
  });
});
