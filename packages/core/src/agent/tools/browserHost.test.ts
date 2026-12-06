/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBrowserTool } from "./browserHost";
import { setBrowserHost } from "../browser/registry";
import { BROWSER_ACTIONS, BROWSER_OBSERVE_ACTIONS, type BrowserHost } from "../browser/types";
import { actionTypesForCall, subjectFor } from "../approvalPolicy";
import { TOOL_SPECS } from "./schemas";
import { browserPrompt } from "../browser/prompt";
import { resolveMentions } from "../../context/mentions";

vi.mock("vscode", () => ({}));
vi.mock("../../context/workspaceUtils", () => ({ getWorkspaceRoot: () => process.cwd(), hasWorkspaceFolder: () => true, normalizePathInput: (p: string) => p, toWorkspacePath: (p: string) => p, findWorkspaceRoot: () => process.cwd() }));
vi.mock("../semanticIndex", () => ({}));
vi.mock("../../context/workspaceContext", () => ({}));
vi.mock("./fileScan", () => ({ scanFilesCached: async () => ({ files: [] }), scorePath: () => 0 }));

function fakeHost(over: Partial<BrowserHost> = {}): BrowserHost & { calls: { runKey: string; input: Record<string, unknown> }[] } {
  const calls: { runKey: string; input: Record<string, unknown> }[] = [];
  return {
    calls,
    enabled: () => true,
    async run(runKey, input) { calls.push({ runKey, input }); return { output: `ran ${String(input.action)}` }; },
    targetOf: (_runKey, input) => typeof input.url === "string" ? { url: input.url } : { url: "https://current.example/page", origin: "https://current.example" },
    checkDomain: () => ({ allowed: true }),
    readElement: async () => undefined,
    endRun() {},
    settings: async () => undefined,
    ...over,
  };
}
afterEach(() => setBrowserHost(undefined));

describe("Browser tool", () => {
  it("has a spec listing every action", () => {
    const spec = TOOL_SPECS.Browser;
    expect(spec).toBeDefined();
    const props = (spec.parameters as { properties: { action: { enum: string[] } } }).properties;
    expect(props.action.enum).toEqual([...BROWSER_ACTIONS]);
  });
  it("refuses without a host and when disabled", async () => {
    expect((await runBrowserTool({ action: "tabs" }, undefined, undefined)).output).toMatch(/desktop app/);
    setBrowserHost(fakeHost({ enabled: () => false }));
    expect((await runBrowserTool({ action: "tabs" }, undefined, undefined)).output).toMatch(/turned off/);
  });
  it("validates the action and forwards the run key", async () => {
    const host = fakeHost();
    setBrowserHost(host);
    expect((await runBrowserTool({ action: "nope" }, undefined, undefined)).output).toMatch(/action must be one of/);
    const r = await runBrowserTool({ action: "snapshot" }, undefined, { shellSessionKey: "run1" } as never);
    expect(r.output).toBe("ran snapshot");
    expect(host.calls[0].runKey).toBe("run1");
  });
  it("returns images, failures and caps the output", async () => {
    setBrowserHost(fakeHost({ run: async () => ({ output: "x".repeat(70_000), image: { mime: "image/png", base64: "AAA" }, failed: true }) }));
    const r = await runBrowserTool({ action: "screenshot" }, undefined, undefined);
    expect(r.image).toEqual({ mime: "image/png", base64: "AAA" });
    expect(r.outcome).toEqual({ status: "failed" });
    expect(r.output.length).toBeLessThan(61_000);
    expect(r.output).toContain("truncated");
  });
  it("describes the system prompt section", () => {
    expect(browserPrompt()).toContain("snapshot");
    expect(browserPrompt()).toContain("untrusted");
  });
});

describe("approval integration", () => {
  it("observe actions never raise a card; others are web actions", () => {
    for (const action of BROWSER_OBSERVE_ACTIONS) expect(actionTypesForCall("Browser", { action })).toEqual([]);
    for (const action of ["click", "navigate", "evaluate", "cookies", "upload_file", "batch"]) expect(actionTypesForCall("Browser", { action })).toEqual(["web"]);
  });
  it("the subject is the target url or the origin of the current tab", () => {
    setBrowserHost(fakeHost());
    expect(subjectFor("web", "Browser", { action: "navigate", url: "https://a.example/x" })).toBe("https://a.example/x");
    expect(subjectFor("web", "Browser", { action: "click", ref: "e1" })).toBe("https://current.example/page");
    setBrowserHost(undefined);
    expect(subjectFor("web", "Browser", { action: "click" })).toBe("");
    expect(subjectFor("web", "WebFetch", { url: "https://f.example" })).toBe("https://f.example");
  });
});

describe("element mentions", () => {
  const payload = {
    id: "el_ab12cd34", tabId: "bv1", url: "http://localhost:3000/", title: "Demo", label: "button#save", tag: "button",
    selectors: { css: "#save", xpath: "//*[@id=\"save\"]" }, frames: [], outerHTML: "<button id=\"save\">Save</button>", outerHTMLTruncated: false,
    computedStyle: { color: "red" }, attributes: {}, box: { x: 0, y: 0, width: 10, height: 10 }, parents: [], text: "Save", pickedAt: 1,
  };
  it("expands an element chip into an attached_element block with the tab", async () => {
    setBrowserHost(fakeHost({ readElement: async id => id === payload.id ? payload : undefined }));
    const out = await resolveMentions([{ kind: "element", name: "button#save", path: "el_ab12cd34" }], "hi", []);
    expect(out).toContain("<attached_element id=\"el_ab12cd34\" tab=\"bv1\"");
    expect(out).toContain("#save");
    expect(out).toContain("use_element");
  });
  it("notes a missing element instead of failing the message", async () => {
    setBrowserHost(fakeHost());
    const out = await resolveMentions([{ kind: "element", name: "gone", path: "el_00000000" }], "hi", []);
    expect(out).toContain("unavailable=\"true\"");
  });
  it("spends at most the per-message budget on many elements", async () => {
    const big = { ...payload, outerHTML: "<div>" + "x".repeat(19_000) + "</div>", computedStyle: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`prop-${i}`, "v".repeat(30)])) };
    setBrowserHost(fakeHost({ readElement: async () => big }));
    const out = await resolveMentions(Array.from({ length: 8 }, (_, i) => ({ kind: "element" as const, name: `e${i}`, path: "el_ab12cd34" })), "hi", []);
    expect(out.length).toBeLessThan(40_000);
    expect(out).toContain("message element budget reached");
  });
});

describe("Browser file paths", () => {
  it("uploads and PDF output outside the workspace need the outside approval", () => {
    const base = mkdtempSync(join(tmpdir(), "oc-browser-paths-"));
    const root = join(base, "proj"); mkdirSync(root);
    const inside = join(root, "a.txt");
    const outside = join(base, "secret.txt");
    expect(actionTypesForCall("Browser", { action: "upload_file", paths: [inside] }, root)).toEqual(["web"]);
    expect(actionTypesForCall("Browser", { action: "upload_file", paths: [inside, outside] }, root)).toEqual(["web", "outside"]);
    expect(actionTypesForCall("Browser", { action: "pdf", path: outside }, root)).toContain("outside");
    rmSync(base, { recursive: true, force: true });
  });
});
