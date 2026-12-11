/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyEvent, forceSettleOpenWork, type AgentEvent, type Turn } from "./turns";
import { encodeWorkflowSnapshot, parseWorkflowSnapshot, type WorkflowSnapshot } from "./workflowSnapshot";

const snapshot: WorkflowSnapshot = { v: 1, name: "demo", phases: ["Build"], agents: [{ id: 1, label: "Lane", phase: "Build", state: "running", startedAt: 1 }], log: [], startedAt: 1 };
const started = (): Turn[] => {
  let turns: Turn[] = [{ role: "user", text: "go" } as Turn];
  const events: AgentEvent[] = [
    { type: "tool-call-started", callId: "wf", name: "Workflow", input: {} },
    { type: "tool-call-completed", callId: "wf", name: "Workflow", status: "completed", result: encodeWorkflowSnapshot(snapshot) + "\nstarted in the background" },
  ] as AgentEvent[];
  for (const event of events) turns = applyEvent(turns, event);
  return turns;
};
const block = (turns: Turn[]) => (turns[turns.length - 1] as { blocks: Array<{ result?: string; detached?: boolean }> }).blocks[0];

describe("a background Workflow card", () => {
  it("keeps progress that is newer than the result the call returned", () => {
    // The first agent starts before the call's own result reaches the card: that result must not hide it.
    const early = encodeWorkflowSnapshot({ ...snapshot, rev: 2, agents: [] }) + "\nstarted in the background";
    const ahead = encodeWorkflowSnapshot({ ...snapshot, rev: 3 });
    let turns: Turn[] = [{ role: "user", text: "go" } as Turn];
    turns = applyEvent(turns, { type: "tool-call-started", callId: "wf", name: "Workflow", input: {} } as AgentEvent);
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: ahead } as AgentEvent);
    turns = applyEvent(turns, { type: "tool-call-completed", callId: "wf", name: "Workflow", status: "completed", result: early } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.agents).toHaveLength(1);
    expect(block(turns).result).toContain("started in the background");
    // An older frame that arrives late is ignored; a newer one is taken.
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: encodeWorkflowSnapshot({ ...snapshot, rev: 1, agents: [] }) } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.agents).toHaveLength(1);
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: encodeWorkflowSnapshot({ ...snapshot, rev: 4, outcome: "failed", endedAt: 5 }) } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.outcome).toBe("failed");
  });

  it("keeps taking progress after its call completed, until the snapshot has an outcome", () => {
    let turns = started();
    const next = encodeWorkflowSnapshot({ ...snapshot, agents: [{ ...snapshot.agents[0], state: "ok", endedAt: 2 }] }) + "\nstarted in the background";
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: next } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.agents[0].state).toBe("ok");
    const done = encodeWorkflowSnapshot({ ...snapshot, outcome: "completed", endedAt: 3 });
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: done } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.outcome).toBe("completed");
    // A finished card ignores late frames.
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: next } as AgentEvent);
    expect(parseWorkflowSnapshot(block(turns).result)!.outcome).toBe("completed");
  });

  it("survives the run ending while detached, and closes as cancelled once its host is gone", () => {
    let turns = applyEvent(started(), { type: "subagents-detached", callIds: ["wf"] } as AgentEvent);
    expect(block(turns).detached).toBe(true);
    turns = forceSettleOpenWork(turns, "cancelled");
    expect(parseWorkflowSnapshot(block(turns).result)!.outcome).toBeUndefined();
    turns = forceSettleOpenWork(turns, "cancelled", 9, true, true);
    const settled = parseWorkflowSnapshot(block(turns).result)!;
    expect(settled.outcome).toBe("cancelled");
    expect(settled.agents[0].state).toBe("failed");
    expect(block(turns).result).toContain("started in the background");
    expect(block(turns).detached).toBeUndefined();
  });

  it("closes a workflow of a stopped run that was never handed over", () => {
    const turns = forceSettleOpenWork(started(), "cancelled");
    expect(parseWorkflowSnapshot(block(turns).result)!.outcome).toBe("cancelled");
  });
});

describe("workflow agent transcripts", () => {
  it("collect on the Workflow block, not in the chat", () => {
    let turns = started();
    const events = [
      { type: "tool-call-started", callId: "wf.w1", name: "Task", input: { description: "review: api" } },
      { type: "subagent-event", callId: "wf.w1", event: { type: "text-delta", text: "looking" } },
      { type: "tool-call-completed", callId: "wf.w1", name: "Task", status: "completed", result: "fine" },
    ] as AgentEvent[];
    for (const event of events) turns = applyEvent(turns, event);
    const blocks = (turns[turns.length - 1] as { blocks: Array<{ callId: string; workflowAgents?: Record<string, { status: string; input: { description: string }; subBlocks?: unknown[] }> }> }).blocks;
    expect(blocks.map((b) => b.callId)).toEqual(["wf"]);
    const agent = blocks[0].workflowAgents!["wf.w1"];
    expect(agent).toMatchObject({ status: "completed", input: { description: "review: api" } });
    expect(agent.subBlocks).toEqual([{ kind: "text", text: "looking" }]);
  });
});

describe("late workflow progress", () => {
  it("still reaches the card after newer user turns", () => {
    let turns = started();
    turns = [...turns, { role: "user", text: "next" } as Turn, { role: "assistant", blocks: [] } as unknown as Turn];
    turns = applyEvent(turns, { type: "tool-call-progress", callId: "wf", text: encodeWorkflowSnapshot({ ...snapshot, outcome: "completed" }) } as AgentEvent);
    const first = turns[1] as { blocks: Array<{ result?: string }> };
    expect(parseWorkflowSnapshot(first.blocks[0].result)!.outcome).toBe("completed");
  });
});
