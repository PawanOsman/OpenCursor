/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import {
  parseWorkflowScript,
  runWorkflowScript,
  extractJson,
  WORKFLOW_AGENT_FRAME,
  type WorkflowAgentOutcome,
  type WorkflowAgentRequest,
  type WorkflowEvent,
  type WorkflowRunOptions,
} from "./runtime";

const META = "export const meta = { name: 'test', description: 'a test workflow' };\n";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Answer = string | WorkflowAgentOutcome | ((request: WorkflowAgentRequest, signal: AbortSignal) => string | WorkflowAgentOutcome | Promise<string | WorkflowAgentOutcome>);

function fakeHost(answer: Answer = (request) => `done: ${request.label}`) {
  const requests: WorkflowAgentRequest[] = [];
  const events: WorkflowEvent[] = [];
  let active = 0;
  let peak = 0;
  const host: WorkflowRunOptions["host"] = {
    runAgent: async (request, signal) => {
      requests.push(request);
      active++;
      peak = Math.max(peak, active);
      try {
        const value = typeof answer === "function" ? await answer(request, signal) : answer;
        return typeof value === "string" ? { ok: true, text: value } : value;
      } finally {
        active--;
      }
    },
    emit: (event) => events.push(event),
  };
  return { host, requests, events, peak: () => peak };
}

async function run(body: string, options: Partial<WorkflowRunOptions> & { answer?: Answer } = {}) {
  const fake = fakeHost(options.answer);
  const result = await runWorkflowScript({ script: META + body, host: fake.host, ...options });
  return { result, ...fake };
}

function valueOf(result: Awaited<ReturnType<typeof runWorkflowScript>>): unknown {
  if (!result.ok) throw new Error("workflow failed: " + result.error);
  return JSON.parse(result.resultJson);
}

describe("meta validation", () => {
  it("accepts a pure literal, with comments, nesting and a trailing semicolon", () => {
    const parsed = parseWorkflowScript("// header\n/* block */\nexport const meta = {\n  name: 'x', // trailing\n  description: \"d (with parens) and ${not interpolation}\",\n  phases: [{ title: 'A' }, { title: 'B', detail: 'x' }],\n};\nreturn 1;");
    expect(parsed.meta.name).toBe("x");
    expect(parsed.meta.description).toContain("parens");
    expect(parsed.meta.phases).toHaveLength(2);
    expect(parsed.body).toContain("const meta =");
    expect(parsed.body).not.toContain("export");
    expect(parsed.body.split("\n").length).toBe(("// header\n/* block */\nexport const meta = {\n  name: 'x', // trailing\n  description: \"d (with parens) and ${not interpolation}\",\n  phases: [{ title: 'A' }, { title: 'B', detail: 'x' }],\n};\nreturn 1;").split("\n").length);
  });

  it.each([
    ["an identifier reference", "export const meta = { name: someVar, description: 'd' };"],
    ["a call", "export const meta = { name: String('x'), description: 'd' };"],
    ["a method call on a literal", "export const meta = { name: 'x'.toUpperCase(), description: 'd' };"],
    ["a spread", "const base = {}; export const meta = { ...base, name: 'x', description: 'd' };"],
    ["template interpolation", "export const meta = { name: `a${1}`, description: 'd' };"],
    ["an arrow function", "export const meta = { name: 'x', description: 'd', f: () => 1 };"],
    ["a computed key", "export const meta = { [k]: 1, name: 'x', description: 'd' };"],
    ["a missing name", "export const meta = { description: 'd' };"],
    ["a missing description", "export const meta = { name: 'x' };"],
    ["an empty name", "export const meta = { name: '  ', description: 'd' };"],
    ["code before the header", "const a = 1; export const meta = { name: 'x', description: 'd' };"],
    ["no header", "return 1;"],
    ["a non-object", "export const meta = 'x';"],
    ["an unclosed literal", "export const meta = { name: 'x', description: 'd'"],
  ])("rejects %s", (_label, script) => {
    expect(() => parseWorkflowScript(script)).toThrow();
  });

  it("reports a header failure from the runner without running anything", async () => {
    const { result, requests } = await run("", { answer: "x" });
    expect(result.ok).toBe(true);
    const bad = await runWorkflowScript({ script: "agent('x'); return 1;", host: fakeHost().host });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/export const meta/);
    expect(requests).toHaveLength(0);
  });
});

