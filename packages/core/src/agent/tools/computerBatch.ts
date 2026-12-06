/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// `Computer { action: "batch", actions: [...] }`: several actions in ONE tool call, executed in order inside the host process without a model
// round trip. Every step goes through the normal single-action path (policy, consent, limits, audit, indicator), so each safety property
// is unchanged; a step that fails or is refused stops the batch unless `continue_on_error` is set. One image is returned: the screenshot of
// the last step (an explicit screenshot / zoom, or the automatic one after the final step).
import type { ToolContext, ToolResult } from "./types";
import { effectiveBatchLimit } from "../computer/policy";
import { pastLabel } from "../computer/format";
import { getComputerRun } from "../computer/runState";
import type { ToolShot } from "../types";

export type RunStep = (raw: any, signal: AbortSignal | undefined, ctx: ToolContext | undefined, step: { suppressAuto?: boolean; auditPrefix?: string; markSeen?: boolean }) => Promise<ToolResult>;

const fail = (message: string): ToolResult => ({ output: `error: ${message}`, outcome: { status: "failed" } });

const firstLine = (text: string): string => text.split("\n", 1)[0];
const isStopped = (text: string): boolean => /stopped by the user/i.test(text);

export async function runBatch(raw: any, signal: AbortSignal | undefined, ctx: ToolContext | undefined, runStep: RunStep): Promise<ToolResult> {
  const steps: unknown = raw?.actions;
  if (!Array.isArray(steps) || steps.length === 0) return fail("batch needs actions: a non-empty array of Computer calls, for example [{\"action\":\"left_click\",\"coordinate\":[400,300]},{\"action\":\"type\",\"text\":\"hello\"}]");
  const settings = ctx?.computer?.getSettings();
  const limit = settings ? effectiveBatchLimit(settings) : 500;
  if (steps.length > limit) return fail(`batch has ${steps.length} actions; at most ${limit} are allowed per batch (limited to ${limit}); split it into several calls`);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] as { action?: unknown } | null;
    if (!step || typeof step !== "object" || typeof step.action !== "string") return fail(`batch step ${i + 1} must be an object with an action`);
    if (step.action === "batch") return fail(`batch step ${i + 1}: batches cannot be nested`);
    if (step.action === "uac_respond") return fail(`batch step ${i + 1}: uac_respond must be its own call, after you looked at the prompt`);
  }
  const continueOnError = raw?.continue_on_error === true;
  const state = ctx?.computer ? getComputerRun(ctx.computer.runKey) : undefined;
  const total = steps.length;
  const lines: string[] = [];
  const shots: ToolShot[] = [];
  let image: ToolResult["image"];
  let imageStep = 0;
  let stoppedAt = 0;
  let stoppedReason = "";
  let failures = 0;

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) { stoppedAt = i + 1; stoppedReason = "cancelled"; break; }
    const step = steps[i] as Record<string, unknown>;
    const last = i === total - 1;
    const viewBefore = state?.view;
    const result = await runStep(step, signal, ctx, { suppressAuto: !last, auditPrefix: `[batch ${i + 1}/${total}] `, markSeen: false });
    // A mid-batch screenshot / zoom the model never sees must not rebind the coordinates of the steps after it.
    if (state && !last && viewBefore && state.view !== viewBefore && (step.action === "screenshot" || step.action === "zoom")) state.view = viewBefore;
    const label = pastLabel(step as any);
    const failed = result.outcome?.status === "failed";
    const head = firstLine(result.output);
    lines.push(`${i + 1}. ${label}: ${failed ? result.output.replace(/^error:\s*/, "FAILED - ") : result.output}`);
    if (result.image) { image = result.image; imageStep = i + 1; }
    if (result.shots) shots.push(...result.shots);
    if (failed) {
      failures++;
      if (isStopped(result.output)) { stoppedAt = i + 1; stoppedReason = "stopped by the user"; break; }
      if (!continueOnError) { stoppedAt = i + 1; stoppedReason = head.replace(/^error:\s*/, ""); break; }
    }
  }

  let output = lines.join("\n");
  if (stoppedAt && stoppedReason !== "stopped by the user" && stoppedReason !== "cancelled") {
    const rest = total - stoppedAt;
    output += `\nStopped at step ${stoppedAt} (${(steps[stoppedAt - 1] as { action: string }).action}): ${stoppedReason}${rest > 0 ? `; ${rest === 1 ? `step ${total} was` : `steps ${stoppedAt + 1}-${total} were`} not run.` : "."}`;
  } else if (stoppedAt) {
    output += `\nStopped at step ${stoppedAt}: ${stoppedReason}; the remaining steps were not run. Do not continue the computer task.`;
  }
  if (image) {
    if (state) state.viewSeen = true;
    if (imageStep < total && !stoppedAt) output += `\n(the image is from step ${imageStep}; later steps did not produce one)`;
  }
  const result: ToolResult = { output };
  if (image) result.image = image;
  if (shots.length) result.shots = shots;
  if (stoppedAt || (failures > 0 && failures === total)) result.outcome = { status: "failed" };
  return result;
}
