/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Background tasks of a conversation, derived from its transcript: commands the
// agent started (Shell, RunChecks) and subagents (Task). AwaitShell is a foreground wait, not a task. Pure, so
// it can be memoised on `turns` and tested without React.
import type { AssistantBlock, ToolBlock, Turn } from "../../types";

export type TaskKind = "shell" | "checks" | "subagent";
export type TaskStatus = "running" | "completed" | "error" | "cancelled" | "interrupted";

export interface TaskItem {
  callId: string;
  kind: TaskKind;
  name: string;
  title: string;
  /** Command line or prompt, shown when the row is expanded. */
  detail?: string;
  status: TaskStatus;
  startedAt?: number;
  /** 0 = started by the agent itself, 1+ = started inside a subagent. */
  depth: number;
  /** Title of the subagent a nested task belongs to. */
  parentTitle?: string;
  /** Only top-level calls that are still running can be cancelled with the existing message. */
  canStop: boolean;
  hasTranscript: boolean;
  /** Id of the background job the call refers to, when the host reported one. */
  jobId?: string;
  /** Interrupted subagent: the collaborator id to resume (Task resume=<id>). */
  resumeId?: string;
}

const KINDS: Record<string, TaskKind> = { Shell: "shell", RunChecks: "checks", Task: "subagent" };
const DETAIL_LIMIT = 4000;

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/** Ids of the commands whose process the host reports as still alive; `undefined` while the host has not said. */
export type LiveJobs = ReadonlySet<string> | undefined;

/**
 * `live`: the conversation is still running. The process state of a returned call is a snapshot taken when
 * it returned and is never refreshed, so it only counts while the run is active; afterwards the call is done.
 * Within a run, `liveJobs` (the host's list of living processes) tells a call whose process has since exited
 * from one that is still going; without it the snapshot is all there is.
 */
function taskStatus(block: ToolBlock, live: boolean, liveJobs: LiveJobs): TaskStatus {
  if (block.name === "Task" && block.subStatus) {
    if (block.subStatus === "running") return "running";
    if (block.subStatus === "error") return "error";
    if (block.subStatus === "cancelled") return "cancelled";
    if (block.subStatus === "interrupted") return "interrupted";
    return "completed";
  }
  if (block.status === "running") return "running";
  const outcome = block.outcome;
  if (outcome?.status === "aborted") return "cancelled";
  if (outcome?.status === "failed" || outcome?.status === "timed_out" || block.status === "error") return "error";
  // The call returned, but the process it launched may still be going.
  if (live && (outcome?.processStatus === "running" || outcome?.status === "running")) {
    // Its process may have exited since the snapshot; the call itself never hears about that.
    return liveJobs && outcome.jobId && !liveJobs.has(outcome.jobId) ? "completed" : "running";
  }
  return "completed";
}

function describe(block: ToolBlock, kind: TaskKind): { title: string; detail?: string } {
  const input = block.input && typeof block.input === "object" ? block.input as Record<string, unknown> : {};
  const description = text(input.description), command = text(input.command), prompt = text(input.prompt);
  const title = (description || command || text(input.title) || block.name).split("\n")[0].slice(0, 200);
  const raw = kind === "subagent" ? prompt || description : command || description;
  return { title, detail: raw ? raw.slice(0, DETAIL_LIMIT) : undefined };
}

// The shell asks for the tasks of the same transcript several times per streamed frame (the running strip, the
// toggle badge, the details rail, the Tasks pane). The turns array is replaced, never mutated, when the
// transcript changes, so one result per array identity (and per `live` / `liveJobs`) serves all of them.
// Callers must treat the returned array and its items as read-only.
const derivedCache = new WeakMap<readonly Turn[], { live: boolean; liveJobs: LiveJobs; items: TaskItem[] }>();

export function deriveTasks(turns: readonly Turn[], live: boolean, liveJobs?: LiveJobs): TaskItem[] {
  const hit = derivedCache.get(turns);
  if (hit && hit.live === live && hit.liveJobs === liveJobs) return hit.items;
  const items = scanTasks(turns, live, liveJobs);
  derivedCache.set(turns, { live, liveJobs, items });
  return items;
}

function scanTasks(turns: readonly Turn[], live: boolean, liveJobs: LiveJobs): TaskItem[] {
  const items: TaskItem[] = [];
  const visit = (blocks: readonly AssistantBlock[], depth: number, parentTitle?: string) => {
    for (const block of blocks) {
      if (block.kind !== "tool") continue;
      const kind = KINDS[block.name];
      if (!kind) continue;
      const { title, detail } = describe(block, kind);
      const status = taskStatus(block, live, liveJobs);
      items.push({
        callId: block.callId, kind, name: block.name, title, detail, status, startedAt: block.startedAt, depth, parentTitle,
        canStop: depth === 0 && block.status === "running" || depth === 0 && block.subStatus === "running",
        hasTranscript: kind === "subagent" && depth === 0,
        jobId: block.outcome?.jobId,
        resumeId: kind === "subagent" && depth === 0 && status === "interrupted" ? text((block.input as Record<string, unknown> | undefined)?.resume) || block.callId : undefined,
      });
      if (kind === "subagent" && block.subBlocks?.length) visit(block.subBlocks, depth + 1, title);
    }
  };
  for (const turn of turns) if (turn.role === "assistant") visit(turn.blocks, 0);
  return items;
}

export interface TaskGroups { running: TaskItem[]; finished: TaskItem[] }

/** Running first (newest last, in transcript order); finished ones the user did not clear. */
export function groupTasks(items: readonly TaskItem[], cleared: ReadonlySet<string>): TaskGroups {
  const running: TaskItem[] = [], finished: TaskItem[] = [];
  for (const item of items) {
    if (item.status === "running") running.push(item);
    else if (!cleared.has(item.callId)) finished.push(item);
  }
  return { running, finished: finished.reverse() };
}

/** Number of running tasks, as shown by the Tasks pane (also the toggle badge). */
export function countRunning(turns: readonly Turn[], live: boolean, liveJobs?: LiveJobs): number {
  return deriveTasks(turns, live, liveJobs).filter(item => item.status === "running").length;
}

/** "42s", "3m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export const TASK_KIND_LABEL: Record<TaskKind, string> = { shell: "Command", checks: "Checks", subagent: "Subagent" };
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { running: "Running", completed: "Completed", error: "Failed", cancelled: "Stopped", interrupted: "Interrupted (app restarted)" };
