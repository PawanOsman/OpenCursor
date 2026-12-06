/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "/" command menu and the built-in commands of the composer.

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { setMotionPreference } from "../../shared/motionPreference";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const submit = vi.fn(), cancel = vi.fn(), setMode = vi.fn();
const props = { mode: "agent" as const, onMode: setMode, models: [], modelList: [], selectedModel: "", onSelectModel: vi.fn(), onSaveModelOptions: vi.fn(), onResetModelOptions: vi.fn(), isRunning: false, isFirst: false, onSubmit: submit, onCancel: cancel };

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.clearAllMocks(); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

const editor = () => container.querySelector(".editor") as HTMLElement;
const sent = () => vi.mocked(vscode.postMessage).mock.calls.map((call) => call[0] as any);
function key(name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: name, keyCode: name === "Enter" ? 13 : 0, bubbles: true, cancelable: true, ...init });
  act(() => { editor().focus(); editor().dispatchEvent(event); });
  return event;
}
async function reply(message: Record<string, unknown>) { await act(async () => { window.dispatchEvent(new MessageEvent("message", { data: message })); }); }
function typed(text: string, extra: Partial<React.ComponentProps<typeof Composer>> = {}) {
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(<Composer {...props} {...extra} initialText={text} />));
  caretAtEnd();
}
function caretAtEnd() {
  const node = editor().querySelector("p")!.lastChild as Text;
  const range = document.createRange();
  range.setStart(node, node.length); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  act(() => { editor().dispatchEvent(new Event("input", { bubbles: true })); });
}
const names = () => [...container.querySelectorAll(".slash-popup [role=option] .slash-name")].map((el) => el.textContent);
const active = () => container.querySelector(".slash-popup [role=option].active .slash-name")?.textContent;
const menu = () => container.querySelector(".slash-popup[role=listbox]");

it("opens a listbox of the built-in commands for a slash at the start and asks the host for custom ones", () => {
  typed("/");
  expect(menu()).not.toBeNull();
  expect(names()).toEqual(["/compact", "/new", "/clear", "/model", "/mode", "/stop", "/init", "/review", "/help"]);
  expect(sent().filter((m) => m.type === "listSlashCommands")).toHaveLength(1);
  // The editor keeps focus and names the highlighted option.
  const options = [...container.querySelectorAll("[role=option]")];
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  expect(editor().getAttribute("aria-activedescendant")).toBe(options[0].id);
  expect(editor().getAttribute("aria-controls")).toBe(menu()!.id);
});

it("does not open mid-message, after the name, or for the @ menu", () => {
  typed("hello /");
  expect(menu()).toBeNull();
  typed("/mode a");
  expect(menu()).toBeNull();
  typed("/usr/bin");
  expect(menu()).toBeNull();
  typed("@");
  expect(menu()).toBeNull();
  expect(container.querySelector(".mention-popup")).not.toBeNull();
});

it("filters by name and by description and closes when nothing matches", () => {
  typed("/co");
  expect(names()).not.toContain("/stop");
  expect(names()[0]).toBe("/compact");
  typed("/summarize");
  expect(names()).toEqual(["/compact"]);
  typed("/zzzz");
  expect(menu()).toBeNull();
});

it("moves with arrows (wrapping), completes with Enter or Tab and closes with Escape", () => {
  typed("/m");
  expect(names().slice(0, 2)).toEqual(["/model", "/mode"]);
  const first = active();
  key("ArrowDown");
  expect(active()).not.toBe(first);
  key("ArrowUp"); key("ArrowUp");
  expect(active()).toBe(names().at(-1));
  key("ArrowDown");
  expect(active()).toBe(first);
  // Enter on a partial name completes it instead of sending.
  key("Enter");
  expect(menu()).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  expect(editor().textContent).toBe(`${first} `);
  typed("/mo");
  key("Tab");
  expect(editor().textContent).toMatch(/^\/mod/);
  expect(submit).not.toHaveBeenCalled();
  typed("/");
  key("Escape");
  expect(menu()).toBeNull();
  expect(editor().textContent).toBe("/");
});

