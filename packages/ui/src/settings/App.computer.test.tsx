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

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
let post: ReturnType<typeof vi.fn>;

async function mount(desktop: boolean) {
  vi.resetModules();
  if (desktop) document.documentElement.dataset.host = "desktop"; else delete document.documentElement.dataset.host;
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  post.mockClear();
  await act(async () => root.render(<App />));
}
function receive(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
const nav = () => [...container.querySelectorAll<HTMLButtonElement>(".nav-item")].map((item) => item.textContent?.trim());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete document.documentElement.dataset.host; vi.unstubAllGlobals(); });

describe("settings navigation: Computer use", () => {
  it("is listed after Tools & MCPs in the desktop app and opens its panel", async () => {
    await mount(true);
    const labels = nav();
    expect(labels.indexOf("Computer use")).toBe(labels.indexOf("Tools & MCPs") + 1);
    act(() => [...container.querySelectorAll<HTMLButtonElement>(".nav-item")].find((item) => item.textContent?.trim() === "Computer use")!.click());
    expect(container.querySelector("h1")?.textContent).toBe("Computer use");
    expect(post.mock.calls.some(([message]) => message.type === "computerStatus")).toBe(true);
  });

  it("opens straight to the section when the host navigates there", async () => {
    await mount(true);
    receive({ type: "navigate", section: "computer" });
    expect(container.querySelector("h1")?.textContent).toBe("Computer use");
  });

  it("falls back to General for an unknown section instead of showing a blank pane", async () => {
    await mount(true);
    receive({ type: "navigate", section: "providers" });
    expect(container.querySelector("h1")?.textContent).toBe("Providers");
    receive({ type: "navigate", section: "bogus" });
    expect(container.querySelector("h1")?.textContent).toBe("General");
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(false);
    receive({ type: "navigate", section: "computer" });
    expect(container.querySelector("h1")?.textContent).toBe("General");
  });

  it("is found by its keywords in the navigation filter", async () => {
    await mount(true);
    const search = container.querySelector<HTMLInputElement>('.sidebar input[type="search"], .sidebar input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "emergency stop");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(nav()).toContain("Computer use");
  });

  it("does not exist in the VS Code extension: no nav entry, no panel, no host messages", async () => {
    await mount(false);
    expect(nav()).not.toContain("Computer use");
    receive({ type: "navigate", section: "computer" });
    expect(container.querySelector("h1")?.textContent).not.toBe("Computer use");
    expect(post.mock.calls.map(([message]) => String(message.type)).filter((type) => type.startsWith("computer"))).toEqual([]);
  });

  it("lists the Computer tool timeout only in the desktop app", async () => {
    await mount(true);
    act(() => [...container.querySelectorAll<HTMLButtonElement>(".nav-item")].find((item) => item.textContent?.trim() === "Agents")!.click());
    expect(container.textContent).toContain("Computer");
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(false);
    act(() => [...container.querySelectorAll<HTMLButtonElement>(".nav-item")].find((item) => item.textContent?.trim() === "Agents")!.click());
    expect(container.textContent).not.toMatch(/\bComputer\b/);
  });
});
