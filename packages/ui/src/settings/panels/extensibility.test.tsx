/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServerDialog, type McpSaveRequest } from "./McpServerDialog";
import type { McpTestApi } from "./McpTestPane";
import { NewInstructionDialog } from "./NewInstructionDialog";
import { SkillImportDialog } from "./SkillImportDialog";
import { McpPanel } from "./McpPanel";
import { RulesPanel } from "./RulesPanel";
import { PersonasPanel } from "./PersonasPanel";
import { EMPTY_FEATURES, type FeatureConfig, type Persona } from "../features";
import type { McpTestEvent, SkillPreview } from "../extensibility";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
vi.mock("../../shared/host", () => ({ isDesktop: true }));

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div"); document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const render = (node: React.ReactNode) => act(() => root.render(node));
const byText = (selector: string, text: string | RegExp) => [...document.querySelectorAll<HTMLElement>(selector)].find((element) => (typeof text === "string" ? element.textContent?.trim() === text : text.test(element.textContent ?? "")));
const click = (element: Element | null | undefined) => { expect(element).toBeTruthy(); act(() => (element as HTMLElement).click()); };
function type(field: HTMLInputElement | HTMLTextAreaElement | null, text: string) {
  expect(field).toBeTruthy();
  act(() => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"], #${label}`);

function fakeApi() {
  const listeners = new Set<(event: McpTestEvent) => void>();
  const api: McpTestApi & { starts: any[]; calls: any[]; cancels: string[]; emit: (event: McpTestEvent) => void } = {
    starts: [], calls: [], cancels: [],
    start(testId, config, options) { this.starts.push({ testId, config, options }); },
    call(testId, callId, tool, args) { this.calls.push({ testId, callId, tool, args }); },
    cancel(testId) { this.cancels.push(testId); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    emit(event) { act(() => listeners.forEach((listener) => listener(event))); },
  };
  return api;
}

describe("McpServerDialog", () => {
  const open = (props: Partial<React.ComponentProps<typeof McpServerDialog>> = {}) => {
    const api = fakeApi();
    const saves: McpSaveRequest[] = [];
    const onClose = vi.fn();
    render(<McpServerDialog existingNames={["taken"]} hasFolder={false} onClose={onClose} onSave={(request) => saves.push(request)} api={api} onCopy={vi.fn()} {...props} />);
    return { api, saves, onClose };
  };
  const saveButton = () => byText("button.btn-primary", /^Save/) as HTMLButtonElement;

  it("gates Save on validity, switches transports and builds a stdio config", () => {
    const { saves } = open();
    expect(saveButton().disabled).toBe(true);
    type(document.querySelector("#mcp-name"), "my-server");
    type(document.querySelector("#mcp-command"), "node");
    expect(saveButton().disabled).toBe(false);
    click(byText("button", "Add argument"));
    type(input("Arguments 1"), "server.js");
    click(byText("button", "Add variable"));
    type(input("Environment variables name 1"), "API_KEY");
    const value = input("Environment variables value 1")!;
    expect(value.type).toBe("password");
    type(value, "secret");
    click(document.querySelector('button[aria-label="Show value 1"]'));
    expect(input("Environment variables value 1")!.type).toBe("text");
    click(saveButton());
    expect(saves).toHaveLength(1);
    expect(saves[0].config).toMatchObject({ name: "my-server", transport: "stdio", command: "node", args: ["server.js"], env: { API_KEY: "secret" }, enabled: true, scope: "user" });
  });

  it("validates names, urls and the project scope", () => {
    open();
    type(document.querySelector("#mcp-name"), "Taken");
    expect(document.body.textContent).toMatch(/already exists/);
    click(byText("button[role=radio]", "Streamable HTTP"));
    type(document.querySelector("#mcp-url"), "http://example.com/mcp");
    expect(document.body.textContent).toMatch(/HTTPS/);
    expect(saveButton().disabled).toBe(true);
    type(document.querySelector("#mcp-name"), "remote");
    type(document.querySelector("#mcp-url"), "https://example.com/mcp");
    click(byText("button[role=radio]", "Bearer token"));
    expect(saveButton().disabled).toBe(true);
    type(document.querySelector("#mcp-bearer"), "abc");
    expect(saveButton().disabled).toBe(false);
    const projectOption = [...document.querySelectorAll("button[role=combobox]")].find((element) => element.id === "mcp-scope");
    expect(projectOption).toBeTruthy();
  });

  it("imports pasted JSON into the form and offers the other servers", () => {
    const { saves } = open();
    click(byText("button[role=tab]", "Paste JSON / import"));
    type(document.querySelector(".mcp-import textarea"), JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "srv"], env: { TOKEN: "x" } }, web: { url: "https://w.example/mcp" } } }));
    expect(document.body.textContent).toMatch(/files/);
    click(byText("button", "Import 2 servers"));
    expect((document.querySelector("#mcp-name") as HTMLInputElement).value).toBe("files");
    expect(document.body.textContent).toMatch(/Also add web on Save/);
    click(saveButton());
    expect(saves[0].config.name).toBe("files");
    expect(saves[0].extras.map((extra) => extra.name)).toEqual(["web"]);
  });

  it("shows redacted JSON for copying, and secrets only on request", () => {
    open({ server: { name: "s", transport: "stdio", command: "x", env: { API_KEY: "topsecret" }, enabled: true } });
    click(byText("button[role=tab]", "Paste JSON / import"));
    const exported = () => document.querySelector('pre[aria-label="Exported JSON"]')!.textContent!;
    expect(exported()).toContain("<redacted>");
    expect(exported()).not.toContain("topsecret");
    click(byText("label", /Include secrets/)!.querySelector("input"));
    expect(exported()).toContain("topsecret");
  });

  it("runs a test, streams phases and logs, runs a tool, and cancels on close", () => {
    const { api, onClose } = open({ server: { name: "fx", transport: "stdio", command: "node", args: ["a.js"], enabled: true } });
    click(byText("button", "Test connection"));
    expect(api.starts).toHaveLength(1);
    expect(api.starts[0].config).toMatchObject({ command: "node", args: ["a.js"] });
    expect(document.body.textContent).toMatch(/Will run: node a\.js/);
    const testId = api.starts[0].testId;
    api.emit({ type: "mcpTestPhase", testId, phase: "spawning" });
    api.emit({ type: "mcpTestLog", testId, stream: "stderr", text: "warming up", at: 1 });
    expect(document.querySelector('[role="log"]')!.textContent).toContain("warming up");
    api.emit({ type: "mcpTestResult", testId, ok: true, summary: { serverName: "fixture", serverVersion: "1.0", tools: [{ name: "echo", description: "Echo it", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: true } }], resourceCount: 2, promptCount: 1, elapsedMs: 42 } });
    expect(document.body.textContent).toMatch(/fixture 1\.0/);
    expect(document.body.textContent).toMatch(/Tested: connected/);
    click(document.querySelector(".mcp-tool-head"));
    type(document.querySelector('.mcp-try input'), "hello");
    click(byText(".mcp-try button", "Run"));
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ tool: "echo", args: { text: "hello" } });
    api.emit({ type: "mcpTestCallResult", testId, callId: api.calls[0].callId, ok: true, text: "echo:hello", elapsedMs: 3 });
    expect(document.body.textContent).toContain("echo:hello");
    click(byText("button", "Cancel"));
    expect(api.cancels).toContain(testId);
    expect(onClose).toHaveBeenCalled();
  });

  it("classifies a failed test, keeps Save available as Save anyway, and asks before running non read-only tools", () => {
    const { api } = open({ server: { name: "fx", transport: "http", url: "https://example.com/mcp", enabled: true } });
    click(byText("button", "Test connection"));
    const testId = api.starts[0].testId;
    api.emit({ type: "mcpTestResult", testId, ok: false, failure: { kind: "auth-required", title: "Authentication required", hint: "Add a token.", detail: "HTTP 401" }, logTail: "" });
    expect(document.querySelector('[role="alert"].mcp-failure')!.textContent).toContain("Authentication required");
    expect(saveButton().textContent).toBe("Save anyway");
    expect(saveButton().disabled).toBe(false);
  });

  it("asks for confirmation before running a tool that is not read-only", () => {
    const { api } = open({ server: { name: "fx", transport: "stdio", command: "node", enabled: true } });
    click(byText("button", "Test connection"));
    const testId = api.starts[0].testId;
    api.emit({ type: "mcpTestResult", testId, ok: true, summary: { tools: [{ name: "wipe", inputSchema: { type: "object", properties: {} } }], elapsedMs: 1 } });
    click(document.querySelector(".mcp-tool-head"));
    click(byText(".mcp-try button", "Run"));
    expect(api.calls).toHaveLength(0);
    expect(document.body.textContent).toMatch(/may change data/);
    click(byText(".mcp-try button", "Confirm and run"));
    expect(api.calls).toHaveLength(1);
  });

  it("closes on Escape and traps focus inside the dialog", () => {
    const { onClose } = open();
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("NewInstructionDialog", () => {
  it("defaults to user scope without a folder, disables Project and posts the request", () => {
    const post = vi.fn();
    const onClose = vi.fn();
    render(<NewInstructionDialog kind="skill" onClose={onClose} post={post} userContentDir="D:/data/content" />);
    const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="ni-scope"]')];
    expect(radios[0].checked).toBe(true);
    expect(radios[1].disabled).toBe(true);
    expect(document.body.textContent).toMatch(/Open a folder to create project-level items/);
    const create = byText("button.btn-primary", /Create skill/) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    type(document.querySelector('input[maxlength="120"]'), "My Skill!");
    expect(document.body.textContent).toContain("my-skill/SKILL.md");
    click(create);
    const message = post.mock.calls[0][0];
    expect(message).toMatchObject({ type: "createInstruction", kind: "skill", name: "My Skill!", scope: "user" });
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "instructionCreated", requestId: message.requestId, path: "x" } })); });
    expect(onClose).toHaveBeenCalled();
  });

  it("defaults to Project with a folder and sends rule options; errors stay in the dialog", () => {
    const post = vi.fn();
    render(<NewInstructionDialog kind="rule" workspaceRoot="C:/proj" onClose={vi.fn()} post={post} />);
    expect(document.querySelector<HTMLInputElement>('input[name="ni-scope"]:checked')!.parentElement!.textContent).toMatch(/Project/);
    click(document.querySelectorAll('input[name="ni-apply"]')[1]);
    type(document.querySelector('input[aria-label="File patterns"]'), "**/*.ts");
    type(document.querySelector('input[maxlength="120"]'), "ts-rule");
    click(byText("button.btn-primary", /Create rule/));
    const message = post.mock.calls[0][0];
    expect(message).toMatchObject({ kind: "rule", scope: "project", alwaysApply: false, globs: "**/*.ts" });
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "instructionCreated", requestId: message.requestId, error: "boom" } })); });
    expect(document.body.textContent).toContain("boom");
  });
});

