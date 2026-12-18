/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Regression tests for the findings of the 2026-12-16 audit that were fixed.
import { describe, expect, it, vi } from "vitest";
import { assertSafeSchema, parseWorkflowScript, runWorkflowScript } from "./ultracode/runtime";
import { safeUserRegex } from "./tools/shared";
import { decodeEntities, htmlToMarkdown } from "./tools/htmlText";
import { IsolatedCopies, turnCopies } from "../stores/isolate";
import { BodyJson, turnJson, turnJsonStats } from "../stores/bodyJson";
import type { Turn } from "../shared/turns";

vi.mock("vscode", () => ({}));

const META = "export const meta = { name: 'probe', description: 'realm probe' };\n";

describe("workflow sandbox: host-realm errors never reach the script", () => {
  // Exhaust the stack, then call a host function from the catch: the overflow is raised inside the host function, so
  // without the guard the script receives a host-realm RangeError whose constructor chain reaches the host Function.
  const probe = (call: string) => META + [
    "let caught = [];",
    "function touch() { try { " + call + "; } catch (e) { caught.push(e); } }",
    "function deep(a, b, c) { try { deep(a, b, c); } catch (e) { if (caught.length < 50) touch(); throw e; } }",
    "function deep2() { try { deep2(); } catch (e) { if (caught.length < 50) touch(); throw e; } }",
    "function deep3(a) { var x = a + 1, y = x + 1, z = y + 1; try { deep3(z); } catch (e) { if (caught.length < 50) touch(); throw e; } return x + y + z; }",
    "for (let i = 0; i < 20; i++) for (const f of [deep, deep2, deep3]) { try { f(1, 2, 3); } catch (e) {} }",
    "const foreign = caught.filter((e) => !(e instanceof Error));",
    "let reached = 'no';",
    "for (const e of caught) { try { reached = e.constructor.constructor('return typeof process')(); break; } catch (x) {} }",
    "return { caught: caught.length, foreign: foreign.length, reached };",
  ].join("\n");

  for (const call of ["phase('x')", "log('x')"]) {
    it("through " + call, async () => {
      const result = await runWorkflowScript({ script: probe(call), host: { runAgent: async () => ({ ok: true, text: "" }) } });
      if (!result.ok) throw new Error(result.error);
      const value = JSON.parse(result.resultJson) as { caught: number; foreign: number; reached: string };
      expect(value.foreign).toBe(0);
      expect(value.reached).toBe("no");
    });
  }
});

