/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { mentionTag, parseMentionTokens, renderMentionTokens } from "./turns";

describe("skill, plugin and MCP mention tags", () => {
  const kinds: [string, string, string][] = [
    ["skill", "acme:review", "acme:review"],
    ["plugin", "Acme Tools", "acme"],
    ["mcp", "github", "github"],
  ];

  it.each(kinds)("round-trips a %s tag through the message text", (kind, title, key) => {
    const text = `Please use ${mentionTag(kind, title, key)} for this`;
    expect(parseMentionTokens(text)).toEqual([{ kind, name: title, path: key }]);
    expect(renderMentionTokens(text)).toBe(`Please use @${title} for this`);
    expect(renderMentionTokens(text, "html")).toContain(`data-kind="${kind}"`);
  });

  it("keeps quotes, angle brackets and ampersands in a name from breaking out of the tag", () => {
    const tag = mentionTag("skill", 'a"b<c>&d', 'a"b<c>&d');
    expect(parseMentionTokens(tag)).toEqual([{ kind: "skill", name: 'a"b<c>&d', path: 'a"b<c>&d' }]);
    expect(tag.match(/</g)).toHaveLength(1);
  });

  it("parses several different mention kinds from one message in order", () => {
    const text = `${mentionTag("skill", "pdf", "pdf")} then ${mentionTag("mcp", "github", "github")} and ${mentionTag("file", "a.ts", "src/a.ts")}`;
    expect(parseMentionTokens(text).map((m) => m.kind)).toEqual(["skill", "mcp", "file"]);
  });
});
