/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The Ultracode workflow of a conversation, read from its transcript: the newest Workflow tool call and the progress
// snapshot it streams (running) or keeps at the start of its result (finished). Pure, so it can be memoised on `turns`.
import { parseWorkflowSnapshot, type WorkflowSnapshot } from "@opencursor/core/shared/workflowSnapshot";
import type { ToolBlock, Turn } from "./types";

export interface WorkflowView {
  block: ToolBlock;
  /** Undefined until the first snapshot arrives, or for a call that failed before the script started. */
  snapshot?: WorkflowSnapshot;
  running: boolean;
}

export function workflowViewOf(block: ToolBlock): WorkflowView {
  const snapshot = parseWorkflowSnapshot(block.result);
  return { block, snapshot, running: block.status === "running" || (!!snapshot && !snapshot.outcome && block.status === "completed") };
}

/** The newest Workflow call in the conversation, or undefined when it never ran one. */
export function latestWorkflow(turns: readonly Turn[]): WorkflowView | undefined {
  for (let t = turns.length - 1; t >= 0; t--) {
    const turn = turns[t];
    if (turn.role !== "assistant") continue;
    for (let b = turn.blocks.length - 1; b >= 0; b--) {
      const block = turn.blocks[b];
      if (block.kind === "tool" && block.name === "Workflow") return workflowViewOf(block);
    }
  }
  return undefined;
}

/** Every Workflow call of the conversation in transcript order (several can run at once). */
export function workflowsOf(turns: readonly Turn[]): WorkflowView[] {
  const views: WorkflowView[] = [];
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    for (const block of turn.blocks) if (block.kind === "tool" && block.name === "Workflow") views.push(workflowViewOf(block));
  }
  return views;
}

export type WorkflowState = "running" | "completed" | "failed" | "cancelled";

export function workflowState(view: WorkflowView): WorkflowState {
  if (view.running) return "running";
  const outcome = view.snapshot?.outcome;
  if (outcome) return outcome;
  return view.block.status === "error" ? "failed" : "completed";
}

/** Running workflows first (oldest first), then the finished ones, newest first. */
export function orderWorkflows(views: readonly WorkflowView[]): WorkflowView[] {
  const running = views.filter(view => view.running);
  const finished = views.filter(view => !view.running).reverse();
  return [...running, ...finished];
}

export interface WorkflowTotals { running: number; agentsRunning: number; agentsOk: number; agentsFailed: number }

export function workflowTotals(views: readonly WorkflowView[]): WorkflowTotals {
  const totals: WorkflowTotals = { running: 0, agentsRunning: 0, agentsOk: 0, agentsFailed: 0 };
  for (const view of views) {
    if (view.running) totals.running++;
    for (const agent of view.snapshot?.agents ?? []) {
      if (agent.state === "running") totals.agentsRunning++;
      else if (agent.state === "ok") totals.agentsOk++;
      else totals.agentsFailed++;
    }
  }
  return totals;
}

/** Call id of the Task-style card a workflow agent has in the transcript. */
export const workflowAgentCallId = (workflowCallId: string, agentId: number): string => workflowCallId + ".w" + agentId;
