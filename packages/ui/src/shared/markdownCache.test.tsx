/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const observed = vi.hoisted(() => ({ parse: vi.fn() }));
vi.mock("marked", async (original) => {
  const actual = await original<typeof import("marked")>();
  return { ...actual, Marked: class extends actual.Marked {
    constructor(...args: import("marked").MarkedExtension[]) {
      super(...args);
      // Count every render pass, whole-document or per block.
      const parse = this.parse, parser = this.parser.bind(this);
      const rendered = vi.fn();
      observed.parse = rendered;
      this.parse = ((...input: Parameters<typeof parse>) => { rendered(); return parse(...input); }) as typeof parse;
      this.parser = ((...input: Parameters<typeof parser>) => { rendered(); return parser(...input); }) as typeof parser;
    }
  } };
});

beforeEach(() => { vi.resetModules(); });

async function renderer() {
  const { renderMarkdown, markdownCacheStats, resetMarkdownCache } = await import("./markdown");
  return { renderMarkdown, markdownCacheStats, resetMarkdownCache, parse: observed.parse };
}

it("keeps the streaming revisions of the trailing block out of the block cache", async () => {
  const { renderMarkdown, markdownCacheStats } = await renderer();
  const settled = "First paragraph.\n\nSecond paragraph.";
  let text = settled + "\n\nTail";
  renderMarkdown(text);
  const before = markdownCacheStats();
  for (let frame = 0; frame < 500; frame++) { text += " word"; renderMarkdown(text); }
  // 500 frames of one growing paragraph: no new cache entry, and one slot for the document.
  expect(markdownCacheStats()).toEqual({ entries: before.entries, tails: 1 });
});

it("does not let a long stream push settled blocks out", async () => {
  const { renderMarkdown, parse } = await renderer();
  // An earlier message with many settled blocks (its last block is in a slot, the rest in the cache).
  const earlier = Array.from({ length: 100 }, (_, index) => `Settled paragraph ${index}.`).join("\n\n");
  renderMarkdown(earlier);
  // More frames than the cache has entries (240): each used to take an entry and evict a settled block.
  let text = "Streaming";
  for (let frame = 0; frame < 600; frame++) { text += " word"; renderMarkdown(text); }
  const calls = parse.mock.calls.length;
  renderMarkdown(earlier);
  expect(parse.mock.calls.length).toBe(calls);
});

it("renders each streamed frame once and the settled blocks never again", async () => {
  const { renderMarkdown, parse } = await renderer();
  const settled = "One.\n\nTwo.\n\nThree.";
  renderMarkdown(settled + "\n\nTail");
  const initial = parse.mock.calls.length;
  for (let frame = 1; frame <= 10; frame++) renderMarkdown(settled + "\n\nTail" + " more".repeat(frame));
  expect(parse.mock.calls.length - initial).toBe(10);
});

it("reuses a finished message when it is rendered again", async () => {
  const { renderMarkdown, parse } = await renderer();
  const message = "Intro.\n\n```js\nconsole.log(1);\n```\n\nThe end.";
  const html = renderMarkdown(message);
  const calls = parse.mock.calls.length;
  expect(renderMarkdown(message)).toBe(html);
  expect(parse.mock.calls.length).toBe(calls);
});

it("keeps the trailing block of each of several replies that stream at once", async () => {
  const { renderMarkdown, markdownCacheStats } = await renderer();
  const texts = Array.from({ length: 12 }, (_, agent) => `Agent ${agent} says`);
  for (let frame = 0; frame < 50; frame++) {
    for (let agent = 0; agent < texts.length; agent++) { texts[agent] += " word"; renderMarkdown(texts[agent]); }
  }
  expect(markdownCacheStats()).toEqual({ entries: 0, tails: 12 });
});

it("moves a trailing block to the cache once blocks follow it, without rendering it again", async () => {
  const { renderMarkdown, markdownCacheStats, parse } = await renderer();
  const fence = "```js\nconsole.log(1);\n```";
  renderMarkdown(fence);
  expect(markdownCacheStats()).toEqual({ entries: 0, tails: 1 });
  const calls = parse.mock.calls.length;
  renderMarkdown(fence + "\n\nNext");
  // Only "Next" was rendered; the fence moved from its slot to the cache.
  expect(parse.mock.calls.length - calls).toBe(1);
  expect(markdownCacheStats()).toEqual({ entries: 1, tails: 1 });
});

it("a slot pushed out by many newer documents joins the cache instead of being lost", async () => {
  const { renderMarkdown, parse } = await renderer();
  renderMarkdown("The oldest message.");
  for (let index = 0; index < 40; index++) renderMarkdown(`Unrelated message number ${index}.`);
  const calls = parse.mock.calls.length;
  renderMarkdown("The oldest message.");
  expect(parse.mock.calls.length).toBe(calls);
});

it("does not keep every revision of a document that renders as a whole while it streams", async () => {
  const { renderMarkdown, markdownCacheStats } = await renderer();
  let text = "<div>raw html</div>\n\nTail";
  for (let frame = 0; frame < 300; frame++) { text += " word"; renderMarkdown(text); }
  expect(markdownCacheStats()).toEqual({ entries: 0, tails: 1 });
});

it("forgets everything on reset", async () => {
  const { renderMarkdown, markdownCacheStats, resetMarkdownCache } = await renderer();
  renderMarkdown("One.\n\nTwo.");
  resetMarkdownCache();
  expect(markdownCacheStats()).toEqual({ entries: 0, tails: 0 });
});
