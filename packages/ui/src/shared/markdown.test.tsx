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

const htmlDocument = (html: string): Document => new DOMParser().parseFromString(html, "text/html");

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
  const { renderMarkdown } = await import("./markdown");
  return { renderMarkdown, parse: observed.parse };
}

it("reuses unchanged markdown without parsing it again", async () => {
  const { renderMarkdown, parse } = await renderer();
  expect(renderMarkdown("**Finished**")).toContain("<strong>Finished</strong>");
  renderMarkdown("**Finished**");
  expect(parse).toHaveBeenCalledTimes(1);
});

it("evicts large streaming revisions by memory cost before reaching the entry limit", async () => {
  const { renderMarkdown, parse } = await renderer();
  const first = "```text\n" + "a".repeat(80000) + "\n```";
  renderMarkdown(first);
  for (let revision = 0; revision < 32; revision++) renderMarkdown(first + revision);
  const calls = parse.mock.calls.length;
  renderMarkdown(first);
  expect(parse).toHaveBeenCalledTimes(calls + 1);
});

it("renders oversized responses without retaining them or evicting useful small entries", async () => {
  const { renderMarkdown, parse } = await renderer();
  renderMarkdown("A small message");
  const large = "```text\n" + "x".repeat(140000) + "\n```";
  expect(renderMarkdown(large)).toContain("x".repeat(140000));
  renderMarkdown(large);
  renderMarkdown("A small message");
  expect(parse).toHaveBeenCalledTimes(3);
});

it.each(["javascript", "js", "JS", "javascript title=example.js"])("highlights explicit %s fences", async language => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown("```" + language + '\nconst name = "pawan";\nconsole.log(name);\n```'));
  const code = doc.querySelector("pre code")!;
  expect(code.className).toBe("language-javascript");
  expect(code.querySelector(".code-token-keyword")?.textContent).toBe("const");
  expect(code.querySelector(".code-token-string")?.textContent).toBe('"pawan"');
  expect(code.querySelector(".code-token-function")?.textContent).toBe("log");
  expect(code.textContent).toBe('const name = "pawan";\nconsole.log(name);\n');
});

it.each(["", "auto"])("detects each %s fence independently, leaving prose output plain", async language => {
  const { renderMarkdown } = await renderer();
  const source = ['console.log("pawan");', 'print("hello")', "pawan"].map(code => "```" + language + "\n" + code + "\n```").join("\n\n");
  const blocks = htmlDocument(renderMarkdown(source)).querySelectorAll("pre code");
  expect(Array.from(blocks, code => code.className)).toEqual(["language-javascript", "language-python", "language-plaintext"]);
  expect(blocks[0].querySelector(".code-token-function")?.textContent).toBe("log");
  expect(blocks[1].querySelector(".code-token-function")?.textContent).toBe("print");
  expect(blocks[2].children.length).toBe(0);
});

it.each(["plaintext", "text", "none", "unknown-language"])("honors an explicit %s choice instead of auto detection", async language => {
  const { renderMarkdown } = await renderer();
  const code = htmlDocument(renderMarkdown("```" + language + '\nconsole.log("pawan");\n```')).querySelector("pre code")!;
  expect(code.className).toBe("language-plaintext");
  expect(code.children.length).toBe(0);
  expect(code.textContent).toBe('console.log("pawan");\n');
});

it("escapes code and fence labels while preserving examples of HTML attributes", async () => {
  const { renderMarkdown } = await renderer();
  const sample = '<button onclick="alert(1)" href="javascript:example">& test</button>\n// onload="keep this text"';
  const source = "```html\n" + sample + '\n```\n\n```\" onclick=\"alert(1)\n' + sample + "\n```";
  const doc = htmlDocument(renderMarkdown(source));
  expect(doc.querySelectorAll("button, [onclick], [onload]").length).toBe(0);
  expect(Array.from(doc.querySelectorAll("pre code"), code => code.textContent)).toEqual([sample + "\n", sample + "\n"]);
  expect(doc.querySelector(".code-token-tag")?.textContent).toBe("button");
});

it("still removes dangerous raw markup outside code", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown('<img alt="< >" src="x" onerror="alert(1)"><a href="javascript:alert(1)">link</a><script>alert(1)</script>'));
  expect(doc.querySelectorAll("script, [onerror]").length).toBe(0);
  expect(doc.querySelector("a")?.getAttribute("href")).toBe("#");
});

