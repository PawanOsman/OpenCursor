/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The desktop page loads xterm.js as its own file (lazy-xterm.js) the first time a terminal is shown.
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const globals = window as unknown as Record<string, unknown>;
class FakeTerminal {}
class FakeFit {}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const injected = () => [...document.head.querySelectorAll<HTMLScriptElement>("script")];

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("__OC_LAZY_XTERM__", true);
  document.head.innerHTML = "";
  document.body.innerHTML = `<div id="root" data-lazy-xterm="lazy-xterm.js"></div>`;
});
afterEach(() => { vi.unstubAllGlobals(); delete globals.__ocXterm; });

it("injects the bundle once, as a script tag for the file the page names, and resolves when it has run", async () => {
  const { loadXterm, loadedXterm } = await import("./xtermLoader");
  expect(loadedXterm()).toBeUndefined();
  const first = loadXterm();
  const second = loadXterm();
  expect(injected()).toHaveLength(1);
  expect(injected()[0].getAttribute("src")).toBe("lazy-xterm.js");
  // No inline code and nothing evaluated: the tag only points at a file.
  expect(injected()[0].textContent).toBe("");
  expect(loadedXterm()).toBeUndefined();
  globals.__ocXterm = { Terminal: FakeTerminal, FitAddon: FakeFit };
  injected()[0].dispatchEvent(new Event("load"));
  const module = await first;
  expect(module.Terminal).toBe(FakeTerminal);
  expect(module.FitAddon).toBe(FakeFit);
  expect(await second).toBe(module);
  expect(loadedXterm()).toBe(module);
  await loadXterm();
  expect(injected()).toHaveLength(1);
});

it("copies the page's nonce when it has one", async () => {
  const boot = document.createElement("script");
  boot.setAttribute("nonce", "abc123");
  document.body.append(boot);
  const { loadXterm } = await import("./xtermLoader");
  void loadXterm().catch(() => undefined);
  expect(injected()[0].nonce).toBe("abc123");
});

it("rejects when the file cannot be loaded and asks for it again on the next call", async () => {
  const { loadXterm, loadedXterm } = await import("./xtermLoader");
  const failed = loadXterm();
  injected()[0].dispatchEvent(new Event("error"));
  await expect(failed).rejects.toThrow("could not be loaded");
  expect(injected()).toHaveLength(0);
  expect(loadedXterm()).toBeUndefined();
  const retry = loadXterm();
  expect(injected()).toHaveLength(1);
  globals.__ocXterm = { Terminal: FakeTerminal, FitAddon: FakeFit };
  injected()[0].dispatchEvent(new Event("load"));
  expect((await retry).Terminal).toBe(FakeTerminal);
});

it("rejects when the file ran but did not provide the terminal, and can be retried", async () => {
  const { loadXterm } = await import("./xtermLoader");
  const failed = loadXterm();
  injected()[0].dispatchEvent(new Event("load"));
  await expect(failed).rejects.toThrow("did not initialise");
  expect(injected()).toHaveLength(0);
  void loadXterm().catch(() => undefined);
  expect(injected()).toHaveLength(1);
});

it("rejects without touching the page when the page does not name the file", async () => {
  document.body.innerHTML = `<div id="root"></div>`;
  const { loadXterm } = await import("./xtermLoader");
  await expect(loadXterm()).rejects.toThrow("not configured");
  expect(injected()).toHaveLength(0);
});

it("uses a bundle that is already on the page without adding a tag", async () => {
  globals.__ocXterm = { Terminal: FakeTerminal, FitAddon: FakeFit };
  const { loadXterm } = await import("./xtermLoader");
  expect((await loadXterm()).FitAddon).toBe(FakeFit);
  await tick();
  expect(injected()).toHaveLength(0);
});

it("preloading starts the same single request and swallows a failure", async () => {
  const { loadXterm, preloadXterm } = await import("./xtermLoader");
  preloadXterm();
  expect(injected()).toHaveLength(1);
  const shared = loadXterm();
  expect(injected()).toHaveLength(1);
  injected()[0].dispatchEvent(new Event("error"));
  await expect(shared).rejects.toThrow("could not be loaded");
  await tick();
});

it("preloading does nothing where xterm is part of the bundle", async () => {
  vi.stubGlobal("__OC_LAZY_XTERM__", false);
  const { preloadXterm } = await import("./xtermLoader");
  preloadXterm();
  expect(injected()).toHaveLength(0);
});
