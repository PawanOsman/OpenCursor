/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { parseWorkflowSnapshot } from "../../shared/workflowSnapshot";
import { TOOLS, TOOL_SPECS, toolsForMode, type ToolContext, type WorkflowAgentCall } from "../tools";
import { NO_TOOL_TIMEOUT, toolTimeoutMs } from "../tools/shared";
import { workflowTool, WORKFLOW_RESULT_CAP } from "../tools/ultracode";
import { ULTRACODE_POLICY, ultracodePolicy } from "./policy";
import { parseWorkflowScript, runWorkflowScript } from "./runtime";

// Keep the real tool registry and handlers; only the absent editor runtime is mocked.
vi.mock("vscode", () => ({}));

const META = "export const meta = { name: 'demo', description: 'demo workflow' };\n";

function context(run?: ToolContext["runWorkflow"], accept = true) {
  const progress: Array<[string, string]> = [];
  const launched: Array<{ callId: string; title: string; done: Promise<string>; abort(): void }> = [];
  const ctx: ToolContext = {
    todos: [],
    runWorkflow: run,
    emitToolProgress: (callId, text) => progress.push([callId, text]),
    // Stands in for the loop: starts the work at once and hands back its promise, like the real background launch.
    launchWorkflow: run ? (callId, title, work) => {
      if (!accept) return undefined;
      const controller = new AbortController();
      launched.push({ callId, title, abort: () => controller.abort(), done: work(controller.signal) });
      return callId;
    } : undefined,
  };
  return { ctx, progress, launched };
}

