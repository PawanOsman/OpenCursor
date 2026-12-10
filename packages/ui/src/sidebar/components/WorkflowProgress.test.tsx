// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { encodeWorkflowSnapshot, type WorkflowSnapshot } from "@opencursor/core/shared/workflowSnapshot";
import { WorkflowCard } from "./WorkflowProgress";
import { latestWorkflow, orderWorkflows, workflowsOf, workflowTotals } from "../workflowModel";
import { WorkflowDock } from "./WorkflowDock";
import type { ToolBlock, Turn } from "../types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const snapshot: WorkflowSnapshot = {
  v: 1, name: "add feature", phases: ["Build", "Review"], current: "Build", startedAt: Date.now() - 5000,
  agents: [{ id: 1, label: "Engine lane #1", phase: "Build", state: "running", startedAt: Date.now() - 4000 }], log: [],
};
const block = (result: string, status: ToolBlock["status"] = "running"): ToolBlock => ({ kind: "tool", callId: "c1", name: "Workflow", input: {}, status, result });

let host: HTMLDivElement | undefined;
afterEach(() => { host?.remove(); host = undefined; });

function render(node: React.ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(node));
  return host;
}

describe("WorkflowCard", () => {
  it("shows the plan and the named agents instead of a bare Running", () => {
    const el = render(<WorkflowCard block={block(encodeWorkflowSnapshot(snapshot))} />);
    expect(el.textContent).toContain("add feature");
    expect(el.textContent).toContain("Build");
    expect(el.textContent).toContain("Review");
    expect(el.textContent).toContain("Engine lane #1");
    expect(el.textContent).not.toContain("Running…");
  });

  it("keeps the stages after the run finished", () => {
    const done = { ...snapshot, current: "Review", endedAt: Date.now(), outcome: "completed" as const, agents: [{ ...snapshot.agents[0], state: "ok" as const, endedAt: Date.now() }] };
    const el = render(<WorkflowCard block={block(encodeWorkflowSnapshot(done) + "\nWorkflow finished.", "completed")} />);
    expect(el.textContent).toContain("Build");
    expect(el.textContent).toContain("1/1");
  });

  it("says it is starting before the first snapshot", () => {
    expect(render(<WorkflowCard block={block("")} />).textContent).toContain("Starting workflow");
  });
});

describe("latestWorkflow", () => {
  it("finds the newest Workflow call of the conversation", () => {
    const turns = [{ role: "assistant", blocks: [block("a", "completed")] }, { role: "assistant", blocks: [{ ...block(encodeWorkflowSnapshot(snapshot)), callId: "c2" }] }] as unknown as Turn[];
    expect(latestWorkflow(turns)?.block.callId).toBe("c2");
    expect(latestWorkflow([])).toBeUndefined();
  });
});

describe("WorkflowDock (several workflows at once)", () => {
  const view = (id: string, name: string, over: Partial<WorkflowSnapshot> = {}, status: ToolBlock["status"] = "running") =>
    workflowsOf([{ role: "assistant", blocks: [{ ...block(encodeWorkflowSnapshot({ ...snapshot, name, ...over }), status), callId: id }] }] as unknown as Turn[])[0];

  it("lists every workflow, running first, with totals and stop", () => {
    const stopped: string[] = [];
    const done = { endedAt: Date.now(), outcome: "completed" as const, agents: [{ id: 1, label: "Old job", phase: "Build", state: "ok" as const, startedAt: 1, endedAt: 2 }] };
    const views = [view("a", "Finished one", done, "completed"), view("b", "Live one"), view("c", "Live two")];
    expect(orderWorkflows(views).map((v) => v.block.callId)).toEqual(["b", "c", "a"]);
    expect(workflowTotals(views)).toEqual({ running: 2, agentsRunning: 2, agentsOk: 1, agentsFailed: 0 });
    const el = render(<WorkflowDock views={views} onStop={(id) => stopped.push(id)} actions={{}} />);
    expect(el.textContent).toContain("Live one");
    expect(el.textContent).toContain("Live two");
    expect(el.textContent).toContain("Finished one");
    expect(el.textContent).toContain("2 running");
    act(() => el.querySelector<HTMLButtonElement>("button[aria-label=\"Stop Live two\"]")!.click());
    expect(stopped).toEqual(["c"]);
    act(() => el.querySelector<HTMLButtonElement>("button[aria-label=\"Expand Live one\"]")!.click());
    expect(el.textContent).toContain("Engine lane #1");
  });

  it("opens a lone workflow and can clear finished ones", () => {
    const only = render(<WorkflowDock views={[view("a", "Solo")]} actions={{}} />);
    expect(only.textContent).toContain("Engine lane #1");
    only.remove();
    const done = { endedAt: Date.now(), outcome: "completed" as const };
    const el = render(<WorkflowDock views={[view("a", "Old", done, "completed"), view("b", "Live")]} actions={{}} />);
    act(() => el.querySelector<HTMLButtonElement>(".wfd-clear")!.click());
    expect(el.textContent).not.toContain("Old");
    expect(el.textContent).toContain("Live");
  });
});