describe("sandbox", () => {
  it("exposes only the workflow globals and the standard built-ins", async () => {
    const { result } = await run(`
      return {
        types: [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof setInterval, typeof Buffer, typeof module, typeof __dirname, typeof global, typeof WebAssembly === 'undefined' ? 'undefined' : 'wasm'],
        own: [typeof agent, typeof parallel, typeof pipeline, typeof phase, typeof log, typeof args],
        builtins: [typeof JSON, typeof Math, typeof Promise, typeof Map, typeof Set, typeof Array, typeof RegExp],
      };`, { args: { a: 1 } });
    const value = valueOf(result) as { types: string[]; own: string[]; builtins: string[] };
    expect(value.types.slice(0, 9)).toEqual(Array(9).fill("undefined"));
    expect(value.own).toEqual(["function", "function", "function", "function", "function", "object"]);
    expect(value.builtins).toEqual(["object", "object", "function", "function", "function", "function", "function"]);
  });

  it("cannot reach the host through function constructors or eval", async () => {
    const { result } = await run(`
      const attempts = [
        () => agent.constructor('return process')(),
        () => agent.constructor.constructor('return process')(),
        () => parallel.constructor('return process')(),
        () => (async () => {}).constructor('return process')(),
        () => (0, eval)('process'),
        () => new Function('return process')(),
        () => Object.getPrototypeOf(args || {}).constructor.constructor('return process')(),
        () => [].constructor.constructor('return process')(),
      ];
      const out = [];
      for (const attempt of attempts) {
        try { out.push(String(typeof attempt())); } catch (e) { out.push('blocked'); }
      }
      const fromAgent = await agent('x');
      try { out.push(typeof fromAgent.constructor.constructor('return process')()); } catch (e) { out.push('blocked'); }
      const fromParallel = await parallel([() => agent('y')]);
      try { out.push(typeof fromParallel.constructor.constructor('return process')()); } catch (e) { out.push('blocked'); }
      return out;`, { args: { k: 1 } });
    const value = valueOf(result) as string[];
    expect(value.every((entry) => entry === "blocked")).toBe(true);
  });

  it("passes args verbatim and returns undefined as null", async () => {
    const { result } = await run("return args.items.map((n) => n * 2);", { args: { items: [1, 2, 3] } });
    expect(valueOf(result)).toEqual([2, 4, 6]);
    const none = await run("log('no return');");
    expect(valueOf(none.result)).toBeNull();
  });

  it("fails clearly on a thrown error, a syntax error, and a non-serialisable return", async () => {
    const thrown = await run("throw new Error('boom');");
    expect(!thrown.result.ok && thrown.result.error).toContain("boom");
    const syntax = await run("const = ;");
    expect(syntax.result.ok).toBe(false);
    const circular = await run("const a = {}; a.a = a; return a;");
    expect(!circular.result.ok && circular.result.error).toMatch(/JSON/);
  });

  it("stops a script that spins synchronously, at the start and after an await", async () => {
    const start = await run("while (true) {}", { limits: { syncTimeoutMs: 200 } });
    expect(!start.result.ok && start.result.error).toMatch(/synchronously/);
    const later = await run("await agent('x'); while (true) {}", { limits: { syncTimeoutMs: 200 } });
    expect(!later.result.ok && later.result.error).toMatch(/synchronously/);
  });
});

