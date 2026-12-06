/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { createHash, type Hash } from "node:crypto";
import type { Step } from "./types";
import type { TodoItem } from "./tools/types";

/** Saved working context, separate from the lossless chat transcript. */
export interface ContextState {
  agents?: import("./collaborationState").Collaborator[];
  checkpoint?: {
    version: 1;
    throughStep: number;
    prefixDigest: string;
    steps: Step[];
  };
  todos?: TodoItem[];
}

/**
 * The digest of the prefix last verified or saved, keyed by the first step of the transcript. A message validates the saved
 * checkpoint against the transcript it was loaded with; when that transcript still consists of the very same step objects
 * (the store hands them out without copying them), the answer is known without serializing and hashing every step again.
 * One entry per transcript: a repeat validation costs a pointer walk.
 */
const verifiedPrefixes = new WeakMap<Step, { steps: Step[]; digest: string }>();

/**
 * What a step contributes to the digest. A tool image is bulky and the saved copy of an old one is replaced by a note
 * (imageRetention.ts), so neither takes part: the digest is the same for a step before and after its image was dropped.
 */
const OMITTED_IMAGE_NOTE = /\n\[earlier (?:screenshot|image) omitted\]$/;
function digestText(step: Step): string {
  if (step.kind !== "tool-result" || (step.image === undefined && !OMITTED_IMAGE_NOTE.test(step.output))) return JSON.stringify(step);
  const { image: _image, ...rest } = step;
  return JSON.stringify({ ...rest, output: step.output.replace(OMITTED_IMAGE_NOTE, "") });
}

function rememberPrefix(history: Step[], count: number, digest: string): void {
  if (count > 0) verifiedPrefixes.set(history[0], { steps: history.slice(0, count), digest });
}

function prefixDigest(history: Step[], count: number): string {
  const known = count > 0 ? verifiedPrefixes.get(history[0]) : undefined;
  if (known && known.steps.length === count) {
    let same = true;
    for (let i = 0; same && i < count; i++) same = known.steps[i] === history[i];
    if (same) return known.digest;
  }
  const hash = createHash("sha256");
  for (let i = 0; i < count; i++) hash.update(digestText(history[i])).update("\n");
  const digest = hash.digest("hex");
  rememberPrefix(history, count, digest);
  return digest;
}

/** The digest checkpoints were saved with before images stopped counting; still accepted so an upgrade does not drop them. */
function legacyPrefixDigest(history: Step[], count: number): string {
  const hash = createHash("sha256");
  for (let i = 0; i < count; i++) hash.update(JSON.stringify(history[i])).update("\n");
  return hash.digest("hex");
}

/**
 * Running digest per transcript array. The lossless transcript only grows and
 * steps are replaced rather than mutated, so a checkpoint saved on every step of
 * a long run extends the previous hash instead of re-serializing every earlier
 * step (with its full tool output and images) again.
 */
const runningDigests = new WeakMap<Step[], { steps: Step[]; hash: Hash }>();

function extendDigest(history: Step[], count: number): string {
  const cached = runningDigests.get(history);
  let reuse = !!cached && cached.steps.length <= count;
  // Any replaced, inserted or removed step invalidates the running hash.
  for (let i = 0; reuse && i < cached!.steps.length; i++) reuse = cached!.steps[i] === history[i];
  const steps = reuse ? cached!.steps : [];
  const hash = reuse ? cached!.hash : createHash("sha256");
  for (let i = steps.length; i < count; i++) {
    hash.update(digestText(history[i])).update("\n");
    steps.push(history[i]);
  }
  runningDigests.set(history, { steps, hash });
  const digest = hash.copy().digest("hex");
  rememberPrefix(history, count, digest);
  return digest;
}

/** A retry, edited request or truncated transcript invalidates an old summary. */
export function restoreContext(history: Step[], state?: ContextState): Step[] {
  const saved = state?.checkpoint;
  if (!saved || saved.version !== 1 || !Number.isSafeInteger(saved.throughStep) || saved.throughStep < 1 ||
      saved.throughStep > history.length || !Array.isArray(saved.steps) ||
      (saved.prefixDigest !== prefixDigest(history, saved.throughStep) && saved.prefixDigest !== legacyPrefixDigest(history, saved.throughStep))) {
    if (state && saved) {
      state.checkpoint = undefined;
      state.todos = undefined;
    }
    return [...history];
  }
  // A checkpoint stamped before images were pruned from the saved copy: re-stamp it so the next reload still matches.
  const current = prefixDigest(history, saved.throughStep);
  if (saved.prefixDigest !== current) saved.prefixDigest = current;
  return [...saved.steps, ...history.slice(saved.throughStep)];
}

/** Replace the previous checkpoint; never retain a chain of context snapshots. */
export function saveContext(history: Step[], steps: Step[], state: ContextState): void {
  state.checkpoint = {
    version: 1,
    throughStep: history.length,
    prefixDigest: extendDigest(history, history.length),
    steps: [...steps],
  };
}
