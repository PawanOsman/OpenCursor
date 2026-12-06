/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { toolsForMode } from "./index";

vi.mock("vscode", () => ({}));

const names = (mode: Parameters<typeof toolsForMode>[0]) => toolsForMode(mode).map((tool) => tool.schema.function.name);

describe("messaging another conversation", () => {
  it.each(["ask", "plan"] as const)("is not offered in read-only %s mode (listing still is)", (mode) => {
    expect(names(mode)).not.toContain("SendConversationMessage");
    expect(names(mode)).toContain("ListConversations");
  });
  it.each(["agent", "debug"] as const)("stays available in %s mode, where the approval policy gates it", (mode) => {
    expect(names(mode)).toContain("SendConversationMessage");
  });
});