describe("agent()", () => {
  it("returns the agent text, frames the prompt, and counts usage", async () => {
    const { result, requests, events } = await run("phase('Build'); const a = await agent('write the thing', { label: 'writer', readonly: true, model: 'm1' }); return a;");
    expect(valueOf(result)).toBe("done: writer");
    expect(requests).toHaveLength(1);
    expect(requests[0].prompt.startsWith(WORKFLOW_AGENT_FRAME)).toBe(true);
    expect(requests[0].prompt).toContain("write the thing");
    expect(requests[0]).toMatchObject({ label: "writer", readonly: true, model: "m1", phase: "Build" });
    expect(result.usage).toEqual({ started: 1, ok: 1, failed: 0, runs: 1 });
    expect(events.map((event) => event.type)).toEqual(["start", "phase", "agent-start", "agent-end"]);
  });

  it("gives null for a failed agent and counts it as failed", async () => {
    const { result } = await run("return [await agent('a', { label: 'bad' }), await agent('b', { label: 'good' })];", {
      answer: (request) => request.label === "bad" ? { ok: false, text: "(subagent failed)" } : "fine",
    });
    expect(valueOf(result)).toEqual([null, "fine"]);
    // The failed agent was healed once (one retry) before it counted as failed.
    expect(result.usage).toEqual({ started: 2, ok: 1, failed: 1, runs: 3 });
  });

  it("heals a failed agent by retrying it with the failure in its prompt", async () => {
    const seen: string[] = [];
    const { result } = await run("return await agent('task', { label: 'flaky' });", {
      answer: (request) => { seen.push(request.prompt); return seen.length === 1 ? { ok: false, text: "(subagent failed: boom)" } : "recovered"; },
    });
    expect(valueOf(result)).toBe("recovered");
    expect(seen[1]).toContain("previous attempt at this task FAILED");
    expect(seen[1]).toContain("boom");
    expect(result.usage).toMatchObject({ started: 1, ok: 1, failed: 0, runs: 2 });
  });

  it("does not retry when retries is 0", async () => {
    const { result } = await run("return await agent('task', { label: 'once', retries: 0 });", { answer: () => ({ ok: false, text: "(subagent failed)" }) });
    expect(valueOf(result)).toBeNull();
    expect(result.usage.runs).toBe(1);
  });

  it("rejects an empty prompt inside the script", async () => {
    const { result } = await run("try { await agent('  '); return 'no'; } catch (e) { return e.message; }");
    expect(String(valueOf(result))).toMatch(/non-empty string/);
  });

  it("queues past the concurrency cap and never exceeds it", async () => {
    const { result, peak, requests } = await run("const r = await parallel(Array.from({ length: 14 }, (_, i) => () => agent('p' + i))); return r.length;", {
      answer: async () => { await sleep(15); return "ok"; },
    });
    expect(valueOf(result)).toBe(14);
    expect(requests).toHaveLength(14);
    expect(peak()).toBe(6);
  });

  it("honours a custom concurrency limit", async () => {
    const { result, peak } = await run("await parallel(Array.from({ length: 6 }, (_, i) => () => agent('p' + i))); return 1;", {
      limits: { maxConcurrent: 2 },
      answer: async () => { await sleep(10); return "ok"; },
    });
    expect(result.ok).toBe(true);
    expect(peak()).toBe(2);
  });

  it("throws after the agent cap, with a clear error", async () => {
    const { result, requests } = await run("const out = []; for (let i = 0; i < 5; i++) { try { out.push(await agent('a' + i)); } catch (e) { out.push(e.message); } } return out;", { limits: { maxAgents: 3 } });
    const value = valueOf(result) as string[];
    expect(requests).toHaveLength(3);
    expect(value.slice(0, 3)).toEqual(["done: Task #1", "done: Task #2", "done: Task #3"]);
    expect(value[3]).toMatch(/agent limit reached: at most 3 agents/);
  });

  it("uses the default cap of 60 agents per workflow", async () => {
    const { result, requests } = await run("const r = await parallel(Array.from({ length: 70 }, (_, i) => () => agent('a' + i))); return r.filter(Boolean).length;");
    expect(valueOf(result)).toBe(60);
    expect(requests).toHaveLength(60);
  });
});

describe("parallel() and pipeline()", () => {
  it("makes a throwing thunk null without rejecting the call", async () => {
    const { result } = await run("return await parallel([() => agent('a'), () => { throw new Error('x'); }, async () => { throw new Error('y'); }, () => 7, 'not a function']);");
    expect(valueOf(result)).toEqual(["done: Task #1", null, null, 7, null]);
  });

  it("rejects non-arrays and oversized batches", async () => {
    const notArray = await run("try { await parallel(5); return 'no'; } catch (e) { return e.message; }");
    expect(String(valueOf(notArray.result))).toMatch(/expected an array/);
    const big = await run("try { await pipeline(Array.from({ length: 201 }, (_, i) => i), (x) => x); return 'no'; } catch (e) { return e.message; }");
    expect(String(valueOf(big.result))).toMatch(/at most 200 items/);
    const okSize = await run("return (await parallel(Array.from({ length: 200 }, () => () => 1))).length;");
    expect(valueOf(okSize.result)).toBe(200);
  });

  it("flows each item through all stages with (prev, item, index) and no barrier", async () => {
    const order: string[] = [];
    const { result } = await run(`
      const seen = [];
      const out = await pipeline(['slow', 'fast'],
        async (item, original, index) => { seen.push(['s1', item, original, index]); await agent('s1 ' + item, { label: 's1-' + item }); return item + '!'; },
        async (prev, original, index) => { seen.push(['s2', prev, original, index]); await agent('s2 ' + original, { label: 's2-' + original }); return prev + '?'; });
      return { out, seen };`, {
      answer: async (request) => { if (request.label === "s1-slow") await sleep(80); order.push(request.label); return "x"; },
    });
    const value = valueOf(result) as { out: string[]; seen: unknown[][] };
    expect(value.out).toEqual(["slow!?", "fast!?"]);
    expect(value.seen).toContainEqual(["s1", "slow", "slow", 0]);
    expect(value.seen).toContainEqual(["s2", "fast!", "fast", 1]);
    // fast reached stage 2 while slow was still in stage 1: no barrier.
    expect(order.indexOf("s2-fast")).toBeLessThan(order.indexOf("s1-slow"));
  });

  it("drops an item to null when one of its stages throws and skips its later stages", async () => {
    const { result } = await run(`
      const ran = [];
      const out = await pipeline([1, 2, 3], (n) => { if (n === 2) throw new Error('bad'); return n; }, (n) => { ran.push(n); return n * 10; });
      return { out, ran };`);
    expect(valueOf(result)).toEqual({ out: [10, null, 30], ran: [1, 3] });
  });
});

