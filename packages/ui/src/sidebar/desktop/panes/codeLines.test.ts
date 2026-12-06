/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { findLineMatches, highlightLines, languageForFile, lineTexts, markWhitespace, splitHighlightedLines } from "./codeLines";

describe("splitHighlightedLines", () => {
  it("closes and reopens spans that cross a line break", () => {
    expect(splitHighlightedLines('a<span class="code-token-comment">/* x\ny */</span> b')).toEqual([
      'a<span class="code-token-comment">/* x</span>',
      '<span class="code-token-comment">y */</span> b',
    ]);
  });
  it("keeps blank lines", () => {
    expect(splitHighlightedLines("a\n\nb")).toEqual(["a", "", "b"]);
  });
});

describe("highlightLines", () => {
  it("returns one entry per source line, without a phantom last line", () => {
    expect(highlightLines("one\r\ntwo\r\n", "plaintext")).toEqual(["one", "two"]);
    expect(highlightLines("a < b\n", "plaintext")).toEqual(["a &lt; b"]);
  });
  it("highlights multi-line constructs on every line and escapes markup", () => {
    const lines = highlightLines("const a = `x\n<b>`;\n", "javascript");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("code-token-keyword");
    expect(lines[1]).toContain("&lt;b&gt;");
    expect(lines[1]).not.toContain("<b>");
  });
});

describe("languageForFile", () => {
  it("maps names and extensions, defaulting to plain text", () => {
    expect(languageForFile("src/App.tsx")).toBe("typescript");
    expect(languageForFile("Dockerfile")).toBe("dockerfile");
    expect(languageForFile("scripts/run.sh")).toBe("bash");
    expect(languageForFile("data.unknownext")).toBe("plaintext");
    expect(languageForFile("LICENSE")).toBe("plaintext");
  });
});

describe("markWhitespace", () => {
  it("marks spaces and tabs outside tags only", () => {
    expect(markWhitespace('<span class="a b">x y</span>\t')).toBe('<span class="a b">x<span class="dk-ws-s"> </span>y</span><span class="dk-ws-t">\t</span>');
  });
});

describe("find helpers", () => {
  it("finds lines case-insensitively", () => {
    const lines = lineTexts("Alpha\nbeta\nALPHA beta\n");
    expect(lines).toEqual(["Alpha", "beta", "ALPHA beta"]);
    expect(findLineMatches(lines, "alpha")).toEqual([0, 2]);
    expect(findLineMatches(lines, "")).toEqual([]);
    expect(findLineMatches(lines, "beta", 1)).toEqual([1]);
  });
});
