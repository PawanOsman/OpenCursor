/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @ menu for skills, plugins and MCP servers, and the disabled-server confirmation on send.

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Composer, type ComposerDraft } from "./Composer";
import { setMotionPreference } from "../../shared/motionPreference";
import { vscode } from "../../shared/vscode";
import type { MentionItem } from "../types";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const submit = vi.fn(), draftChanged = vi.fn();
const props = { mode: "agent" as const, onMode: vi.fn(), models: [], modelList: [], selectedModel: "", onSelectModel: vi.fn(), onSaveModelOptions: vi.fn(), onResetModelOptions: vi.fn(), isRunning: false, onSubmit: submit, onCancel: vi.fn(), onTabDraft: draftChanged };

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.clearAllMocks(); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.useRealTimers(); vi.unstubAllGlobals(); });

const editor = () => container.querySelector(".editor") as HTMLElement;
const sent = () => vi.mocked(vscode.postMessage).mock.calls.map((call) => call[0] as any);
const lastDraft = (): ComposerDraft => draftChanged.mock.calls[draftChanged.mock.calls.length - 1][0];
function key(target: HTMLElement, name: string) {
  const event = new KeyboardEvent("keydown", { key: name, keyCode: name === "Enter" ? 13 : 0, bubbles: true, cancelable: true });
  act(() => { target.focus(); target.dispatchEvent(event); });
  return event;
}
async function reply(message: Record<string, unknown>) { await act(async () => { window.dispatchEvent(new MessageEvent("message", { data: message })); }); }
/** Caret at the end of the editor's text, then an input event: what typing does. */
function typed(text: string) {
  // A fresh composer per call: the seed text is read once, on mount.
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(<Composer {...props} initialText={text} />));
  caretAtEnd();
}
function caretAtEnd() {
  const node = editor().querySelector("p")!.lastChild as Text;
  const range = document.createRange();
  range.setStart(node, node.length); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  act(() => { editor().dispatchEvent(new Event("input", { bubbles: true })); });
}
/** Edit the text the way a keystroke would, in the same composer (keeps the menu's state). */
function retype(text: string) {
  (editor().querySelector("p")!.lastChild as Text).data = text;
  caretAtEnd();
}
/** Let the composer's search debounce elapse. */
const debounced = () => act(async () => { await new Promise((r) => setTimeout(r, 160)); });
const last = <T,>(list: T[]): T => list[list.length - 1];
const lastSearch = () => last(sent().filter((m) => m.type === "searchMentions"));
const names = (selector: string) => [...container.querySelectorAll(selector)].map((el) => el.textContent?.trim());
const active = () => container.querySelector(".mention-popup .mention-item.active .mi-name")?.textContent;

const skill: MentionItem = { kind: "skill", name: "pdf", path: "pdf", detail: "user - Read PDF files" };
const plugin: MentionItem = { kind: "plugin", name: "PDF Tools", path: "pdf-tools", detail: "v1.0.0 - 2 skills, 0 MCP servers" };
const server: MentionItem = { kind: "mcp", name: "pdf-server", path: "pdf-server", detail: "disabled", disabled: true };
const file: MentionItem = { kind: "file", name: "pdf.ts", path: "src/pdf.ts" };

it("lists Skills, Plugins and MCP Servers as categories right after Files & Folders", async () => {
  typed("@");
  expect(names(".mention-popup .mention-item.cat .mi-name")).toEqual(["Files & Folders", "Skills", "Plugins", "MCP Servers", "Docs", "Terminals", "Past Chats"]);
  // A bare @ stays compact: recent files only, no quick results for the new kinds.
  expect(sent().some((m) => m.type === "searchFiles")).toBe(true);
  expect(sent().some((m) => m.type === "searchMentions" && m.kind === "quick")).toBe(false);
});

it("filters the category rows by name and by alias", async () => {
  typed("@serv");
  expect(names(".mention-popup .mention-item.cat .mi-name")).toEqual(["MCP Servers"]);
  typed("@skill");
  expect(names(".mention-popup .mention-item.cat .mi-name")).toEqual(["Skills"]);
});

it("asks for grouped quick results while typing and renders them under headers that arrow keys skip", async () => {
  typed("@pdf");
  await debounced();
  expect(lastSearch()).toMatchObject({ kind: "quick", query: "pdf" });
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "quick", items: [skill, file, server, plugin] });
  // Grouped in a fixed order, whatever order the host answered in.
  expect(names(".mention-popup .mention-group")).toEqual(["Files", "Skills", "Plugins", "MCP servers"]);
  expect(names(".mention-popup .mention-item:not(.cat) .mi-name")).toEqual(["pdf.ts", "pdf", "PDF Tools", "pdf-server"]);
  expect(container.querySelector(".mention-item.is-disabled .mi-name")?.textContent).toBe("pdf-server");
  expect(container.querySelectorAll(".mention-popup .mention-group.active, .mention-popup .mention-head.active")).toHaveLength(0);
  const walk: (string | null | undefined)[] = [active()];
  for (let i = 0; i < 4; i++) { key(editor(), "ArrowDown"); walk.push(active()); }
  // Four selectable items, headers never active, and the fifth press wraps around.
  expect(walk).toEqual(["pdf.ts", "pdf", "PDF Tools", "pdf-server", "pdf.ts"]);
  key(editor(), "ArrowUp");
  expect(active()).toBe("pdf-server");
});