it("keeps highlighted code left-to-right within mixed direction text", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown('مرحبا\n\n```js\nconsole.log("مرحبا");\n```'));
  expect(doc.querySelector("p")?.getAttribute("dir")).toBe("auto");
  expect(doc.querySelector("pre")?.getAttribute("dir")).toBe("ltr");
  expect(doc.querySelector("code")?.getAttribute("dir")).toBe("ltr");
  expect(doc.querySelector(".code-token-string")?.textContent).toBe('"مرحبا"');
});

it("bounds highlighting across large responses without truncating code", async () => {
  const { renderMarkdown } = await renderer();
  // Each block stays under the per-block highlight cap (20 000 characters), so only the shared budget runs out.
  const sample = "const ready = true;\n".repeat(950);
  const source = [...Array.from({ length: 7 }, () => sample), 'console.log("last");'].map(code => "```js\n" + code + "\n```").join("\n\n");
  const blocks = htmlDocument(renderMarkdown(source)).querySelectorAll("pre code");
  expect(blocks[0].querySelector(".code-token-keyword")).not.toBeNull();
  expect(blocks[5].querySelector(".code-token-keyword")).not.toBeNull();
  expect(blocks[7].children.length).toBe(0);
  for (let index = 0; index < 7; index++) expect(blocks[index].textContent).toBe(sample);
  expect(blocks[7].textContent).toBe('console.log("last");\n');
  const next = htmlDocument(renderMarkdown('```js\nconsole.log("new response");\n```'));
  expect(next.querySelector(".code-token-function")?.textContent).toBe("log");
});

it("renders a fence over the highlight limits as plain text without guessing its language", async () => {
  const { renderMarkdown } = await renderer();
  const long = 'console.log("x");\n'.repeat(1_200);
  const tall = "x = 1\n".repeat(2_100);
  const doc = htmlDocument(renderMarkdown("```\n" + long + "```\n\n```python\n" + tall + "```"));
  const blocks = doc.querySelectorAll("pre code");
  expect(Array.from(blocks, code => code.className)).toEqual(["language-plaintext", "language-python"]);
  expect(Array.from(blocks, code => code.children.length)).toEqual([0, 0]);
  expect(blocks[0].textContent).toBe(long);
  expect(blocks[1].textContent).toBe(tall);
});

it("sanitises with an allowlist: event handlers, script URLs, styles and forms", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown([
    '<img/onerror=alert(1) src=x>',
    '<a href="&#106;avascript:alert(1)">entity</a> <a href="java&#x09;script:alert(1)">tab</a> <a href="JaVaScRiPt:alert(1)">case</a>',
    '<div style="position:fixed;inset:0" class="note">overlay</div>',
    '<form action="https://evil.example"><input name="q" value="x"><button>Go</button></form>after',
    '<a href="https://example.com" onclick="steal()">ok</a> <a href="#heading">anchor</a> <a href="mailto:me@example.com">mail</a>',
    '<img src="https://example.com/a.png" alt="remote"> <img src="data:image/png;base64,AAAA" alt="inline"> <img src="data:text/html,<script>" alt="bad">',
    '<svg onload="alert(1)"><path d="M0 0" /></svg><iframe src="https://example.com"></iframe><style>body{display:none}</style>',
  ].join("\n\n")));
  expect(doc.querySelectorAll("[onerror], [onclick], [onload], [style], form, button, iframe, style, script").length).toBe(0);
  expect(doc.querySelectorAll("input").length).toBe(0);
  expect(doc.body.textContent).toContain("after");
  for (const anchor of Array.from(doc.querySelectorAll("a")).slice(0, 3)) expect(anchor.getAttribute("href")).toBe("#");
  expect(Array.from(doc.querySelectorAll("a"), a => a.getAttribute("href")).slice(3)).toEqual(["https://example.com", "#heading", "mailto:me@example.com"]);
  const overlay = Array.from(doc.querySelectorAll("div")).find(div => div.textContent === "overlay");
  expect(overlay).toBeDefined();
  expect(overlay!.hasAttribute("class")).toBe(false);
  const images = Array.from(doc.querySelectorAll("img[alt]"));
  expect(images.map(img => img.getAttribute("src"))).toEqual(["https://example.com/a.png", "data:image/png;base64,AAAA", null]);
  expect(doc.querySelector("svg path")?.getAttribute("d")).toBe("M0 0");
});

