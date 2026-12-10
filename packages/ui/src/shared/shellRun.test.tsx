/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { renderMarkdownBlocks, shellCwd } from "./markdown";
import { terminalInput } from "../sidebar/desktop/panes/terminalModel";

describe("shell code blocks", () => {
  it("reads the directory from the fence and refuses values that are unsafe to type", () => {
    expect(shellCwd("bash cwd=/srv/app")).toBe("/srv/app");
    expect(shellCwd('powershell cwd="C:\My Proj\api"')).toBe("C:\My Proj\api");
    expect(shellCwd("bash")).toBeUndefined();
    expect(shellCwd('bash cwd="/a$(rm -rf x)"')).toBeUndefined();
    expect(shellCwd("bash cwd=/a`id`")).toBeUndefined();
  });

  it("marks only shell fences with data-cwd", () => {
    const html = renderMarkdownBlocks("```bash cwd=/srv/app\nnpm start\n```\n\n```python cwd=/x\nprint(1)\n```").join("");
    expect(html).toContain('data-cwd="/srv/app"');
    expect(html.match(/data-cwd/g)).toHaveLength(1);
  });

  it("types an optional cd, then each line followed by Enter", () => {
    expect(terminalInput("npm i\nnpm test\n", "/srv/app")).toBe('cd "/srv/app"\rnpm i\rnpm test\r');
    expect(terminalInput("ls", undefined)).toBe("ls\r");
    expect(terminalInput("ls", 'a"b')).toBe("ls\r");
  });
});