describe("Workflow tool", () => {
  it("rejects a script that does not compile before anything is launched", async () => {
    const { ctx, launched, progress } = context(async () => ({ ok: true, text: "x" }));
    const result = await workflowTool.execute({ script: META + "phase('A');\nconst x = ;\n" }, new AbortController().signal, "wf-bad", ctx);
    expect(result.output).toMatch(/^error: the script does not compile: .*line 3/);
    expect(launched).toHaveLength(0);
    expect(progress).toHaveLength(0);
  });

  it("numbers its snapshots so the first agent is not hidden by the call result", async () => {
    let release!: () => void;
    const { ctx, progress, launched } = context(() => new Promise((resolve) => { release = () => resolve({ ok: true, text: "done" }); }));
    const result = await workflowTool.execute({ script: META + "phase('A');\nreturn await agent('Review the code');\n" }, new AbortController().signal, "wf-rev", ctx);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const returned = parseWorkflowSnapshot(String(result.output))!;
    const latest = parseWorkflowSnapshot(progress[progress.length - 1][1])!;
    expect(latest.agents).toHaveLength(1);
    expect(latest.rev!).toBeGreaterThan(returned.rev!);
    release();
    await launched[0].done;
  });

  it("is registered with a spec, no timeout, and offered in every mode", () => {
    expect(TOOLS.Workflow).toBe(workflowTool);
    expect(TOOL_SPECS.Workflow.parameters).toMatchObject({ required: [] });
    expect(NO_TOOL_TIMEOUT.has("Workflow")).toBe(true);
    expect(toolTimeoutMs("Workflow")).toBe(0);
    const offered = (mode: Parameters<typeof toolsForMode>[0]) => toolsForMode(mode).some((tool) => tool.schema.function.name === "Workflow");
    expect(offered("agent")).toBe(true);
    expect(offered("debug")).toBe(true);
    for (const mode of ["ask", "plan", "multitask", "project"] as const) expect(offered(mode)).toBe(true);
  });

  it("resumes a stopped workflow, running only the agents that had not finished", async () => {
    const prompts: string[] = [];
    let stopSecond = true;
    const first = context(async (prompt, call) => {
      prompts.push(call.label);
      if (call.label === "B" && stopSecond) { await new Promise<void>((resolve) => setTimeout(resolve, 60_000)); }
      return { ok: true, text: "report " + call.label };
    });
    await workflowTool.execute({ description: "demo", script: META + "const a = await agent('one', { label: 'A' }); const b = await agent('two', { label: 'B', retries: 0 }); return { a, b };" }, undefined, "stopped-1", first.ctx);
    await vi.waitFor(() => expect(prompts).toContain("B"));
    first.launched[0].abort();
    const stopped = await first.launched[0].done;
    expect(stopped).toContain('resume="stopped-1"');
    stopSecond = false;
    prompts.length = 0;
    const second = context(first.ctx.runWorkflow);
    await workflowTool.execute({ resume: "stopped-1" }, undefined, "resumed-1", second.ctx);
    const report = await second.launched[0].done;
    expect(prompts).toEqual(["B"]);
    expect(JSON.parse(report.split("Result:\n")[1])).toEqual({ a: "report A", b: "report B" });
    const unknown = await workflowTool.execute({ resume: "stopped-1" }, undefined, "resumed-2", second.ctx);
    expect(unknown.output).toMatch(/^error: workflow stopped-1 cannot be resumed/);
  });

  it("is registered as mutating so the loop serializes it and refreshes the file view", () => {
    expect(TOOLS.Workflow.mutating).toBe(true);
  });

  it("refuses to run without a workflow runner or a script", async () => {
    const none = await workflowTool.execute({ script: META + "return 1;", description: "x" }, undefined, "c1", context().ctx);
    expect(none.output).toMatch(/^error: workflows are not available/);
    const empty = await workflowTool.execute({ script: "  ", description: "x" }, undefined, "c1", context(async () => ({ ok: true, text: "" })).ctx);
    expect(empty.output).toMatch(/^error: script must be/);
  });

  it("starts the script in the background, derives agent ids, streams progress and reports result plus usage", async () => {
    const calls: Array<[string, WorkflowAgentCall]> = [];
    const { ctx, progress, launched } = context(async (prompt, call) => { calls.push([prompt, call]); return { ok: true, text: "report " + call.label }; });
    const started = await workflowTool.execute({
      description: "demo",
      args: { who: "world" },
      script: META + "phase('Build'); log('hello ' + args.who); const r = await parallel([() => agent('one', { label: 'A', readonly: true, model: 'm' }), () => agent('two', { label: 'B' })]); return { r };",
    }, undefined, "call-9", ctx);
    // The call returns at once, before any agent finished, with the plan on the card.
    expect(started.outcome).toEqual({ status: "completed" });
    expect(started.output).toContain("started in the background (id call-9)");
    expect(parseWorkflowSnapshot(started.output)).toMatchObject({ name: "demo", agents: [] });
    expect(launched).toHaveLength(1);
    const report = await launched[0].done;
    expect(report).toContain('Workflow "demo" finished. Usage: 2 agents started, 2 ok, 0 failed.');
    expect(JSON.parse(report.split("Result:\n")[1])).toEqual({ r: ["report A", "report B"] });
    expect(calls.map(([, call]) => call.callId).sort()).toEqual(["call-9.w1", "call-9.w2"]);
    expect(calls.find(([, call]) => call.label === "A")![1]).toMatchObject({ readonly: true, model: "m", phase: "Build" });
    const last = progress.at(-1)!;
    expect(last[0]).toBe("call-9");
    const snap = parseWorkflowSnapshot(last[1])!;
    expect(snap.name).toBe("demo");
    expect(snap.outcome).toBe("completed");
    expect(snap.phases).toContain("Build");
    expect(snap.log).toContain("hello world");
    expect(snap.agents.map((a) => [a.label, a.state])).toEqual([["A", "ok"], ["B", "ok"]]);
  });

  it("reports script and agent failures in the report, and rejects a broken script before launching", async () => {
    const failing = context(async () => ({ ok: false, text: "(subagent failed: boom)" }));
    await workflowTool.execute({ description: "x", script: META + "await agent('x'); throw new Error('nope');" }, undefined, "c", failing.ctx);
    const report = await failing.launched[0].done;
    expect(report).toMatch(/Workflow "demo" failed: nope/);
    expect(report).toContain("1 agent started, 0 ok, 1 failed");
    expect(parseWorkflowSnapshot(failing.progress.at(-1)![1])).toMatchObject({ outcome: "failed", error: expect.stringContaining("nope") });
    const bad = context(async () => ({ ok: true, text: "" }));
    const badHeader = await workflowTool.execute({ description: "x", script: "agent('x');" }, undefined, "c", bad.ctx);
    expect(badHeader.output).toMatch(/^error: .*must begin with: export const meta/);
    expect(badHeader.outcome).toEqual({ status: "failed" });
    expect(bad.launched).toHaveLength(0);
  });

  it("caps a huge result", async () => {
    const { ctx, launched } = context(async () => ({ ok: true, text: "" }));
    await workflowTool.execute({ description: "x", script: META + "return 'x'.repeat(50000);" }, undefined, "c", ctx);
    const report = await launched[0].done;
    expect(report).toContain("more characters]");
    expect(report.length).toBeLessThan(WORKFLOW_RESULT_CAP + 400);
  });

  it("refuses a launch the run has no room for", async () => {
    const { ctx } = context(async () => ({ ok: true, text: "" }), false);
    const result = await workflowTool.execute({ description: "x", script: META + "return 1;" }, undefined, "c", ctx);
    expect(result.output).toMatch(/^error: too many workflows/);
    expect(result.outcome).toEqual({ status: "failed" });
  });

  it("aborts every running workflow agent when the workflow is stopped", async () => {
    let seen: AbortSignal | undefined;
    const { ctx, launched, progress } = context((_prompt, _call, signal) => new Promise((resolve) => {
      seen = signal;
      signal?.addEventListener("abort", () => resolve({ ok: false, text: "(subagent cancelled)" }), { once: true });
    }));
    await workflowTool.execute({ description: "x", script: META + "return await parallel([() => agent('a'), () => agent('b')]);" }, undefined, "c", ctx);
    await new Promise((resolve) => setTimeout(resolve, 30));
    launched[0].abort();
    expect(await launched[0].done).toMatch(/was stopped/);
    expect(parseWorkflowSnapshot(progress.at(-1)![1])).toMatchObject({ outcome: "cancelled" });
    expect(seen?.aborted).toBe(true);
  });
});