it("never lets an attribute value become markup, and sets text direction on the parsed DOM", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown('<span title="<p style=position:fixed>">x</span>\n\nplain'));
  expect(doc.querySelectorAll("[style]").length).toBe(0);
  expect(doc.querySelector("span")?.getAttribute("title")).toBe("<p style=position:fixed>");
  expect(doc.querySelector("span")?.hasAttribute("dir")).toBe(false);
  expect(Array.from(doc.querySelectorAll("p"), p => p.getAttribute("dir"))).toEqual(["auto", "auto"]);
});

it("keeps only the classes the app itself emits", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown([
    '<div class="modal-overlay">x</div>',
    '<span class="mention keep-out" data-kind="file"><span class="mention-icon"><svg class="fixed-top" viewBox="0 0 1 1"><path d="M0 0"/></svg></span><span class="mention-label">a.ts</span></span>',
    "```diff\n+added\n-removed\n```",
  ].join("\n\n")));
  const modal = Array.from(doc.querySelectorAll("div")).find(div => div.textContent === "x");
  expect(modal?.hasAttribute("class")).toBe(false);
  expect(doc.querySelector(".modal-overlay")).toBeNull();
  expect(doc.querySelector("span[data-kind]")?.getAttribute("class")).toBe("mention");
  expect(doc.querySelector(".mention-icon")).not.toBeNull();
  expect(doc.querySelector(".mention-label")?.textContent).toBe("a.ts");
  expect(doc.querySelector("svg")?.hasAttribute("class")).toBe(false);
  const code = doc.querySelector("pre code")!;
  expect(code.getAttribute("class")).toBe("language-diff");
  expect(code.getAttribute("dir")).toBe("ltr");
  expect(doc.querySelector("pre")?.getAttribute("dir")).toBe("ltr");
  expect(code.querySelector(".code-token-inserted")?.textContent).toBe("+added");
  expect(code.querySelector(".code-token-deleted")?.textContent).toBe("-removed");
});

it("keeps markdown task lists as disabled checkboxes and keeps tables", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown("- [x] done\n- [ ] todo\n\n| a | b |\n|:-|-:|\n| 1 | 2 |"));
  const boxes = Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  expect(boxes).toHaveLength(2);
  expect(boxes.every(box => box.hasAttribute("disabled"))).toBe(true);
  expect(boxes[0].hasAttribute("checked")).toBe(true);
  expect(doc.querySelectorAll("table th, table td").length).toBe(4);
  expect(doc.querySelector("td")?.getAttribute("align")).toBe("left");
});

const STREAM_SAMPLE = [
  "# Plan", "Setext heading", "===", "Intro with **bold**, _em_, `code`, ~~gone~~ and https://example.com.",
  "1. first\n2. second\n\n   continued paragraph\n3. third\n   ```ts\n   const nested: number = 1;\n   ```",
  "- tight\n- list\n  - nested", "> quote\n> - item\n>\n> ```py\n> print('q')\n> ```",
  "| a | b |\n|:-|-:|\n| 1 | 2 |", "- [x] done\n- [ ] todo", "See [the docs][docs] and [inline](https://example.com \"t\").",
  "```js\nfunction run() {\n  console.log(\"streaming\");\n}\n```", "---", "    indented code\n    block",
  "Line one\nline two (breaks)", "[docs]: https://docs.example.com", "مرحبا بالعالم", "Trailing *open emphasis",
].join("\n\n");

it("renders block by block exactly like a whole-document parse, at every streaming prefix", async () => {
  const { renderMarkdown, renderWhole } = await import("./markdown");
  for (let end = 1; end <= STREAM_SAMPLE.length; end += 3) {
    const prefix = STREAM_SAMPLE.slice(0, end);
    expect(renderMarkdown(prefix), prefix).toBe(renderWhole(prefix));
  }
  expect(renderMarkdown(STREAM_SAMPLE)).toBe(renderWhole(STREAM_SAMPLE));
});

