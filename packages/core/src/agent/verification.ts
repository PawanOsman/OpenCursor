/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ToolOutcome } from "./toolOutcome";
export interface VerificationCheck {
  command: string; revision: number; status: string; exitCode?: number | null; at: number; jobId?: string;
  /** The last lines the command printed, kept only for a check that did not pass, so the card can say why. */
  tail?: string;
}
export interface VerificationSnapshot { status: "checks-passed" | "checks-failed" | "untested"; revision: number; changedPaths: string[]; checks: VerificationCheck[] }

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const TAIL_LINES = 6;
const TAIL_CHARS = 500;

/** The end of a command's output without color codes and control characters: where a failing test or compiler says what went wrong. */
export function outputTail(output: string | undefined): string | undefined {
  if (!output) return undefined;
  const lines = output.replace(ANSI, "").replace(CONTROL, "").split("\n").map(line => line.trimEnd()).filter(line => line.trim());
  const text = lines.slice(-TAIL_LINES).join("\n");
  return text ? (text.length > TAIL_CHARS ? "…" + text.slice(-TAIL_CHARS) : text) : undefined;
}

/** Records observations, never infers that a passing command proves every requirement. */
export class VerificationLedger {
  private revision = 0;
  private changed = new Set<string>();
  private checks: VerificationCheck[] = [];
  changedFile(path: string): void { this.revision++; this.changed.add(path); }
  check(command: string, outcome?: ToolOutcome, output?: string): void {
    const failed = !!outcome && (outcome.status === "failed" || outcome.status === "aborted" || outcome.status === "timed_out" || (outcome.exitCode != null && outcome.exitCode !== 0));
    const tail = failed ? outputTail(output) : undefined;
    this.checks.push({ command, revision: this.revision, status: outcome?.status ?? "unknown", exitCode: outcome?.exitCode, jobId: outcome?.jobId, at: Date.now(), ...(tail ? { tail } : {}) });
    this.checks = this.checks.slice(-50);
  }
  settle(outcome?: ToolOutcome): void {
    if (!outcome?.jobId || outcome.status === "running") return;
    const check = [...this.checks].reverse().find(entry => entry.jobId === outcome.jobId);
    // Keep the original revision: a test started before another edit cannot
    // verify that newer edit merely because it finished afterwards.
    if (check) { check.status = outcome.status; check.exitCode = outcome.exitCode; check.at = Date.now(); }
  }
  /** The latest run of each command since the last edit that did not pass, with the end of its output. */
  failing(): VerificationCheck[] {
    const latest = new Map<string, VerificationCheck>();
    for (const check of this.checks.filter(c => c.revision === this.revision)) latest.set(check.command, check);
    return [...latest.values()].filter(c => c.status === "failed" || c.status === "aborted" || c.status === "timed_out" || (c.exitCode != null && c.exitCode !== 0));
  }
  snapshot(): VerificationSnapshot {
    const latest = new Map<string, VerificationCheck>();
    for (const check of this.checks.filter(c => c.revision === this.revision)) latest.set(check.command, check);
    const current = [...latest.values()];
    const status = current.some(c => c.status === "failed" || (c.exitCode != null && c.exitCode !== 0)) ? "checks-failed"
      : current.length && current.every(c => c.status === "completed" && c.exitCode === 0) ? "checks-passed" : "untested";
    return { status, revision: this.revision, changedPaths: [...this.changed], checks: this.checks.map(check => ({ ...check })) };
  }
}