describe("Ultracode policy", () => {
  it("carries the operating rules, the API reference and a worked example that parses", () => {
    const text = ultracodePolicy();
    expect(text).toContain("<ultracode>");
    for (const needle of ["Ultracode is ON", "scout", "contract", "disjoint", "skeptic", "regression test", "gate", "COMMON", "never accept or relay a pass", "agent(prompt, opts?)", "parallel(", "pipeline(", "at most 60 agents", "at most 6 agents"]) {
      expect(text.toLowerCase()).toContain(needle.toLowerCase());
    }
    expect(text).not.toContain("`");
    const example = ULTRACODE_POLICY.slice(ULTRACODE_POLICY.indexOf("export const meta = {\n"), ULTRACODE_POLICY.indexOf("</ultracode>")).trim();
    expect(parseWorkflowScript(example).meta.name).toBe("add-feature");
    // The example is real, runnable JavaScript once wrapped as the async function body.
    expect(() => new Function("agent", "parallel", "pipeline", "phase", "log", "args", "return (async function () {\n" + parseWorkflowScript(example).body + "\n})")).not.toThrow();
  });
});

describe("Ultracode worked example", () => {
  const example = ULTRACODE_POLICY.slice(ULTRACODE_POLICY.indexOf("export const meta = {\n"), ULTRACODE_POLICY.indexOf("</ultracode>")).trim();
  const args = {
    goal: "add export", context: "a demo repo", contractFiles: ["types.ts"],
    lanes: [{ name: "api", files: ["api.ts"], task: "build the api", done: "it compiles" }, { name: "ui", files: ["ui.ts"], task: "build the ui", done: "it renders" }],
    lenses: ["correctness", "tests"], verify: ["pnpm test"],
  };
  /** Runs the example with scripted agents: `answer` sees each label and how often it was asked. */
  async function runExample(answer: (label: string, nth: number) => { ok: boolean; text: string }) {
    const seen = new Map<string, number>();
    const labels: string[] = [];
    const result = await runWorkflowScript({
      script: example, args,
      host: { runAgent: async (request) => { const nth = (seen.get(request.label) ?? 0) + 1; seen.set(request.label, nth); labels.push(request.label); return answer(request.label, nth); } },
    });
    if (!result.ok) throw new Error(result.error);
    return { value: JSON.parse(result.resultJson) as { ok: boolean; unresolved: string[]; gate: { passed: boolean } | null }, labels };
  }
  const json = (value: unknown) => ({ ok: true, text: JSON.stringify(value) });
  const finding = { title: "off by one", file: "api.ts", severity: "high", detail: "d", repro: "r" };

  it("runs clean when the reviews find nothing and the gate passes", async () => {
    const { value, labels } = await runExample((label) =>
      label.startsWith("review") ? json({ findings: [] })
        : label === "gate" ? json({ passed: true, commands: [{ command: "pnpm test", result: "ok" }], failures: [] })
        : { ok: true, text: "report " + label });
    expect(value).toMatchObject({ ok: true, unresolved: [], gate: { passed: true } });
    expect(labels).toEqual(expect.arrayContaining(["contracts", "build: api", "build: ui", "review: correctness", "review: tests", "gate"]));
    expect(labels.some((label) => label.startsWith("fixer"))).toBe(false);
  });

  it("fixes a confirmed defect, re-checks it, and repairs a failed gate before passing", async () => {
    const { value, labels } = await runExample((label, nth) =>
      label === "review: correctness" ? json({ findings: [finding] })
        : label.startsWith("review") ? json({ findings: [] })
        : label.startsWith("skeptic") ? json({ real: true, reason: "reproduced" })
        : label.startsWith("recheck") ? json({ real: false, reason: "gone" })
        : label === "gate" ? json(nth === 1 ? { passed: false, commands: [{ command: "pnpm test", result: "1 failed" }], failures: ["api.test"] } : { passed: true, commands: [{ command: "pnpm test", result: "ok" }], failures: [] })
        : { ok: true, text: "report " + label });
    expect(labels).toEqual(expect.arrayContaining(["fixer round 1", "recheck: off by one", "fixer: gate failures"]));
    expect(labels.filter((label) => label === "gate")).toHaveLength(2);
    expect(value).toMatchObject({ ok: true, unresolved: [] });
  });

  it("reports what stayed open instead of claiming success", async () => {
    const { value, labels } = await runExample((label) =>
      label === "build: ui" ? { ok: false, text: "crashed" }
        : label === "review: correctness" ? json({ findings: [finding] })
        : label.startsWith("review") ? json({ findings: [] })
        : label.startsWith("skeptic") || label.startsWith("recheck") ? json({ real: true, reason: "still there" })
        : label === "gate" ? json({ passed: true, commands: [], failures: [] })
        : { ok: true, text: "report " + label });
    expect(labels.filter((label) => label.startsWith("fixer round"))).toHaveLength(3);
    expect(value.ok).toBe(false);
    expect(value.unresolved).toEqual(expect.arrayContaining(["lane not built: ui", "defect not fixed: off by one (api.ts)"]));
  });
});

