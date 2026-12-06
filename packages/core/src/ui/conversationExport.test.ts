/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { conversationToMarkdown, exportExtension, parseExportFormat, serializeConversation } from "./conversationExport";

const conv = {
  id: "c1", title: "Fix bug", createdAt: Date.UTC(2026, 0, 2), updatedAt: 1, steps: [],
  turns: [
    { role: "user", text: "please fix" },
    { role: "assistant", blocks: [
      { kind: "text", text: "Looking." },
      { kind: "tool", callId: "t", name: "read_file", input: { path: "a.ts" }, status: "completed", result: "const x = ```1```" },
      { kind: "error", message: "boom" },
    ] },
  ],
} as never;

describe("conversation export", () => {
  it("defaults to json and only accepts known formats", () => {
    expect(parseExportFormat(undefined)).toBe("json");
    expect(parseExportFormat("markdown")).toBe("markdown");
    expect(parseExportFormat("pdf")).toBe("json");
    expect(exportExtension("markdown")).toBe("md");
    expect(JSON.parse(serializeConversation(conv, "json")).title).toBe("Fix bug");
  });

  it("renders a markdown transcript with safe fences", () => {
    const md = conversationToMarkdown(conv);
    expect(md).toContain("# Fix bug");
    expect(md).toContain("## User\n\nplease fix");
    expect(md).toContain("Looking.");
    expect(md).toContain("**Tool: read_file** (completed)");
    expect(md).toContain("````\nconst x = ```1```\n````");
    expect(md).toContain("> Error: boom");
  });
});