describe("workflow meta check", () => {
  it("runs a toJSON hook under the timeout and without code generation", () => {
    const started = Date.now();
    expect(() => parseWorkflowScript("export const meta = { name: 'a', description: 'b', x: { \"var t=Date.now();while(Date.now()-t<3000){}\": { toJSON: eval } } };")).toThrow(/pure literal/);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("still accepts a plain literal with phases", () => {
    expect(parseWorkflowScript("export const meta = { name: 'a', description: 'b', phases: [{ title: 'Build' }] };\nreturn 1;").meta).toMatchObject({ name: "a", phases: [{ title: "Build" }] });
  });
});

describe("assertSafeSchema", () => {
  it("finds a regex keyword under keywords it does not list", () => {
    expect(() => assertSafeSchema({ type: "object", dependencies: { a: { properties: { a: { pattern: "^(a|a)+$" } } } } })).toThrow(/pattern/);
    expect(() => assertSafeSchema({ type: "object", someFutureKeyword: { format: "email" } })).toThrow(/format/);
    expect(() => assertSafeSchema({ type: "array", items: [{ patternProperties: {} }] })).toThrow(/patternProperties/);
  });

  it("allows properties and data that are merely named like the keywords", () => {
    expect(() => assertSafeSchema({ type: "object", properties: { pattern: { type: "string" }, format: { type: "string", enum: ["a"] } }, required: ["pattern"], default: { pattern: "x" } })).not.toThrow();
  });
});

describe("safeUserRegex", () => {
  it("refuses repeated groups that can backtrack exponentially", () => {
    for (const source of ["(a+)+$", "(a|a)+$", "(a|aa)+$", "(a?b?)*c", "((ab)c)+", "(?:a|a)+$"]) expect(() => safeUserRegex(source), source).toThrow("pattern too complex");
  });

  it("accepts ordinary patterns", () => {
    for (const source of ["error|warning", "foo.*bar", "(?:ab)+c", "^\\s*export (default )?function", "listening on port \\d+", "(?<name>ab)c"]) expect(() => safeUserRegex(source), source).not.toThrow();
  });
});

describe("htmlToMarkdown", () => {
  it("keeps the conversion it had", () => {
    const html = "<html><head><title>t</title><style>p{}</style></head><body class=x><h1>Title</h1><p>Hello <b>bold</b> and <em>em</em> &amp; <a href=\"https://example.com/a\">a <i>link</i></a>.</p><ul><li>one</li><li>two</li></ul><script>alert(1)</script><!-- gone --><code>a &amp; b</code><br>tail</body></html>";
    const text = htmlToMarkdown(html);
    expect(text).toContain("# Title");
    expect(text).toContain("Hello **bold** and *em* & [a link](https://example.com/a)");
    expect(text).toContain("- one\n- two");
    expect(text).toContain("`a & b`");
    expect(text).not.toMatch(/alert|gone|p\{\}/);
    expect(text.endsWith("tail")).toBe(true);
    // A tag whose name only starts like another is not mistaken for it.
    expect(htmlToMarkdown("<body><blockquote>quoted</blockquote><b>x</b></body>")).toBe("quoted **x**");
    expect(decodeEntities("<b>bold</b> &amp;  more")).toBe("bold & more");
  });

  it("stays fast on pages built to make lazy regexes rescan the document", () => {
    const size = 700_000;
    const hostile = [
      "<script ".repeat(size / 8),
      "<h1>".repeat(size / 4),
      "<p ".repeat(size / 3),
      "<".repeat(size),
      "<a href=\"x\">".repeat(size / 12),
      "<!--".repeat(size / 4),
      "</h1>" + "<h1 ".repeat(size / 4),
      "<li>x".repeat(size / 5) + "</li>",
    ];
    for (const page of hostile) {
      const started = Date.now();
      htmlToMarkdown(page);
      expect(Date.now() - started, page.slice(0, 12)).toBeLessThan(2000);
    }
  });
});

describe("IsolatedCopies", () => {
  it("does not clone again when it is handed its own copies (the next run starts from the stored transcript)", () => {
    const clone = vi.fn((item: { n: number }) => ({ ...item }));
    const copies = new IsolatedCopies<{ n: number }>(clone);
    const first = copies.copyOf([{ n: 1 }, { n: 2 }]);
    expect(clone).toHaveBeenCalledTimes(2);
    const next = [...first, { n: 3 }];
    const second = copies.copyOf(next);
    expect(clone).toHaveBeenCalledTimes(3);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(copies.matches(first, first)).toBe(true);
    expect(copies.matches(next, second)).toBe(true);
  });

  it("keeps the blocks of a stored turn when the live turn is rebuilt around them", () => {
    const turns = turnCopies();
    const blocks = Array.from({ length: 10 }, (_, i) => ({ kind: "text" as const, text: "block " + i }));
    const [stored] = turns.copyOf([{ role: "assistant", blocks } as unknown as Turn]) as Array<{ blocks: object[] }>;
    // The next run holds the stored turn; the reducer makes a new turn object around the same blocks plus one.
    const [again] = turns.copyOf([{ role: "assistant", blocks: [...stored.blocks, { kind: "text", text: "new" }] } as unknown as Turn]) as Array<{ blocks: object[] }>;
    for (let i = 0; i < 10; i++) expect(again.blocks[i]).toBe(stored.blocks[i]);
    expect(again.blocks).toHaveLength(11);
  });
});

describe("turnJson", () => {
  it("serialises only the blocks that changed and yields the same value as JSON.stringify", () => {
    const blocks = Array.from({ length: 40 }, (_, i) => ({ kind: "tool" as const, id: "t" + i, name: "Shell", status: "done", result: "out ".repeat(50) + i, subBlocks: [{ kind: "text", text: "nested " + i }] }));
    const turn = { role: "assistant", model: "m", blocks } as unknown as Turn;
    turnJsonStats.blocks = 0;
    const first = turnJson(turn)!;
    expect(turnJsonStats.blocks).toBe(40);
    expect(JSON.parse(first)).toEqual(JSON.parse(JSON.stringify(turn)));
    // One streamed event replaces one block and the turn around it.
    const next = { ...(turn as object), blocks: blocks.map((block, i) => i === 17 ? { ...block, result: "changed" } : block) } as unknown as Turn;
    turnJsonStats.blocks = 0;
    const second = turnJson(next)!;
    expect(turnJsonStats.blocks).toBe(1);
    expect(JSON.parse(second)).toEqual(JSON.parse(JSON.stringify(next)));
    // Short turns and user turns take the plain path.
    expect(turnJson({ role: "user", text: "hi" } as unknown as Turn)).toBe('{"role":"user","text":"hi"}');
  });

  it("is what the transcript file writer uses", () => {
    const blocks = Array.from({ length: 12 }, (_, i) => ({ kind: "text" as const, text: "block " + i }));
    const body = new BodyJson();
    const parts = { turns: [{ role: "user", text: "go" }, { role: "assistant", blocks }] as unknown as Turn[], steps: [] };
    expect(JSON.parse(body.render(1, "c1", parts))).toEqual({ version: 1, id: "c1", turns: JSON.parse(JSON.stringify(parts.turns)), steps: [] });
    turnJsonStats.blocks = 0;
    const grown = { ...parts, turns: [parts.turns[0], { role: "assistant", blocks: [...blocks, { kind: "text", text: "new" }] }] as unknown as Turn[] };
    expect(JSON.parse(body.render(1, "c1", grown)).turns[1].blocks).toHaveLength(13);
    expect(turnJsonStats.blocks).toBe(1);
  });
});