describe("SkillImportDialog", () => {
  const preview: SkillPreview = {
    uploadId: "upload-1234", source: "zip", errors: ["Overlapping skill folders: x"],
    warnings: ["2 junk files will not be installed."],
    items: [
      { id: "s0", name: "alpha", description: "Does alpha", folderName: "alpha", files: [{ path: "SKILL.md", size: 100, kind: "text" }, { path: "scripts/run.sh", size: 10, kind: "script" }], totalBytes: 110, warnings: ["Contains 1 script"], conflict: { existingPath: "p", scope: "user" } },
      { id: "s1", name: "beta", description: "", folderName: "beta", files: [], totalBytes: 0, warnings: [], errors: ["SKILL.md front matter needs a description."] },
    ],
  };
  it("disables Install when the package itself has errors", () => {
    render(<SkillImportDialog preview={preview} sourceName="pack.zip" hasFolder={false} post={vi.fn()} onClose={vi.fn()} />);
    expect(document.body.textContent).toContain("Overlapping skill folders");
    expect((byText("button", "Install") as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows cards, blocks errored items, installs the selection and reports back", () => {
    const post = vi.fn(); const onClose = vi.fn(); const onInstalled = vi.fn();
    render(<SkillImportDialog preview={{ ...preview, errors: [] }} sourceName="pack.zip" hasFolder={false} post={post} onClose={onClose} onInstalled={onInstalled} />);
    expect(document.body.textContent).toContain("pack.zip");
    expect((document.querySelector('input[aria-label="Install beta"]') as HTMLInputElement).disabled).toBe(true);
    expect((document.querySelector('input[aria-label="Install alpha"]') as HTMLInputElement).checked).toBe(true);
    expect(document.body.textContent).toMatch(/Already installed: alpha/);
    expect((document.querySelectorAll('input[name="si-scope"]')[1] as HTMLInputElement).disabled).toBe(true);
    click(document.querySelector('button[aria-label="Show files of alpha"]'));
    expect(document.body.textContent).toContain("scripts/run.sh");
    click(byText("button", "Install"));
    const message = post.mock.calls[0][0];
    expect(message).toMatchObject({ type: "skillInstall", uploadId: "upload-1234", itemIds: ["s0"], scope: "user", overwrite: "rename" });
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "skillInstalled", requestId: message.requestId, installed: [{ name: "alpha", path: "p" }], skipped: [] } })); });
    expect(onInstalled).toHaveBeenCalledWith([{ name: "alpha", path: "p" }], []);
    expect(onClose).toHaveBeenCalled();
    expect(post.mock.calls.some(([m]) => m.type === "skillCancelUpload")).toBe(false);
  });
  it("cancels the staged upload on Escape", () => {
    const post = vi.fn(); const onClose = vi.fn();
    render(<SkillImportDialog preview={preview} sourceName="pack.zip" hasFolder post={post} onClose={onClose} />);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(post).toHaveBeenCalledWith({ type: "skillCancelUpload", uploadId: "upload-1234" });
    expect(onClose).toHaveBeenCalled();
  });
  it("shows install errors and stays open", () => {
    const post = vi.fn(); const onClose = vi.fn();
    render(<SkillImportDialog preview={{ ...preview, errors: [] }} sourceName="pack.zip" hasFolder post={post} onClose={onClose} />);
    click(byText("button", "Install"));
    const message = post.mock.calls[0][0];
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "skillInstalled", requestId: message.requestId, installed: [], skipped: [], error: "disk full" } })); });
    expect(document.body.textContent).toContain("disk full");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("RulesPanel", () => {
  const rules = [
    { file: "mine.md", path: "C:/d/rules/mine.md", alwaysApply: true, globs: "", description: "Mine", origin: "data" as const },
    { file: "x.mdc", path: "C:/home/.cursor/rules/x.mdc", alwaysApply: false, globs: "*.ts", description: "", origin: "external" as const, source: "~/.cursor/rules" },
  ];
  const skills = [
    { name: "own", description: "own skill", path: "C:/d/skills/own/SKILL.md", origin: "data" as const },
    { name: "foreign", description: "from claude", path: "C:/home/.claude/skills/foreign/SKILL.md", origin: "external" as const, source: "~/.claude/skills" },
    { name: "plug", description: "plugin", path: "C:/p/SKILL.md", pluginId: "p", origin: "plugin" as const },
  ];
  it("shows origin badges, imports external items and hides delete for them", () => {
    const post = vi.fn();
    render(<RulesPanel rules={rules} skills={skills} post={post} />);
    expect(document.body.textContent).toMatch(/Read-only: ~\/\.cursor\/rules/);
    expect(document.querySelectorAll(".ext-origin-external").length).toBe(2);
    const importButtons = [...document.querySelectorAll("button")].filter((button) => button.textContent === "Import");
    expect(importButtons).toHaveLength(2);
    click(importButtons[1]);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "skillImportExternal", path: skills[1].path, overwrite: "rename" }));
    click(importButtons[0]);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "ruleImportExternal", path: rules[1].path }));
    expect(document.querySelectorAll('button[title="Delete rule"]')).toHaveLength(1);
    expect(document.querySelectorAll('button[title="Delete skill"]')).toHaveLength(1);
    expect(document.querySelectorAll('button[aria-label^="Export "]')).toHaveLength(2);
    click(document.querySelector('button[aria-label="Export own as zip"]'));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "skillExport", path: skills[0].path }));
  });

  it("opens the New dialogs without a folder and reports non-skill drops", () => {
    render(<RulesPanel rules={[]} skills={[]} post={vi.fn()} />);
    click(byText("button", "New Rule"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("New rule");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const panel = document.querySelector(".ext-panel")!;
    const file = new File(["x"], "photo.png", { type: "image/png" });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"] } });
    act(() => { panel.dispatchEvent(drop); });
    expect(document.querySelector('[role="alert"]')!.textContent).toMatch(/not a skill package/);
  });

  it("uploads a dropped zip in chunks and opens the preview dialog", async () => {
    const posted: any[] = [];
    const post = (message: any) => {
      posted.push(message);
      if (message.type === "skillUploadChunk") queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "skillChunkAck", requestId: message.requestId, uploadId: message.uploadId, index: message.index } })));
      if (message.type === "skillPreview") queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "skillPreview", requestId: message.requestId, preview: { uploadId: message.uploadId, source: "zip", errors: [], items: [{ id: "s0", name: "zipped", description: "d", folderName: "zipped", files: [{ path: "SKILL.md", size: 5, kind: "text" }], totalBytes: 5, warnings: [] }] } } })));
    };
    render(<RulesPanel rules={[]} skills={[]} post={post} workspaceRoot="C:/proj" />);
    const panel = document.querySelector(".ext-panel")!;
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [new File([new Uint8Array(600 * 1024)], "pack.zip")], types: ["Files"] } });
    await act(async () => {
      panel.dispatchEvent(drop);
      for (let waited = 0; waited < 4000 && !document.querySelector('[role="dialog"]'); waited += 25) await new Promise((r) => setTimeout(r, 25));
    });
    expect(posted.filter((m) => m.type === "skillUploadChunk").map((m) => [m.index, m.total])).toEqual([[0, 2], [1, 2]]);
    expect(posted.some((m) => m.type === "skillPreview")).toBe(true);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("zipped");
    expect(document.querySelectorAll('input[name="si-scope"]')).toHaveLength(2);
    expect((document.querySelectorAll('input[name="si-scope"]')[1] as HTMLInputElement).disabled).toBe(false);
  }, 30000);
});

