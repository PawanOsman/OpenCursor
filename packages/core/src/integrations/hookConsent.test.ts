/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const workspace = mkdtempSync(join(tmpdir(), "ocursor-hook-consent-"));
const vscodeState = vi.hoisted(() => ({ trusted: true, choice: undefined as string | undefined }));
const showWarningMessage = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => vscodeState.choice));
const showTextDocument = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));

vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => workspace }));
vi.mock("vscode", () => ({
  window: { showWarningMessage, showTextDocument },
  workspace: { get isTrusted() { return vscodeState.trusted; } },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
}));
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  // Keep user-level hook files out of the real home directory.
  return { ...actual, homedir: () => join(workspace, "home") };
});

import { initHookConsent, runnableExternalHooks } from "./hookConsent";

function memento() {
  const data = new Map<string, unknown>();
  return { get: (key: string, fallback?: unknown) => data.has(key) ? data.get(key) : fallback, update: async (key: string, value: unknown) => { data.set(key, value); }, keys: () => [...data.keys()] };
}

function writeProjectHooks(command: string) {
  mkdirSync(join(workspace, ".cursor"), { recursive: true });
  writeFileSync(join(workspace, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { beforeShellExecution: [{ command }] } }));
}

beforeEach(() => {
  vscodeState.trusted = true;
  vscodeState.choice = undefined;
  showWarningMessage.mockClear();
  showTextDocument.mockClear();
  initHookConsent({ globalState: memento() } as any);
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("project hook consent", () => {
  it("skips project hooks in an untrusted workspace without prompting", async () => {
    writeProjectHooks("echo untrusted");
    vscodeState.trusted = false;
    expect(await runnableExternalHooks()).toEqual([]);
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  it("skips declined hooks and does not re-prompt for the same content", async () => {
    writeProjectHooks("echo declined");
    expect(await runnableExternalHooks()).toEqual([]);
    expect(await runnableExternalHooks()).toEqual([]);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect((showWarningMessage.mock.calls[0] as any[])[1]).toMatchObject({ modal: true, detail: expect.stringContaining("echo declined") });
  });

  it("runs approved content and re-prompts when the file changes", async () => {
    writeProjectHooks("echo approved");
    vscodeState.choice = "Allow and Run";
    expect((await runnableExternalHooks()).map(h => h.command)).toEqual(["echo approved"]);
    vscodeState.choice = undefined;
    expect((await runnableExternalHooks()).map(h => h.command)).toEqual(["echo approved"]);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    writeProjectHooks("echo changed");
    expect(await runnableExternalHooks()).toEqual([]);
    expect(showWarningMessage).toHaveBeenCalledTimes(2);
  });

  it("never runs project hooks before the consent store is initialized", async () => {
    vi.resetModules();
    const fresh = await import("./hookConsent.js");
    writeProjectHooks("echo uninitialized");
    vscodeState.choice = "Allow and Run";
    expect(await fresh.runnableExternalHooks()).toEqual([]);
  });
});

describe("hook files too large to review in the dialog", () => {
  const writeHooks = (commands: string[]) => {
    mkdirSync(join(workspace, ".cursor"), { recursive: true });
    writeFileSync(join(workspace, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { beforeShellExecution: commands.map((command) => ({ command })) } }));
  };
  const buttons = (call: unknown[]) => call.slice(2);

  it("offers only Open File and cancel when there are more than 25 hooks, whatever the dialog returns", async () => {
    writeHooks(Array.from({ length: 26 }, (_, i) => `echo many-${i}`));
    vscodeState.choice = "Allow and Run";
    expect(await runnableExternalHooks()).toEqual([]);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    const call = showWarningMessage.mock.calls[0];
    expect(call[0]).toContain("This hook file is too large to review here. Open the file, then run the approve command again.");
    expect(call[1]).toMatchObject({ modal: true });
    expect(buttons(call)).toEqual(["Open File"]);
  });

  it("offers only Open File when one command is longer than 1000 characters, and shows Allow after the file was opened", async () => {
    writeHooks([`echo ${"x".repeat(1100)}`]);
    vscodeState.choice = "Open File";
    expect(await runnableExternalHooks()).toEqual([]);
    expect(buttons(showWarningMessage.mock.calls[0])).toEqual(["Open File"]);
    expect(showTextDocument).toHaveBeenCalledTimes(1);
    // Asked again on the next trigger: the file was opened in the editor, so the regular dialog (with Allow and Run) comes back.
    vscodeState.choice = "Allow and Run";
    expect((await runnableExternalHooks()).map((h) => h.command)).toEqual([`echo ${"x".repeat(1100)}`]);
    expect(buttons(showWarningMessage.mock.calls[1])).toEqual(["Allow and Run", "Open File"]);
  });

  it("keeps the regular dialog for exactly 25 hooks of at most 1000 characters", async () => {
    writeHooks(Array.from({ length: 25 }, (_, i) => `echo ${i} ${"y".repeat(i === 0 ? 990 : 1)}`));
    vscodeState.choice = "Allow and Run";
    expect(await runnableExternalHooks()).toHaveLength(25);
    expect(buttons(showWarningMessage.mock.calls[0])).toEqual(["Allow and Run", "Open File"]);
  });
});