describe("Ultracode policy per mode", () => {
  it("states the workflow-first default and a note that fits the mode", () => {
    expect(ultracodePolicy()).toContain("at least four out of five requests");
    expect(ultracodePolicy("multitask")).toContain("MODE NOTE (Multitask)");
    expect(ultracodePolicy("project")).toContain("MODE NOTE (Project)");
    expect(ultracodePolicy("plan")).toContain("read-only too");
    expect(ultracodePolicy("agent")).not.toContain("MODE NOTE");
  });
});

describe("Workflow stages added while running", () => {
  it("shows a stage that only a later phase() call creates", async () => {
    const { ctx, launched, progress } = context(async () => ({ ok: true, text: "r" }));
    await workflowTool.execute({ description: "x", script: "export const meta = { name: 'd', description: 'd', phases: [{ title: 'Review' }] };\nphase('Review'); await agent('a', { label: 'rev' });\nphase('Fix'); await agent('b', { label: 'fixer' });\nphase('Fix round 2'); await agent('c', { label: 'fixer 2' }); return 1;" }, undefined, "c", ctx);
    await launched[0].done;
    const snap = parseWorkflowSnapshot(progress.at(-1)![1])!;
    expect(snap.phases).toEqual(["Review", "Fix", "Fix round 2"]);
    expect(progress.some(([, text]) => parseWorkflowSnapshot(text)!.phases.length === 1)).toBe(true);
  });
});

describe("Review needs a fix stage", () => {
  const head = (phases: string) => "export const meta = { name: 'd', description: 'd', phases: [" + phases + "] };\n";
  it("rejects a review-only workflow before launching, and accepts one with a Fix stage", async () => {
    const bad = context(async () => ({ ok: true, text: "r" }));
    const rejected = await workflowTool.execute({ description: "x", script: head("{ title: 'Build' }, { title: 'Review' }") + "phase('Build'); phase('Review'); return 1;" }, undefined, "c", bad.ctx);
    expect(rejected.output).toMatch(/^error: .*no fix stage/);
    expect(bad.launched).toHaveLength(0);
    const good = context(async () => ({ ok: true, text: "r" }));
    const accepted = await workflowTool.execute({ description: "x", script: head("{ title: 'Build' }, { title: 'Review' }, { title: 'Fix' }") + "phase('Build'); phase('Review'); return 1;" }, undefined, "c", good.ctx);
    expect(accepted.output).toContain("started in the background");
    const viaCall = context(async () => ({ ok: true, text: "r" }));
    const accepted2 = await workflowTool.execute({ description: "x", script: head("") + "phase('Review'); phase('Fix round 1'); return 1;" }, undefined, "c", viaCall.ctx);
    expect(accepted2.output).toContain("started in the background");
  });
});
