/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ showMessageBox: vi.fn(async () => ({ response: 0 })), showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock("electron", () => ({
  BrowserWindow: class {}, app: { getAppPath: () => "", getLocale: () => "en" }, clipboard: {}, dialog: native, shell: {},
}));

import * as os from "node:os";
import { Range, configureHost, window, workspace } from "./host";
import type { HostQuestion } from "@opencursor/ui/shared/hostPrompt";

function configure(answers: unknown[], canPrompt = true) {
  const asked: HostQuestion[] = [];
  configureHost({ window: {} as never, storageDir: os.tmpdir(), createPanel: () => undefined,
    prompts: { canPrompt: () => canPrompt, prompt: async request => { asked.push(request); return answers.shift() as never; } } });
  return asked;
}

beforeEach(() => { native.showMessageBox.mockClear(); });

describe("desktop host prompts while the settings dialog is open", () => {
  it("asks input boxes in the settings page", async () => {
    const asked = configure(["my-rule"]);
    expect(await window.showInputBox({ prompt: "Rule name", placeHolder: "my-rule" })).toBe("my-rule");
    expect(asked[0]).toMatchObject({ kind: "input", prompt: "Rule name", placeholder: "my-rule" });
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("returns undefined when the input box is dismissed", async () => {
    configure([undefined]);
    expect(await window.showInputBox({ prompt: "Rule name" })).toBeUndefined();
  });

  it("shows a validation problem next to the field and asks again with the typed text", async () => {
    const asked = configure(["bad name", "good-name"]);
    const result = await window.showInputBox({ prompt: "Name", validateInput: value => value.includes(" ") ? "No spaces" : undefined });
    expect(result).toBe("good-name");
    expect(asked[1]).toMatchObject({ value: "bad name", error: "No spaces" });
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("asks quick picks with their descriptions and maps the answer to the items", async () => {
    const asked = configure([[1]]);
    const items = [{ label: "Install from folder" }, { label: "Remove", description: "uninstall a plugin" }];
    expect(await window.showQuickPick(items, { placeHolder: "Plugins" })).toBe(items[1]);
    expect(asked[0]).toMatchObject({ kind: "pick", placeholder: "Plugins", items: [{ label: "Install from folder" }, { label: "Remove", description: "uninstall a plugin" }] });
  });

  it("drops editor icon references such as $(add) from list labels", async () => {
    const asked = configure([[0]]);
    await window.showQuickPick([{ label: "$(add) Install a local plugin...", description: "Skill packages" }]);
    expect(asked[0]).toMatchObject({ items: [{ label: "Install a local plugin...", description: "Skill packages" }] });
  });

  it("returns every picked item for a multi-pick and nothing when dismissed", async () => {
    configure([[0, 2], undefined]);
    expect(await window.showQuickPick(["a", "b", "c"], { canPickMany: true })).toEqual(["a", "c"]);
    expect(await window.showQuickPick(["a", "b", "c"])).toBeUndefined();
  });

  it("asks confirmations with their buttons and detail, and returns the pressed button", async () => {
    const asked = configure(["Delete", undefined]);
    expect(await window.showWarningMessage("Delete rule x?", { modal: true, detail: "It goes to the trash." }, "Delete")).toBe("Delete");
    expect(asked[0]).toEqual({ kind: "confirm", level: "warning", message: "Delete rule x?", detail: "It goes to the trash.", buttons: ["Delete"] });
    expect(await window.showWarningMessage("Reset?", { modal: true }, "Reset")).toBeUndefined();
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("shows errors without choices as an in-window notice instead of an OS box", async () => {
    const asked = configure([undefined]);
    await window.showErrorMessage("OpenCursor: open a workspace first.");
    expect(asked[0]).toMatchObject({ kind: "confirm", level: "error", buttons: [] });
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("keeps plain information notices out of the way", async () => {
    const asked = configure([]);
    await window.showInformationMessage("OpenCursor: Settings saved successfully.");
    expect(asked).toEqual([]);
  });

  it("never falls back to a native box when no window can ask", async () => {
    const asked = configure([], false);
    expect(await window.showWarningMessage("Delete?", { modal: true }, "Delete")).toBeUndefined();
    expect(await window.showInputBox({ prompt: "Name" })).toBeUndefined();
    expect(await window.showQuickPick(["a", "b"])).toBeUndefined();
    expect(asked).toEqual([]);
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });
});

describe("desktop text viewer", () => {
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  it("shows a document in a read-only in-window dialog at the revealed line", async () => {
    const asked = configure([undefined]);
    const editor = await window.showTextDocument(await workspace.openTextDocument({ content: "one\ntwo\nthree" }));
    editor.revealRange(new Range(2, 0, 2, 0));
    await tick();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: "view", text: "one\ntwo\nthree", line: 2 });
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("does nothing, and opens no window, when there is no window to show it in", async () => {
    const asked = configure([], false);
    await window.showTextDocument(await workspace.openTextDocument({ content: "x" }));
    await tick();
    expect(asked).toEqual([]);
  });
});

describe("desktop output viewer", () => {
  const tick = () => new Promise(resolve => setTimeout(resolve, 10));
  it("shows an output channel in the viewer, opened at its end", async () => {
    const asked = configure([undefined]);
    const channel = window.createOutputChannel("OpenCursor Log");
    channel.appendLine("first");
    channel.appendLine("second");
    channel.show();
    await tick();
    expect(asked[0]).toMatchObject({ kind: "view", title: "OpenCursor Log", line: 2 });
    expect((asked[0] as { text: string }).text).toContain("second");
    expect(native.showMessageBox).not.toHaveBeenCalled();
  });

  it("highlights the whole revealed range", async () => {
    const asked = configure([undefined]);
    const editor = await window.showTextDocument(await workspace.openTextDocument({ content: "a\nb\nc\nd" }));
    editor.revealRange(new Range(1, 0, 2, 0));
    await tick();
    expect(asked[0]).toMatchObject({ kind: "view", line: 1, endLine: 2 });
  });
});
