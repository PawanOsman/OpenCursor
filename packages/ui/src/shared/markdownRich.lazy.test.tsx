/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Mermaid/KaTeX ship as separate files in the webview builds: they are injected as nonce'd script tags on first use.
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("__OC_LAZY_VENDOR__", true);
  document.head.innerHTML = "";
  document.body.innerHTML = `<div id="root" data-lazy-mermaid="https://res/lazy-mermaid.js" data-lazy-katex="https://res/lazy-katex.js" data-lazy-katex-css="https://res/lazy-katex.css"></div>`;
  const boot = document.createElement("script");
  boot.setAttribute("nonce", "abc123");
  document.body.append(boot);
});
afterEach(() => { vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).__ocKatex; delete (window as unknown as Record<string, unknown>).__ocMermaid; });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

it("loads KaTeX once as a nonce'd script plus its stylesheet, then typesets", async () => {
  const { typesetRichContent } = await import("./markdownRich");
  const a = document.createElement("span"); a.className = "md-math"; a.textContent = "x^2";
  const b = document.createElement("span"); b.className = "md-math"; b.textContent = "y";
  document.body.append(a, b);
  typesetRichContent([a]);
  typesetRichContent([b]);
  await tick();
  const injected = [...document.head.querySelectorAll("script")];
  expect(injected).toHaveLength(1);
  expect(injected[0].src).toBe("https://res/lazy-katex.js");
  expect(injected[0].nonce).toBe("abc123");
  expect(document.head.querySelector('link[rel="stylesheet"]')?.getAttribute("href")).toBe("https://res/lazy-katex.css");
  (window as unknown as Record<string, unknown>).__ocKatex = { default: { renderToString: (tex: string) => `<i>${tex}</i>` } };
  injected[0].dispatchEvent(new Event("load"));
  await tick(); await tick();
  expect(a.innerHTML).toBe("x^2"); // the stylesheet has not applied yet
  document.head.querySelector("link[data-oc-lazy]")!.dispatchEvent(new Event("load"));
  await tick(); await tick();
  expect(a.innerHTML).toBe("<i>x^2</i>");
  expect(b.innerHTML).toBe("<i>y</i>");
});

it("leaves the source in place and retries later when the bundle fails to load", async () => {
  const { typesetRichContent } = await import("./markdownRich");
  const a = document.createElement("span"); a.className = "md-math"; a.textContent = "z";
  document.body.append(a);
  typesetRichContent([a]);
  await tick();
  document.head.querySelector("script")!.dispatchEvent(new Event("error"));
  await tick(); await tick();
  expect(a.textContent).toBe("z");
  expect(document.head.querySelectorAll("script")).toHaveLength(0);
  const b = document.createElement("span"); b.className = "md-math"; b.textContent = "w";
  document.body.append(b);
  typesetRichContent([b]);
  await tick();
  expect(document.head.querySelectorAll("script")).toHaveLength(1); // a fresh attempt
});
