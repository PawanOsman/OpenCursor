/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { highlightCode } from "./codeLanguages";

const span = (kind: string, text: string) => `<span class="code-token-${kind}">${text}</span>`;

describe("shell highlighting", () => {
  it("colors the command, not its arguments", () => {
    expect(highlightCode("python main.py", "powershell")).toBe(`${span("function", "python")} main.py`);
    expect(highlightCode("npm install --save-dev left-pad", "bash")).toBe(`${span("function", "npm")} install ${span("option", "--save-dev")} left-pad`);
  });

  it("finds the next command after pipes, && and new lines", () => {
    const html = highlightCode("cd app && npm test | tee out.txt\nls -la", "bash");
    expect(html).toContain(span("function", "cd"));
    expect(html).toContain(span("function", "npm"));
    expect(html).toContain(span("function", "tee"));
    expect(html).toContain(span("function", "ls"));
    expect(html).toContain(span("option", "-la"));
  });

  it("handles variables, strings, comments and PowerShell cmdlets", () => {
    const html = highlightCode('# list\n$name = "x"\nGet-ChildItem -Path $env:TEMP', "powershell");
    expect(html).toContain(span("comment", "# list"));
    expect(html).toContain(span("variable", "$name"));
    expect(html).toContain(span("string", "&quot;x&quot;"));
    expect(html).toContain(span("function", "Get-ChildItem"));
    expect(html).toContain(span("option", "-Path"));
    expect(html).toContain(span("variable", "$env:TEMP"));
  });

  it("escapes markup in the input and keeps keywords as keywords", () => {
    expect(highlightCode("echo <b>", "bash")).toBe(`${span("function", "echo")} &lt;b&gt;`);
    expect(highlightCode("if [ -f x ]; then echo hi; fi", "bash")).toContain(span("keyword", "then"));
  });
});
