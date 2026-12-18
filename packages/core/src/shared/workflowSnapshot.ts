/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Progress of an Ultracode workflow as the Workflow tool reports it: the tool streams one full snapshot (replacing the
// previous one) as the card's text, and keeps the final snapshot as the first line of its result. Pure and free of
// Node, React and vscode imports: the agent writes it, the chat card and the session details rail read it.

export const WORKFLOW_SNAPSHOT_PREFIX = "@workflow ";

export type WorkflowAgentState = "running" | "ok" | "failed";

export interface WorkflowSnapshotAgent {
  id: number;
  label: string;
  phase?: string;
  state: WorkflowAgentState;
  startedAt: number;
  endedAt?: number;
  /** Why a failed agent failed (short). */
  note?: string;
}

export interface WorkflowSnapshot {
  v: 1;
  /** Grows with every update of one workflow: a reader holding a newer snapshot ignores an older one that arrives late. */
  rev?: number;
  name: string;
  description?: string;
  /** Stage titles in order: those declared in meta.phases first, then any the script started on its own. */
  phases: string[];
  /** The stage the script is in right now. */
  current?: string;
  agents: WorkflowSnapshotAgent[];
  /** Most recent log lines of the script. */
  log: string[];
  startedAt: number;
  /** Set once the script has finished (or failed or was stopped). */
  endedAt?: number;
  outcome?: "completed" | "failed" | "cancelled";
  /** Script error, when it failed. */
  error?: string;
}

export function encodeWorkflowSnapshot(snapshot: WorkflowSnapshot): string {
  return WORKFLOW_SNAPSHOT_PREFIX + JSON.stringify(snapshot);
}

// Parsed snapshots by the text of their line. A card's result is re-read on every render and on every event of the
// workflow's agents, mostly with the same line: the same text yields the same object, so memoised readers stay memoised.
// Small and bounded (least recently used first out); a snapshot line that is too long to be worth keeping is not cached.
const PARSE_CACHE_LIMIT = 64;
const PARSE_CACHE_MAX_CHARS = 200_000;
const parseCache = new Map<string, WorkflowSnapshot | undefined>();

/**
 * The snapshot at the start of a tool card text or result, or undefined when there is none.
 * The returned object is shared between callers that pass the same snapshot line: treat it as read-only.
 */
export function parseWorkflowSnapshot(text: string | undefined): WorkflowSnapshot | undefined {
  if (!text || !text.startsWith(WORKFLOW_SNAPSHOT_PREFIX)) return undefined;
  const end = text.indexOf("\n");
  const json = text.slice(WORKFLOW_SNAPSHOT_PREFIX.length, end < 0 ? undefined : end);
  if (parseCache.has(json)) {
    const hit = parseCache.get(json);
    parseCache.delete(json);
    parseCache.set(json, hit);
    return hit;
  }
  const parsed = parseSnapshotJson(json);
  if (json.length <= PARSE_CACHE_MAX_CHARS) {
    parseCache.set(json, parsed);
    if (parseCache.size > PARSE_CACHE_LIMIT) parseCache.delete(parseCache.keys().next().value as string);
  }
  return parsed;
}

function parseSnapshotJson(json: string): WorkflowSnapshot | undefined {
  try {
    const value = JSON.parse(json) as Partial<WorkflowSnapshot> | null;
    if (!value || value.v !== 1 || typeof value.name !== "string" || !Array.isArray(value.phases) || !Array.isArray(value.agents)) return undefined;
    return { ...value, log: Array.isArray(value.log) ? value.log : [], startedAt: typeof value.startedAt === "number" ? value.startedAt : 0 } as WorkflowSnapshot;
  } catch {
    return undefined;
  }
}

/**
 * The text a Workflow card should hold when `next` arrives while it shows `prev`. The call's own result is written when
 * the script starts, but reaches the card after progress that is already newer (the first stage, the first agents): the
 * newer snapshot is kept in front of the rest of the result instead of being overwritten.
 */
export function mergeWorkflowResult(prev: string | undefined, next: string | undefined): string | undefined {
  const before = parseWorkflowSnapshot(prev);
  const after = parseWorkflowSnapshot(next);
  if (!before || !after || (before.rev ?? 0) <= (after.rev ?? 0)) return next;
  const cut = (text: string) => { const at = text.indexOf("\n"); return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at)]; };
  return cut(prev!)[0] + cut(next!)[1];
}

export type WorkflowStageStatus = "pending" | "running" | "done" | "failed";

export interface WorkflowStageRow {
  title: string;
  status: WorkflowStageStatus;
  total: number;
  running: number;
  ok: number;
  failed: number;
}

/**
 * One row per stage with its agent counts. A stage is running while it is the current one or any of its agents works,
 * done once the script moved past it with every agent finished, failed when it ended with failed agents only.
 */
export function workflowStages(snapshot: WorkflowSnapshot): WorkflowStageRow[] {
  const finished = snapshot.endedAt !== undefined;
  const currentIndex = snapshot.current ? snapshot.phases.indexOf(snapshot.current) : -1;
  const titles = snapshot.phases.length || !snapshot.agents.length ? snapshot.phases : [""];
  return titles.map((title, index) => {
    const own = snapshot.agents.filter(agent => (agent.phase ?? "") === title || (!snapshot.phases.length && !agent.phase));
    const running = own.filter(agent => agent.state === "running").length;
    const ok = own.filter(agent => agent.state === "ok").length;
    const failed = own.filter(agent => agent.state === "failed").length;
    const passed = finished ? snapshot.outcome === "completed" || own.length > 0 : currentIndex > index;
    let status: WorkflowStageStatus;
    if (running > 0 || (!finished && currentIndex === index)) status = "running";
    else if (own.length === 0) status = passed && snapshot.outcome === "completed" ? "done" : "pending";
    else if (failed > 0 && ok === 0) status = "failed";
    else if (!finished && currentIndex < index && currentIndex >= 0) status = "pending";
    else status = "done";
    return { title: title || snapshot.name, status, total: own.length, running, ok, failed };
  });
}

/** The Workflow call id a workflow agent's synthetic call id (<workflow id>.w<N>) belongs to. */
export function workflowAgentParentId(callId: string): string | undefined {
  const match = /^(.+)\.w\d+$/.exec(callId);
  return match ? match[1] : undefined;
}
