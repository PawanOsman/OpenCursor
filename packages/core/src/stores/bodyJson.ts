/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Step } from "../agent/types";
import type { Collaborator } from "../agent/collaborationState";
import type { ContextState } from "../agent/contextState";
import { pruneStaleImagesForStorage } from "../agent/imageRetention";
import type { Turn } from "../shared/turns";

/** True when both arrays hold the very same elements in the same order (a pointer walk, no serialization). */
export function sameElements(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * JSON text of an array that mostly grows at its end. Elements are treated as immutable (the transcript replaces entries rather
 * than editing them), so the text of the longest unchanged prefix is reused and only the new or replaced tail is serialized.
 */
export class ArrayJson<T> {
  private refs: readonly T[] = [];
  private ends: number[] = [];
  /** Array text without its closing bracket. */
  private text = "[";
  /** Elements serialized by the last call (diagnostics and tests). */
  lastSerialized = 0;
  serialize(items: readonly T[]): string {
    let keep = 0;
    const limit = Math.min(items.length, this.refs.length);
    while (keep < limit && items[keep] === this.refs[keep]) keep++;
    if (keep === items.length && keep === this.refs.length) { this.lastSerialized = 0; return `${this.text}]`; }
    let text = keep === 0 ? "[" : this.text.slice(0, this.ends[keep - 1]);
    const ends = this.ends.slice(0, keep);
    for (let i = keep; i < items.length; i++) {
      text += (i ? "," : "") + (JSON.stringify(items[i]) ?? "null");
      ends.push(text.length);
    }
    this.lastSerialized = items.length - keep;
    this.refs = items.slice();
    this.ends = ends;
    this.text = text;
    return `${text}]`;
  }
}

const TRIMMED_AGENT_OUTPUT = 4_000;
const compactedAgents = new WeakMap<Collaborator, { updatedAt: number; status: string; length: number; value: Collaborator }>();

/**
 * A finished subagent's history is kept so it can be followed up, but its tool output is the same text the parent transcript
 * already holds: clip it, drop images and opaque provider reasoning. Structure and call pairing stay intact.
 */
function compactAgent(agent: Collaborator): Collaborator {
  if (agent.status === "running") return agent;
  const known = compactedAgents.get(agent);
  if (known && known.updatedAt === agent.updatedAt && known.status === agent.status && known.length === agent.history.length) return known.value;
  const history = agent.history.map((step): Step => {
    if (step.kind === "tool-result") {
      const { image: _image, ...rest } = step;
      return step.output.length > TRIMMED_AGENT_OUTPUT || step.image
        ? { ...rest, output: step.output.length > TRIMMED_AGENT_OUTPUT ? `${step.output.slice(0, TRIMMED_AGENT_OUTPUT)}\n… [${step.output.length - TRIMMED_AGENT_OUTPUT} characters of this finished subagent's output are not kept]` : step.output }
        : step;
    }
    if (step.kind === "assistant" && (step.thinking || step.responsesReasoning || step.chatReasoning)) {
      const { thinking: _thinking, responsesReasoning: _responses, chatReasoning: _chat, ...rest } = step;
      return rest;
    }
    return step;
  });
  const value = { ...agent, history };
  compactedAgents.set(agent, { updatedAt: agent.updatedAt, status: agent.status, length: agent.history.length, value });
  return value;
}

/** Snapshot of the live context state: the loop edits its agent list and todos in place, the saved copy must not follow. */
export function snapshotContextState(state: ContextState | undefined): ContextState | undefined {
  if (!state) return state;
  return {
    ...state,
    ...(state.agents ? { agents: state.agents.map((agent) => ({ ...agent, history: agent.history.slice(), mailbox: agent.mailbox.slice() })) } : {}),
    ...(state.todos ? { todos: state.todos.map((todo) => ({ ...todo })) } : {}),
  };
}

function sameAgent(a: Collaborator, b: Collaborator): boolean {
  for (const key of Object.keys(a) as (keyof Collaborator)[]) {
    if (key === "history" || key === "mailbox") continue;
    if (a[key] !== b[key]) return false;
  }
  return Object.keys(a).length === Object.keys(b).length && sameElements(a.history, b.history) && sameElements(a.mailbox, b.mailbox);
}

/** Whether two snapshots would be saved identically. The big part (the checkpoint steps) is compared by identity. */
export function sameContextState(a: ContextState | undefined, b: ContextState | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.checkpoint !== b.checkpoint) {
    const x = a.checkpoint, y = b.checkpoint;
    if (!x || !y || x.version !== y.version || x.throughStep !== y.throughStep || x.prefixDigest !== y.prefixDigest || !sameElements(x.steps, y.steps)) return false;
  }
  if (a.agents?.length !== b.agents?.length) return false;
  for (let i = 0; i < (a.agents?.length ?? 0); i++) if (!sameAgent(a.agents![i], b.agents![i])) return false;
  const ka = Object.keys(a).filter((key) => key !== "checkpoint" && key !== "agents"), kb = Object.keys(b).filter((key) => key !== "checkpoint" && key !== "agents");
  return ka.length === kb.length && ka.every((key) => JSON.stringify((a as Record<string, unknown>)[key]) === JSON.stringify((b as Record<string, unknown>)[key]));
}

export interface BodyParts {
  turns: Turn[];
  steps: Step[];
  contextState?: ContextState;
  runEvents?: unknown[];
}

/** Incremental writer of one transcript file's text. Keep one per loaded conversation. */
export class BodyJson {
  private readonly turns = new ArrayJson<Turn>();
  private readonly steps = new ArrayJson<Step>();
  private readonly checkpointSteps = new ArrayJson<Step>();
  private readonly runEvents = new ArrayJson<unknown>();
  /** Parts re-serialized by the last render (diagnostics and tests). */
  last = { turns: 0, steps: 0, checkpointSteps: 0, runEvents: 0 };

  render(version: number, id: string, body: BodyParts): string {
    const turns = this.turns.serialize(body.turns);
    this.last.turns = this.turns.lastSerialized;
    const steps = this.steps.serialize(pruneStaleImagesForStorage(body.steps));
    this.last.steps = this.steps.lastSerialized;
    const context = this.context(body.contextState);
    const events = body.runEvents ? this.runEvents.serialize(body.runEvents) : undefined;
    this.last.runEvents = body.runEvents ? this.runEvents.lastSerialized : 0;
    return `{"version":${version},"id":${JSON.stringify(id)},"turns":${turns},"steps":${steps}${context !== undefined ? `,"contextState":${context}` : ""}${events !== undefined ? `,"runEvents":${events}` : ""}}`;
  }

  private context(state: ContextState | undefined): string | undefined {
    this.last.checkpointSteps = 0;
    if (!state) return undefined;
    const { checkpoint, agents, ...rest } = state;
    const base = JSON.stringify({ ...rest, ...(agents ? { agents: agents.map(compactAgent) } : {}) });
    if (!checkpoint) return base;
    const { steps, ...head } = checkpoint;
    let cp = JSON.stringify(head);
    if (Array.isArray(steps)) {
      const stepsJson = this.checkpointSteps.serialize(pruneStaleImagesForStorage(steps));
      this.last.checkpointSteps = this.checkpointSteps.lastSerialized;
      cp = `${cp.slice(0, -1)}${cp === "{}" ? "" : ","}"steps":${stepsJson}}`;
    }
    return base === "{}" ? `{"checkpoint":${cp}}` : `${base.slice(0, -1)},"checkpoint":${cp}}`;
  }
}
