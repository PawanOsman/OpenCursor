/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Step } from "./types";

/**
 * Tool images (Computer and browser screenshots, MCP images, image reads...) kept in the model's history and in the saved
 * transcript; older ones are replaced by a text note (cost, payload size and provider image limits). One budget for every tool,
 * so a run that alternates tools cannot accumulate images either.
 */
export const MAX_TOOL_IMAGES = 4;

/** Indices of tool results whose image is too old to replay. */
export function staleToolImages(steps: readonly Step[]): Set<number> {
  const stale = new Set<number>();
  let kept = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.kind !== "tool-result" || !s.image) continue;
    if (kept < MAX_TOOL_IMAGES) kept++;
    else stale.add(i);
  }
  return stale;
}

export function omittedImageNote(name: string): string {
  return name === "Computer" || /screenshot/i.test(name) ? "[earlier screenshot omitted]" : "[earlier image omitted]";
}

/** Steps are replaced, never mutated, so the pruned form of one step can be remembered by identity. */
const pruned = new WeakMap<Step, Step>();

/** The image-free replacement of a tool result; the same object every time, so identity-keyed caches see one step. */
function withoutImage(step: Step): Step {
  let next = pruned.get(step);
  if (!next && step.kind === "tool-result") {
    const { image: _image, ...rest } = step;
    next = { ...rest, output: `${step.output}\n${omittedImageNote(step.name)}` };
    pruned.set(step, next);
  }
  return next ?? step;
}

/**
 * Steps as written to disk: the images of all but the newest MAX_TOOL_IMAGES tool results are dropped (the model never sees them
 * again, see buildMessages) and a note stays in their place. A screenshot is 0.3-5 MB of base64, so keeping them all made the
 * saved conversation grow without bound. Untouched steps keep their identity; the input array is returned when nothing is stale.
 */
export function pruneStaleImagesForStorage(steps: Step[]): Step[] {
  const stale = staleToolImages(steps);
  if (!stale.size) return steps;
  const out = steps.slice();
  for (const i of stale) out[i] = withoutImage(steps[i]);
  return out;
}

/**
 * The same pruning for a list held in memory: each stale entry of `steps` is REPLACED (the step objects are shared with the
 * conversation store and other lists, and are never edited) by the step the saved file already holds in its place, so the
 * base64 of an old screenshot can be freed as soon as no list refers to it. What the model is sent does not change: a stale
 * image is already sent as this same text (buildMessages). Returns how many entries were replaced.
 *
 * `minStale` batches the work for a list whose identity-keyed digest restarts after any replacement (contextState.ts): nothing
 * happens until that many images are stale, so at most MAX_TOOL_IMAGES + minStale - 1 images stay referenced.
 */
export function dropStaleImages(steps: Step[], minStale = 1): number {
  const stale = staleToolImages(steps);
  if (stale.size < Math.max(1, minStale)) return 0;
  for (const i of stale) steps[i] = withoutImage(steps[i]);
  return stale.size;
}
