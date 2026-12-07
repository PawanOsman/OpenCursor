/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { contextMenuEntries, type ContextMenuParams } from "./contextMenuModel";

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true };
const params = (partial: Partial<ContextMenuParams>): ContextMenuParams => ({ isEditable: false, selectionText: "", editFlags: flags, ...partial });
const roles = (entries: ReturnType<typeof contextMenuEntries>) => entries.map(entry => "role" in entry ? entry.role : "-");

describe("right-click menu of the chat window", () => {
  it("gives a text field the editing menu, enabled by what the field allows", () => {
    const entries = contextMenuEntries(params({ isEditable: true, editFlags: { ...flags, canCut: true, canCopy: true, canUndo: true } }));
    expect(roles(entries)).toEqual(["undo", "redo", "-", "cut", "copy", "paste", "-", "selectAll"]);
    const enabled = Object.fromEntries(entries.filter((entry): entry is Extract<typeof entry, { role: string }> => "role" in entry).map(entry => [entry.role, entry.enabled]));
    expect(enabled).toEqual({ undo: true, redo: false, cut: true, copy: true, paste: true, selectAll: true });
  });

  it("offers Paste in an empty composer and Cut only when something is selected", () => {
    const entries = contextMenuEntries(params({ isEditable: true }));
    const state = (role: string) => entries.find(entry => "role" in entry && entry.role === role) as { enabled: boolean };
    expect(state("paste").enabled).toBe(true);
    expect(state("cut").enabled).toBe(false);
    expect(state("copy").enabled).toBe(false);
  });

  it("lets selected text elsewhere be copied", () => {
    expect(roles(contextMenuEntries(params({ selectionText: "npm run build", editFlags: { ...flags, canCopy: true } })))).toEqual(["copy", "-", "selectAll"]);
  });

  it("shows nothing over plain content with no selection", () => {
    expect(contextMenuEntries(params({}))).toEqual([]);
    expect(contextMenuEntries(params({ selectionText: "   " }))).toEqual([]);
  });
});