describe("structured output", () => {
  const schema = "{ type: 'object', properties: { n: { type: 'number' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['n'] }";

  it("parses a fenced or bare JSON answer and returns the validated object", async () => {
    const fenced = await run(`return await agent('go', { schema: ${schema} });`, { answer: "Here you go:\n```json\n{\"n\": 3, \"tags\": [\"a\"]}\n```\nbye" });
    expect(valueOf(fenced.result)).toEqual({ n: 3, tags: ["a"] });
    const bare = await run(`return await agent('go', { schema: ${schema} });`, { answer: "{\"n\": 5}" });
    expect(valueOf(bare.result)).toEqual({ n: 5 });
    expect(fenced.requests[0].prompt).toContain("JSON Schema");
  });

  it("retries with a corrective message that names the validation errors", async () => {
    let calls = 0;
    const { result, requests } = await run(`return await agent('go', { schema: ${schema}, label: 'judge' });`, {
      answer: () => (++calls === 1 ? "{\"n\": \"three\"}" : calls === 2 ? "no json at all" : "{\"n\": 3}"),
    });
    expect(valueOf(result)).toEqual({ n: 3 });
    expect(requests).toHaveLength(3);
    expect(requests[1].prompt).toContain("previous answer was rejected");
    expect(requests[1].prompt).toMatch(/answer\/n must be number/);
    expect(requests[2].prompt).toContain("no JSON object could be parsed");
    expect(result.usage).toEqual({ started: 1, ok: 1, failed: 0, runs: 3 });
  });

  it("returns null after the retries are used up", async () => {
    const { result, requests, events } = await run(`return await agent('go', { schema: ${schema} });`, { answer: "{\"wrong\": true}" });
    expect(valueOf(result)).toBeNull();
    expect(requests).toHaveLength(3);
    expect(result.usage).toEqual({ started: 1, ok: 0, failed: 1, runs: 3 });
    expect(events.at(-1)).toMatchObject({ type: "agent-end", ok: false });
  });

  it("rejects regex keywords in a schema before any agent runs, so a catastrophic pattern cannot hang the host", async () => {
    const hostile = "{ type: 'string', pattern: '^(a+)+$' }";
    const { result, requests } = await run(`try { await agent('go', { schema: ${hostile} }); return 'no'; } catch (e) { return e.message; }`, { answer: '"' + "a".repeat(40) + '!"' });
    expect(String(valueOf(result))).toMatch(/invalid schema: "pattern" is not allowed/);
    expect(requests).toHaveLength(0);
    for (const nested of ["{ type: 'object', patternProperties: { '^(a+)+$': {} } }", "{ type: 'object', properties: { x: { type: 'array', items: { format: 'regex' } } } }", "{ anyOf: [{ type: 'string', pattern: 'x' }] }"]) {
      const out = await run(`try { await agent('go', { schema: ${nested} }); return 'no'; } catch (e) { return e.message; }`);
      expect(String(valueOf(out.result))).toMatch(/is not allowed/);
      expect(out.requests).toHaveLength(0);
    }
  });

  it("still allows a property that is merely named pattern or format", async () => {
    const { result } = await run("return await agent('go', { schema: { type: 'object', properties: { pattern: { type: 'string' }, format: { type: 'string' } }, required: ['pattern'] } });", { answer: '{"pattern":"x","format":"y"}' });
    expect(valueOf(result)).toEqual({ pattern: "x", format: "y" });
  });

  it("counts schema retries against the run budget", async () => {
    const script = `return await parallel([1, 2, 3].map(() => () => agent('go', { schema: { type: 'object', required: ['a'] } })));`;
    const { result, requests } = await run(script, { answer: "nope", limits: { maxRuns: 4 } });
    expect(requests).toHaveLength(4);
    expect(result.usage.runs).toBe(4);
    expect(result.usage.started).toBe(3);
    expect(valueOf(result)).toEqual([null, null, null]);
  });

  it("throws on an unsatisfiable schema and does not spawn an agent", async () => {
    const { result, requests } = await run("try { await agent('go', { schema: { type: 'nonsense' } }); return 'no'; } catch (e) { return e.message; }");
    expect(String(valueOf(result))).toMatch(/invalid schema/);
    expect(requests).toHaveLength(0);
  });

  it("extractJson prefers the last fenced block and falls back to the outer braces", () => {
    expect(extractJson("```json\n{\"a\":1}\n```\ntext\n```json\n{\"a\":2}\n```")).toEqual({ a: 2 });
    expect(extractJson("answer: {\"a\": {\"b\": 1}} thanks")).toEqual({ a: { b: 1 } });
    expect(extractJson("nothing here")).toBeUndefined();
  });
});