it("inserts a skill pill with the right kind, title and key and keeps it in the draft", async () => {
  typed("Use @pdf");
  await debounced();
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "quick", items: [skill] });
  key(editor(), "Enter");
  const pill = container.querySelector<HTMLElement>(".editor .mention")!;
  expect(pill.dataset.kind).toBe("skill");
  expect(pill.dataset.path).toBe("pdf");
  expect(pill.querySelector(".mention-label")?.textContent).toBe("pdf");
  expect(pill.querySelector(".mention-x")?.getAttribute("aria-label")).toBe("Remove mention pdf");
  expect(lastDraft().text).toContain('<attached type="skill" title="pdf" content="pdf" />');
  expect(submit).not.toHaveBeenCalled();
});

it("jumps straight into a category with a typed prefix", async () => {
  typed("@skill:pd");
  await debounced();
  expect(lastSearch()).toMatchObject({ kind: "skills", query: "pd" });
  expect(names(".mention-popup .mention-head")).toEqual(["Skills"]);
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "skills", items: [skill] });
  expect(active()).toBe("pdf");
  typed("@mcp:");
  expect(lastSearch()).toMatchObject({ kind: "mcp", query: "" });
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "mcp", items: [] });
  expect(container.querySelector(".mention-empty")?.textContent).toBe("No MCP servers configured");
  typed("@plugin:x");
  await debounced();
  expect(lastSearch()).toMatchObject({ kind: "plugins", query: "x" });
  // Editing the prefix away returns to the top-level menu.
  retype("@plug");
  expect(names(".mention-popup .mention-item.cat .mi-name")).toEqual(["Plugins"]);
  expect(names(".mention-popup .mention-head")).toEqual([]);
});

it("shows a hint for an empty category and 'No matches' once something was typed", async () => {
  typed("@skill:");
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "skills", items: [] });
  expect(container.querySelector(".mention-empty")?.textContent).toBe("No skills found. Add one in Settings > Rules & Skills");
  typed("@skill:zzz");
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "skills", items: [] });
  expect(container.querySelector(".mention-empty")?.textContent).toBe("No matches");
});

it("opens the pill's object on click", async () => {
  act(() => root.render(<Composer {...props} initialText={'Run <attached type="mcp" title="github" content="github" /> now'} />));
  act(() => container.querySelector<HTMLElement>(".editor .mention-label")!.click());
  expect(sent()).toContainEqual({ type: "openMention", kind: "mcp", path: "github" });
});

// ---- Sending a draft that mentions an MCP server ----

const withServer = 'Use <attached type="mcp" title="off" content="off" /> please';
const preflight = () => sent().find((m) => m.type === "checkMentions");
function sendDraft() { act(() => root.render(<Composer {...props} initialText={withServer} />)); key(editor(), "Enter"); }

it("sends a draft without MCP mentions straight away, without asking the host", async () => {
  act(() => root.render(<Composer {...props} initialText='Use <attached type="skill" title="pdf" content="pdf" />' />));
  key(editor(), "Enter");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(preflight()).toBeUndefined();
});

it("sends when no mentioned server is disabled", async () => {
  sendDraft();
  expect(preflight()).toMatchObject({ text: withServer });
  expect(submit).not.toHaveBeenCalled();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: [] });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0][0]).toContain('<attached type="mcp" title="off" content="off" />');
  expect(container.querySelector(".mention-consent")).toBeNull();
});

