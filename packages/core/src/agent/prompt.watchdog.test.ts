/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { systemPrompt } from "./prompt";

describe("watchdog guidance", () => {
  it.each(["agent", "ask", "plan"] as const)("teaches waiting with a background watchdog in %s mode", (mode) => {
    const text = systemPrompt(mode);
    expect(text).toContain("Watchdogs:");
    expect(text).toContain("run_in_background=true");
    expect(text).toMatch(/hard deadline/);
    expect(text).toMatch(/exit 0 means the condition was met/);
    expect(text).toMatch(/KillShell/);
  });
});