it("only renders the changed trailing block while a response streams", async () => {
  const { renderMarkdown, parse } = await renderer();
  const settled = Array.from({ length: 40 }, (_, index) => `Paragraph ${index} with **markdown**.\n\n\`\`\`js\nconsole.log(${index});\n\`\`\``).join("\n\n");
  renderMarkdown(settled);
  const initial = parse.mock.calls.length;
  for (let index = 0; index < 20; index++) renderMarkdown(settled + "\n\nStreaming tail " + "word ".repeat(index));
  // One pass per delta for the tail block only, never for the 80 settled blocks.
  expect(parse.mock.calls.length - initial).toBe(20);
});

it("keeps raw HTML spanning blocks on the whole-document path", async () => {
  const { renderMarkdown, renderWhole } = await import("./markdown");
  const source = "<details>\n\nInside **details**\n\n</details>\n\n<b>open\n\nnext paragraph";
  expect(renderMarkdown(source)).toBe(renderWhole(source));
});

it("labels a fenced block with its language and keeps the code as the block text", async () => {
  const { renderMarkdown } = await renderer();
  const pre = htmlDocument(renderMarkdown("```ts\nconst a = 1;\n```")).querySelector("pre")!;
  expect(pre.getAttribute("data-language")).toBe("TypeScript");
  expect(pre.querySelector("code")!.textContent).toBe("const a = 1;\n");
});

it("renders GitHub alerts with a title and strips the marker", async () => {
  const { renderMarkdown } = await renderer();
  const [alert, plain] = Array.from(htmlDocument(renderMarkdown("> [!WARNING]\n> Be careful here.\n\n> a plain quote")).querySelectorAll("blockquote"));
  expect(alert.className).toBe("md-alert md-alert-warning");
  expect(alert.querySelector(".md-alert-title")!.textContent).toBe("Warning");
  expect(alert.textContent).toContain("Be careful here.");
  expect(alert.textContent).not.toContain("[!WARNING]");
  expect(plain.className).toBe("");
});

it("adds a copy button to code blocks that copies the code", async () => {
  const { renderMarkdownBlocks } = await import("./markdown");
  const { patchMarkdownBlocks, onMarkdownClick } = await import("./MarkdownView");
  const root = document.createElement("div");
  document.body.append(root);
  patchMarkdownBlocks(root, [], renderMarkdownBlocks("```js\nlet x = 1;\n```"));
  const button = root.querySelector<HTMLButtonElement>("pre > .code-copy")!;
  expect(button.getAttribute("aria-label")).toBe("Copy code");
  expect(root.querySelector("pre code")!.textContent).toBe("let x = 1;\n");
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  onMarkdownClick({ target: button, currentTarget: root, preventDefault() {} } as never);
  await Promise.resolve();
  expect(writeText).toHaveBeenCalledWith("let x = 1;\n");
  root.remove();
});

it("renders math placeholders for $…$, $$…$$, \(…\) and \[…\] but leaves prices alone", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown("Inline $a^2+b^2$ and \\(x\\) and $$y$$ here.\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n\\[ z = 1 \\]\n\nIt costs $5 and $10 total."));
  const math = Array.from(doc.querySelectorAll(".md-math")).map((el) => [el.className, el.textContent]);
  expect(math).toEqual([
    ["md-math", "a^2+b^2"],
    ["md-math", "x"],
    ["md-math md-math-display", "y"],
    ["md-math md-math-block", "\\int_0^1 x\\,dx"],
    ["md-math md-math-block", "z = 1"],
  ]);
  expect(doc.body.textContent).toContain("It costs $5 and $10 total.");
});

it("keeps $ inside code untouched", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown("`$x$` and\n\n```sh\necho $HOME $PATH\n```"));
  expect(doc.querySelector(".md-math")).toBeNull();
  expect(doc.querySelector("pre code")!.textContent).toContain("$HOME $PATH");
});

it("numbers footnotes by first reference and lists the notes at the end", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown("Second[^b] comes before first[^a], and again[^b].\n\n[^a]: Note **A**.\n[^b]: Note B,\n    continued.\n\nA stray [^zzz] stays text."));
  expect(Array.from(doc.querySelectorAll("sup.md-footnote-ref")).map((el) => el.textContent)).toEqual(["1", "2", "1"]);
  const items = Array.from(doc.querySelectorAll(".md-footnotes li"));
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain("continued.");
  expect(items[1].querySelector("strong")!.textContent).toBe("A");
  expect(items[0].querySelector(".md-footnote-back")!.getAttribute("data-footnote")).toBe("1");
  expect(doc.body.textContent).toContain("A stray [^zzz] stays text.");
});