it("shows host commands with their origin and keeps built-ins ahead of a same-named custom command", async () => {
  typed("/");
  const requestId = sent().find((m) => m.type === "listSlashCommands")!.requestId;
  await reply({ type: "slashCommands", requestId: requestId + 99, commands: [{ name: "stale", description: "x", source: "user" }] });
  expect(names()).not.toContain("/stale");
  await reply({ type: "slashCommands", requestId, commands: [
    { name: "git:pr", description: "Open a pull request", argumentHint: "[title]", source: "workspace" },
    { name: "new", description: "shadow", source: "user" },
  ] });
  expect(names()).toContain("/git:pr");
  expect(names().filter((n) => n === "/new")).toHaveLength(1);
  expect(container.querySelector("[data-source=workspace] .slash-source")?.textContent).toBe("project");
  expect(container.querySelector("[data-source=workspace] .slash-hint")?.textContent).toBe("[title]");
});

it("Enter on a fully typed command runs it: /mode switches mode without sending", () => {
  typed("/mode plan");
  expect(menu()).toBeNull();
  key("Enter");
  expect(setMode).toHaveBeenCalledWith("plan");
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector(".slash-notice")?.textContent).toContain("Plan");
  expect(editor().textContent).toBe("");
});

it("explains a bad /mode argument and keeps the text", () => {
  typed("/mode debug");
  key("Enter");
  expect(setMode).not.toHaveBeenCalled();
  expect(container.querySelector(".slash-notice")?.textContent).toContain("Usage");
  expect(editor().textContent).toBe("/mode debug");
});

it("/new and /clear start a conversation; in an empty one they only clear the draft", () => {
  typed("/new");
  key("Enter");
  expect(sent().filter((m) => m.type === "newConversation")).toHaveLength(1);
  typed("/clear", { isFirst: true });
  key("Enter");
  expect(sent().filter((m) => m.type === "newConversation")).toHaveLength(1);
  expect(submit).not.toHaveBeenCalled();
});

it("/stop cancels a running run and says so when idle", () => {
  typed("/stop", { isRunning: true });
  key("Enter");
  expect(cancel).toHaveBeenCalledTimes(1);
  typed("/stop");
  key("Enter");
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(container.querySelector(".slash-notice")?.textContent).toContain("Nothing is running");
});

it("/help lists the commands including the host's", async () => {
  typed("/");
  const requestId = sent().find((m) => m.type === "listSlashCommands")!.requestId;
  await reply({ type: "slashCommands", requestId, commands: [{ name: "ship", description: "Ship it", source: "user" }] });
  typed("/help");
  key("Enter");
  const text = container.querySelector(".slash-notice")?.textContent ?? "";
  expect(text).toContain("/compact");
  expect(text).toContain("/help");
});

it("/review starts the review flow: uncommitted by default, custom with instructions", () => {
  typed("/review");
  key("Enter");
  expect(sent().find((m) => m.type === "startReview")).toMatchObject({ target: { type: "uncommitted" } });
  typed("/review focus on security");
  key("Enter");
  expect(sent().filter((m) => m.type === "startReview").at(-1)).toMatchObject({ target: { type: "custom", instructions: "focus on security" } });
});

it("/init sends a normal message asking for an AGENTS.md", () => {
  typed("/init monorepo layout");
  key("Enter");
  expect(submit).toHaveBeenCalledTimes(1);
  const [text] = submit.mock.calls[0];
  expect(text).toContain("AGENTS.md");
  expect(text).toContain("monorepo layout");
});

it("/compact and custom commands are sent as typed (the host expands them)", () => {
  typed("/compact keep the API decisions");
  key("Enter");
  expect(submit).toHaveBeenLastCalledWith("/compact keep the API decisions", []);
  typed("/fix:bug 42");
  key("Enter");
  expect(submit).toHaveBeenLastCalledWith("/fix:bug 42", []);
  typed("/usr/bin is where?");
  key("Enter");
  expect(submit).toHaveBeenLastCalledWith("/usr/bin is where?", []);
});

it("ignores keys while an IME composition is in progress", () => {
  typed("/");
  const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  act(() => { editor().dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(editor().textContent).toBe("/");
});

it("does not treat slashes in an edited message as commands", () => {
  typed("/new", { editing: true });
  expect(menu()).toBeNull();
  key("Enter");
  expect(sent().some((m) => m.type === "newConversation")).toBe(false);
  expect(submit).toHaveBeenCalledWith("/new", []);
});