it("asks before sending a disabled server and 'Enable and send' enables it first", async () => {
  sendDraft();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  const strip = container.querySelector(".mention-consent")!;
  expect(strip.textContent).toContain("off is disabled");
  expect(strip.textContent).toContain("stays enabled");
  expect([...strip.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Enable and send", "Send without it", "Cancel"]);
  expect(submit).not.toHaveBeenCalled();
  act(() => strip.querySelectorAll("button")[0].click());
  const enable = sent().find((m) => m.type === "enableMcpServers");
  expect(enable).toMatchObject({ servers: ["off"] });
  expect(submit).not.toHaveBeenCalled(); // waits for the host to finish enabling
  await reply({ type: "mcpServersEnabled", requestId: enable.requestId, enabled: ["off"] });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(container.querySelector(".mention-consent")).toBeNull();
});

it("'Send without it' sends and enables nothing", async () => {
  sendDraft();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  act(() => container.querySelectorAll<HTMLButtonElement>(".mention-consent button")[1].click());
  expect(submit).toHaveBeenCalledTimes(1);
  expect(sent().some((m) => m.type === "enableMcpServers")).toBe(false);
});

it("'Cancel' and Escape send nothing and keep the draft", async () => {
  sendDraft();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  act(() => container.querySelectorAll<HTMLButtonElement>(".mention-consent button")[2].click());
  expect(container.querySelector(".mention-consent")).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector(".editor .mention")).not.toBeNull();
  // Asking again and pressing Escape also leaves the draft untouched.
  key(editor(), "Enter");
  const again = last(sent().filter((m) => m.type === "checkMentions"));
  await reply({ type: "mentionCheckResult", requestId: again.requestId, disabled: ["off"] });
  key(editor(), "Escape");
  expect(container.querySelector(".mention-consent")).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  expect(container.querySelector(".editor .mention")).not.toBeNull();
});

it("never prompts for a message queued behind a running turn", async () => {
  act(() => root.render(<Composer {...props} isRunning initialText={withServer} />));
  key(editor(), "Enter");
  expect(preflight()).toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("sends anyway when the host does not answer the preflight in time", async () => {
  vi.useFakeTimers();
  sendDraft();
  expect(submit).not.toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(1600); });
  expect(submit).toHaveBeenCalledTimes(1);
});

// ---- Review fixes ----

it("opening a category by its alias row lists the whole category, not matches for the alias", async () => {
  typed("@mcp");
  key(editor(), "Enter"); // the only row is "MCP Servers"
  expect(lastSearch()).toMatchObject({ kind: "mcp", query: "" });
  typed("@skill");
  key(editor(), "Enter");
  expect(lastSearch()).toMatchObject({ kind: "skills", query: "" });
});

it("Enter in a category with nothing to pick does not send the literal prefix", async () => {
  typed("@skill:");
  await reply({ type: "mentionSearchResults", requestId: lastSearch().requestId, kind: "skills", items: [] });
  key(editor(), "Enter");
  expect(submit).not.toHaveBeenCalled();
});

it("switching session abandons the consent strip and never sends the other session's draft", async () => {
  act(() => root.render(<Composer {...props} focusKey="a" tabDraft={{ text: withServer, attachments: [] }} />));
  key(editor(), "Enter");
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  expect(container.querySelector(".mention-consent")).not.toBeNull();
  act(() => root.render(<Composer {...props} focusKey="b" tabDraft={{ text: "draft for B", attachments: [] }} />));
  expect(container.querySelector(".mention-consent")).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

it("switching session while the preflight is in flight sends nothing", async () => {
  act(() => root.render(<Composer {...props} focusKey="a" tabDraft={{ text: withServer, attachments: [] }} />));
  key(editor(), "Enter");
  const id = preflight().requestId;
  act(() => root.render(<Composer {...props} focusKey="b" tabDraft={{ text: "draft for B", attachments: [] }} />));
  await reply({ type: "mentionCheckResult", requestId: id, disabled: [] });
  expect(submit).not.toHaveBeenCalled();
});

it("editing the draft while the strip is open dismisses it, so a removed server is never enabled", async () => {
  sendDraft();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  expect(container.querySelector(".mention-consent")).not.toBeNull();
  act(() => { editor().dispatchEvent(new Event("input", { bubbles: true })); });
  expect(container.querySelector(".mention-consent")).toBeNull();
  expect(sent().some((m) => m.type === "enableMcpServers")).toBe(false);
});

it("the consent strip is announced to assistive tech", async () => {
  sendDraft();
  await reply({ type: "mentionCheckResult", requestId: preflight().requestId, disabled: ["off"] });
  expect(container.querySelector(".mention-consent")?.getAttribute("role")).toBe("alert");
});

it("debounces typed searches: a burst of keystrokes posts one request and a stale reply is ignored", async () => {
  typed("@pdf");
  expect(sent().some((m) => m.type === "searchMentions")).toBe(false);
  retype("@pdfx");
  retype("@pdfxy");
  await debounced();
  const searches = sent().filter((m) => m.type === "searchMentions");
  expect(searches).toHaveLength(1);
  expect(searches[0]).toMatchObject({ kind: "quick", query: "pdfxy" });
});

it("opens the @ menu while a phone keyboard is still composing the word", async () => {
  act(() => root.render(<Composer {...props} initialText="@" />));
  const node = editor().querySelector("p")!.lastChild as Text;
  const range = document.createRange();
  range.setStart(node, node.length); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  act(() => { editor().dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, inputType: "insertCompositionText" })); });
  expect(container.querySelector(".mention-popup")).not.toBeNull();
});
