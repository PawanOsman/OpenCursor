/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerEditor } from "./ComposerEditor";

let element: HTMLDivElement;
let editor: ComposerEditor;
beforeEach(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  element = document.createElement("div"); document.body.append(element);
  editor = new ComposerEditor(element, {
    onChange: vi.fn(), onCodeBlocks: vi.fn(), submitWithCtrlEnter: () => false,
    createMention: (item) => {
      const pill = document.createElement("span");
      pill.className = "mention"; pill.contentEditable = "false";
      pill.dataset.kind = item.kind; pill.dataset.path = item.path; pill.textContent = item.name;
      return pill;
    },
  });
});
afterEach(() => { editor.destroy(); element.remove(); });

describe("skill, plugin and MCP pills", () => {
  const tags = [
    '<attached type="skill" title="acme:review" content="acme:review" />',
    '<attached type="plugin" title="Acme Tools" content="acme" />',
    '<attached type="mcp" title="github" content="github" />',
  ];

  it("parses each tag into a pill of that kind, keyed by its content, and serialises back unchanged", () => {
    editor.setText(`Use ${tags.join(" and ")} now`);
    const pills = [...element.querySelectorAll<HTMLElement>(".mention")];
    expect(pills.map((p) => [p.dataset.kind, p.dataset.path, p.textContent])).toEqual([
      ["skill", "acme:review", "acme:review"], ["plugin", "acme", "Acme Tools"], ["mcp", "github", "github"],
    ]);
    expect(editor.getText()).toBe(`Use ${tags.join(" and ")} now`);
  });

  it("inserts a picked item as a pill and writes only its identity into the text (detail is not serialised)", () => {
    editor.insertMention({ kind: "skill", name: "pdf", path: "pdf", detail: "user - Read PDF files with a long description", disabled: true });
    // The editor adds a space after a pill, as it does for every kind.
    expect(editor.getText().trim()).toBe('<attached type="skill" title="pdf" content="pdf" />');
  });

  it("keeps a name with quotes and angle brackets intact", () => {
    editor.insertMention({ kind: "mcp", name: 'a"b<c>', path: 'a"b<c>' });
    const text = editor.getText().trim();
    editor.setText(text);
    expect(editor.getText().trim()).toBe(text);
    expect(element.querySelector<HTMLElement>(".mention")?.dataset.path).toBe('a"b<c>');
  });
});