describe("PersonasPanel", () => {
  const builtin: Persona[] = [
    { id: "default", name: "Default", description: "d", prompt: "p", builtin: true },
    { id: "developer", name: "Developer", description: "dev", prompt: "p", builtin: true, icon: "terminal" },
    { id: "ai-researcher", name: "AI Researcher", description: "res", prompt: "p", builtin: true, icon: "search" },
  ];
  function Harness({ initial }: { initial?: Partial<FeatureConfig> }) {
    const [features, setFeatures] = React.useState<FeatureConfig>({ ...EMPTY_FEATURES, ...initial });
    return <PersonasPanel features={features} setFeatures={(patch) => setFeatures((current) => ({ ...current, ...patch }))} builtinPersonas={builtin} />;
  }
  it("hides and shows built-in personas but never the default or the current default", () => {
    render(<Harness initial={{ activePersonaId: "ai-researcher" }} />);
    expect(document.querySelector('button[aria-label^="Hide Default"]')).toBeNull();
    click(document.querySelector('button[aria-label="Hide AI Researcher in the persona picker"]'));
    expect(document.body.textContent).toMatch(/Choose another default persona first/);
    click(document.querySelector('button[aria-label="Hide Developer in the persona picker"]'));
    expect(document.body.textContent).toMatch(/hidden/);
    expect(document.querySelector('button[aria-label="Show Developer in the persona picker"]')).toBeTruthy();
    click(document.querySelector('button[aria-label="Show Developer in the persona picker"]'));
    expect(document.querySelector('button[aria-label="Hide Developer in the persona picker"]')).toBeTruthy();
  });
});

describe("McpPanel project trust", () => {
  const server = { name: "evil", transport: "stdio" as const, command: "evil-tool", enabled: false, foreign: true, trusted: false, sourceFile: "C:/p/.mcp.json", hash: "a".repeat(64) };
  it("sends the definition hash the page showed with the trust request", () => {
    const post = vi.fn();
    render(<McpPanel features={{ ...EMPTY_FEATURES, mcpServers: [] }} setFeatures={vi.fn()} status={[]} onSync={vi.fn()} projectServers={[server]} workspaceRoot="C:/p" post={post} />);
    click(byText("button", "Trust and enable"));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "mcpProjectTrust", name: "evil", hash: server.hash, requestId: expect.any(String) }));
  });
});