describe("abort", () => {
  it("settles at once and aborts every running agent", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const fake = fakeHost((_request, signal) => new Promise((resolve) => {
      seen = signal;
      signal.addEventListener("abort", () => resolve({ ok: false, text: "(subagent cancelled)" }), { once: true });
    }));
    const promise = runWorkflowScript({ script: META + "return await parallel([() => agent('a'), () => agent('b')]);", host: fake.host, signal: controller.signal });
    await sleep(30);
    expect(fake.requests).toHaveLength(2);
    controller.abort();
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(!result.ok && result.aborted).toBe(true);
    expect(seen?.aborted).toBe(true);
  });

  it("does not start anything when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = fakeHost();
    const result = await runWorkflowScript({ script: META + "return await agent('a');", host: fake.host, signal: controller.signal });
    expect(!result.ok && result.aborted).toBe(true);
    expect(fake.requests).toHaveLength(0);
  });

  it("aborts agents the script left running when it returns", async () => {
    let seen: AbortSignal | undefined;
    const fake = fakeHost((_request, signal) => new Promise(() => { seen = signal; }));
    const result = await runWorkflowScript({ script: META + "agent('fire and forget'); await Promise.resolve(); return 'early';", host: fake.host });
    expect(valueOf(result)).toBe("early");
    await sleep(10);
    expect(seen?.aborted).toBe(true);
  });
});

describe("progress", () => {
  it("reports phases, logs and agent lifecycle, and survives a throwing observer", async () => {
    const fake = fakeHost();
    const emitted: WorkflowEvent[] = [];
    fake.host.emit = (event) => { emitted.push(event); throw new Error("observer bug"); };
    const result = await runWorkflowScript({ script: META + "phase('One'); log('hello'); log({ a: 1 }); await agent('x', { label: 'L' }); return 1;", host: fake.host });
    expect(result.ok).toBe(true);
    expect(emitted).toEqual([
      { type: "start", meta: expect.objectContaining({ name: "test" }) },
      { type: "phase", title: "One" },
      { type: "log", message: "hello" },
      { type: "log", message: "{\"a\":1}" },
      { type: "agent-start", id: 1, label: "L", phase: "One" },
      { type: "agent-end", id: 1, label: "L", phase: "One", ok: true, note: undefined },
    ]);
  });
});

describe("agent() healing and Stop", () => {
  it("does not retry an agent that was stopped", async () => {
    const { result } = await run("return await agent('task', { label: 'stopped' });", { answer: () => ({ ok: false, text: "(subagent cancelled)" }) });
    expect(valueOf(result)).toBeNull();
    expect(result.usage.runs).toBe(1);
  });
});

describe("resuming with a cache", () => {
  const SCRIPT = META + "return [await agent('one', { label: 'a' }), await agent('two', { label: 'b' })];";
  it("reports finished agents and does not run them again when given back as the cache", async () => {
    const results: Record<string, string> = {};
    const first = fakeHost();
    first.host.onAgentResult = (key, value) => { results[key] = value; };
    await runWorkflowScript({ script: SCRIPT, host: first.host });
    expect(Object.keys(results)).toHaveLength(2);
    const second = fakeHost();
    const resumed = await runWorkflowScript({ script: SCRIPT, host: second.host, cache: results });
    expect(valueOf(resumed)).toEqual(["done: a", "done: b"]);
    expect(second.requests).toHaveLength(0);
    expect(resumed.usage).toMatchObject({ runs: 0, ok: 2 });
  });
});