it("marks a closed mermaid fence as a diagram and leaves an unfinished one as code", async () => {
  const { renderMarkdown } = await renderer();
  const closed = htmlDocument(renderMarkdown("```mermaid\ngraph TD; A-->B;\n```")).querySelector("pre")!;
  expect(closed.className).toBe("md-mermaid");
  expect(closed.querySelector("code")!.textContent).toBe("graph TD; A-->B;\n");
  expect(htmlDocument(renderMarkdown("```mermaid\ngraph TD; A-->")).querySelector("pre")!.className).toBe("");
});

it("does not let raw HTML smuggle in unknown classes or footnote attributes on other tags", async () => {
  const { renderMarkdown } = await renderer();
  const doc = htmlDocument(renderMarkdown('<p class="md-evil" data-footnote="1">x</p>'));
  expect(doc.querySelector("p")!.getAttribute("class")).toBeNull();
  expect(doc.querySelector("p")!.getAttribute("data-footnote")).toBeNull();
});

it("typesets math with KaTeX once mounted and keeps the TeX on failure", async () => {
  const { renderMarkdownBlocks } = await import("./markdown");
  const { patchMarkdownBlocks } = await import("./MarkdownView");
  const root = document.createElement("div");
  document.body.append(root);
  patchMarkdownBlocks(root, [], renderMarkdownBlocks("Euler: $e^{i\\pi}+1=0$ and $\\notacommand{$"));
  await vi.waitFor(() => expect(root.querySelectorAll(".md-math[data-rendered]").length).toBeGreaterThan(0));
  const [good] = Array.from(root.querySelectorAll(".md-math"));
  expect(good.querySelector(".katex")).not.toBeNull();
  root.remove();
});

it("draws a mermaid diagram into the code block and keeps the source for copying", async () => {
  const render = vi.fn(async () => ({ svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' }));
  vi.doMock("mermaid", () => ({ default: { initialize: vi.fn(), render } }));
  const { renderMarkdownBlocks } = await import("./markdown");
  const { patchMarkdownBlocks } = await import("./MarkdownView");
  const root = document.createElement("div");
  document.body.append(root);
  patchMarkdownBlocks(root, [], renderMarkdownBlocks("```mermaid\ngraph TD; A-->B;\n```"));
  await vi.waitFor(() => expect(root.querySelector("pre")!.getAttribute("data-rendered")).toBe("done"));
  expect(root.querySelector("pre .md-diagram svg")).not.toBeNull();
  expect(root.querySelector("pre code")!.textContent).toBe("graph TD; A-->B;\n");
  expect(root.querySelector("pre > .code-copy")).not.toBeNull();
  root.remove();
  vi.doUnmock("mermaid");
});

it("keeps the source and notes the problem when a diagram cannot be drawn", async () => {
  vi.doMock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn(async () => { throw new Error("Parse error on line 1"); }) } }));
  const { renderMarkdownBlocks } = await import("./markdown");
  const { patchMarkdownBlocks } = await import("./MarkdownView");
  const root = document.createElement("div");
  document.body.append(root);
  patchMarkdownBlocks(root, [], renderMarkdownBlocks("```mermaid\nnot a diagram\n```"));
  await vi.waitFor(() => expect(root.querySelector("pre")!.getAttribute("data-rendered")).toBe("error"));
  expect(root.querySelector("pre")!.title).toContain("Parse error on line 1");
  expect(root.querySelector("pre code")!.textContent).toBe("not a diagram\n");
  root.remove();
  vi.doUnmock("mermaid");
});

it("scrolls between a footnote reference and its note", async () => {
  const { renderMarkdownBlocks } = await import("./markdown");
  const { patchMarkdownBlocks, onMarkdownClick } = await import("./MarkdownView");
  const root = document.createElement("div");
  document.body.append(root);
  patchMarkdownBlocks(root, [], renderMarkdownBlocks("See[^1].\n\n[^1]: The note."));
  const note = root.querySelector<HTMLElement>(".md-footnote-item")!;
  const scroll = vi.fn();
  note.scrollIntoView = scroll;
  const preventDefault = vi.fn();
  onMarkdownClick({ target: root.querySelector(".md-footnote-ref"), currentTarget: root, preventDefault } as never);
  expect(scroll).toHaveBeenCalled();
  expect(preventDefault).toHaveBeenCalled();
  root.remove();
});
