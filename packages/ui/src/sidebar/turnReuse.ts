/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The host sends the whole transcript when a run starts. Its turns are fresh objects (they crossed a process
// boundary), so taking them as they are makes every memoised message of the conversation render again although
// nearly all of them are the ones already on screen. `reuseTurns` keeps the objects the chat already shows wherever
// the host's turn says the same thing, and takes the host's turn everywhere else: the host stays the authority.
// Pure, so it is tested without React.
import type { AssistantBlock, Attachment, ToolBlock, Turn } from "./types";

// Subagents nest; anything deeper than this is not worth walking, so it counts as changed.
const MAX_DEPTH = 8;

const sameAttachments = (a: readonly Attachment[] | undefined, b: readonly Attachment[] | undefined): boolean => {
  if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
  if (!a || !b) return true;
  // The id names the attachment; the data is not compared byte by byte (it can be megabytes of base64).
  return a.every((item, index) => item.id === b[index].id && item.name === b[index].name && item.data.length === b[index].data.length);
};

const count = (value: object | undefined): number => value ? Object.keys(value).length : 0;

/** Structural equality of plain JSON values (tool input, outcome, answers). Allocates nothing; equal strings compare as memory. */
function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || depth > MAX_DEPTH) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let index = 0; index < a.length; index++) if (!sameValue(a[index], other[index], depth + 1)) return false;
    return true;
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) if (!(key in right) || !sameValue(left[key], right[key], depth + 1)) return false;
  return true;
}

function sameTool(a: ToolBlock, b: ToolBlock, depth: number): boolean {
  if (a.callId !== b.callId || a.name !== b.name || a.status !== b.status || a.subStatus !== b.subStatus) return false;
  if (a.result !== b.result || a.diff !== b.diff || !!a.detached !== !!b.detached) return false;
  if (a.startedAt !== b.startedAt || a.timeoutMs !== b.timeoutMs) return false;
  if (a.startLine !== b.startLine || a.endLine !== b.endLine) return false;
  if (!sameValue(a.input, b.input) || !sameValue(a.outcome, b.outcome) || !sameValue(a.answers, b.answers)) return false;
  // Screenshots are compared by count and size, not byte by byte.
  if ((a.shots?.length ?? 0) !== (b.shots?.length ?? 0)) return false;
  if (a.shots && b.shots) for (let index = 0; index < a.shots.length; index++) {
    if (a.shots[index].label !== b.shots[index].label || a.shots[index].dataUrl.length !== b.shots[index].dataUrl.length) return false;
  }
  if (!sameBlocks(a.subBlocks, b.subBlocks, depth + 1)) return false;
  const agentsA = a.workflowAgents, agentsB = b.workflowAgents;
  if (count(agentsA) !== count(agentsB)) return false;
  if (agentsA && agentsB) for (const id of Object.keys(agentsA)) {
    const other = agentsB[id];
    if (!other || !sameTool(agentsA[id], other, depth + 1)) return false;
  }
  return true;
}

function sameBlock(a: AssistantBlock, b: AssistantBlock, depth: number): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    // Comparing two equal strings is a memory compare: far cheaper than rendering the message again.
    case "text": return a.text === (b as typeof a).text;
    case "thinking": return a.text === (b as typeof a).text && a.startedAt === (b as typeof a).startedAt && a.endedAt === (b as typeof a).endedAt;
    case "steering": return a.text === (b as typeof a).text && a.at === (b as typeof a).at && a.source === (b as typeof a).source;
    case "error": return a.message === (b as typeof a).message && a.retrying?.attempt === (b as typeof a).retrying?.attempt;
    case "compaction": return a.status === (b as typeof a).status && a.summary === (b as typeof a).summary
      && a.tokensBefore === (b as typeof a).tokensBefore && a.tokensAfter === (b as typeof a).tokensAfter;
    case "max-steps": return a.steps === (b as typeof a).steps && !!a.resumed === !!(b as typeof a).resumed;
    case "tool": return sameTool(a, b as ToolBlock, depth);
    // Rare and small, with no cheap signature: take the host's copy.
    default: return false;
  }
}

function sameBlocks(a: readonly AssistantBlock[] | undefined, b: readonly AssistantBlock[] | undefined, depth: number): boolean {
  if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
  if (!a || !b) return true;
  if (depth > MAX_DEPTH) return false;
  for (let index = 0; index < a.length; index++) if (!sameBlock(a[index], b[index], depth)) return false;
  return true;
}

/** Whether two turns show the same thing. Errs towards "different": a false "same" would keep a stale message on screen. */
export function sameTurn(a: Turn, b: Turn): boolean {
  if (a === b) return true;
  if (a.role === "user") {
    return b.role === "user" && a.text === b.text && a.model === b.model && a.mode === b.mode
      && a.notification === b.notification && !!a.steering === !!b.steering && sameAttachments(a.attachments, b.attachments);
  }
  if (b.role !== "assistant") return false;
  if (a.startedAt !== b.startedAt || a.endedAt !== b.endedAt || a.durationMs !== b.durationMs || a.finalText !== b.finalText) return false;
  return sameBlocks(a.blocks, b.blocks, 0);
}

/**
 * The incoming transcript, with the object of `current` at every position where both say the same thing.
 * Returns `current` itself when nothing differs, so a caller that compares by identity sees no change at all.
 */
export function reuseTurns(current: readonly Turn[], incoming: Turn[]): Turn[] {
  if (current === incoming) return incoming;
  let reused = 0;
  const merged = incoming.map((turn, index) => {
    const mine = current[index];
    if (mine && sameTurn(mine, turn)) { reused++; return mine; }
    return turn;
  });
  return reused === current.length && reused === incoming.length ? current as Turn[] : merged;
}

/** Two maps of lists with the same keys, each list holding the same items (by identity) in the same order. */
export function sameListMap<T>(a: Readonly<Record<string, readonly T[]>>, b: Readonly<Record<string, readonly T[]>>): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const left = a[key], right = b[key];
    if (!right || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
  }
  return true;
}
