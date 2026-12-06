/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Icon } from "../../shared/icons";
import type { VerificationCheck, VerificationSnapshot } from "@opencursor/core/agent/verification";

type Outcome = "failed" | "running" | "passed" | "unknown";
const MAX_FILES = 8;
const MAX_OLD = 5;

export function checkOutcome(check: VerificationCheck): Outcome {
  if (check.status === "running") return "running";
  if (check.status === "failed" || check.status === "aborted" || check.status === "timed_out" || (check.exitCode != null && check.exitCode !== 0)) return "failed";
  return check.status === "completed" && check.exitCode === 0 ? "passed" : "unknown";
}

const OUTCOME_LABEL: Record<Outcome, string> = { failed: "Failed", running: "Running", passed: "Passed", unknown: "No result" };

function detail(check: VerificationCheck): string {
  const parts: string[] = [];
  if (check.status === "timed_out") parts.push("timed out");
  else if (check.status === "aborted") parts.push("stopped");
  if (check.exitCode != null && check.exitCode !== 0) parts.push(`exit ${check.exitCode}`);
  return parts.join(" · ");
}

/** The latest run of each command after the last edit (what the verdict is based on), and the runs that came before later edits. */
export function splitChecks(summary: VerificationSnapshot): { current: VerificationCheck[]; outdated: VerificationCheck[] } {
  const latest = new Map<string, VerificationCheck>();
  for (const check of summary.checks) if (check.revision === summary.revision) latest.set(check.command, check);
  const current = [...latest.values()];
  const order: Record<Outcome, number> = { failed: 0, running: 1, unknown: 2, passed: 3 };
  current.sort((a, b) => order[checkOutcome(a)] - order[checkOutcome(b)]);
  const outdated = summary.checks.filter((check) => check.revision !== summary.revision).reverse();
  return { current, outdated };
}

function CheckRow({ check, old }: { check: VerificationCheck; old?: boolean }) {
  const outcome = checkOutcome(check);
  return <li className={`vc-row ${old ? "old" : outcome}`}>
    <span className="vc-mark" aria-label={old ? "Run before later edits" : OUTCOME_LABEL[outcome]} title={old ? "Run before later edits" : OUTCOME_LABEL[outcome]}>
      {outcome === "passed" && !old ? <Icon name="check" size={13} /> : outcome === "failed" && !old ? <Icon name="close" size={13} /> : outcome === "running" && !old ? <span className="spinner" /> : <Icon name="clock" size={13} />}
    </span>
    <div className="vc-row-main">
      <code className="vc-command">{check.command}</code>
      {(detail(check) || old) && <span className="vc-detail">{[detail(check), old ? "before later edits" : ""].filter(Boolean).join(" · ")}</span>}
      {check.tail && !old && <pre className="vc-tail">{check.tail}</pre>}
    </div>
  </li>;
}

/**
 * What the agent could show for the files it changed: the test, lint, type-check and build commands it ran *after* its last edit,
 * and how they ended. A command that ran before a later edit is listed as outdated, because it says nothing about that edit.
 */
export function VerificationCard({ summary }: { summary: VerificationSnapshot }) {
  if (!summary.changedPaths.length && !summary.checks.length) return null;
  const { current, outdated } = splitChecks(summary);
  const failed = current.filter((check) => checkOutcome(check) === "failed");
  const files = summary.changedPaths.length;
  const title = summary.status === "checks-passed" ? "Checks passed" : summary.status === "checks-failed" ? "Checks failed" : "Not verified";
  const headline = summary.status === "checks-failed"
    ? `${failed.length} of ${current.length} check${current.length === 1 ? "" : "s"} failed`
    : summary.status === "checks-passed"
      ? `${current.length} check${current.length === 1 ? "" : "s"} passed after the last edit`
      : current.length ? "Waiting for check results" : "No test, lint or build ran after the last edit";
  const [showAllOld, setShowAllOld] = React.useState(false);
  const old = showAllOld ? outdated : outdated.slice(0, MAX_OLD);
  return <details className={`verification-card ${summary.status}`}>
    <summary className="vc-head">
      <span className="vc-icon" aria-hidden="true"><Icon name={summary.status === "checks-passed" ? "shieldCheck" : "shieldWarning"} size={15} /></span>
      <span className="vc-title">{title}</span>
      <span className="vc-meta">{headline}{files ? ` · ${files} changed file${files === 1 ? "" : "s"}` : ""}</span>
      <Icon name="chevR" size={13} className="vc-chev" />
    </summary>
    {summary.status === "checks-failed" && !!failed.length && <div className="vc-failed-line">
      {failed.slice(0, 2).map((check) => <code key={check.command}>{check.command}</code>)}{failed.length > 2 ? <span>+{failed.length - 2} more</span> : null}
    </div>}
    <div className="vc-body">
      {current.length ? <ul className="vc-list">{current.map((check) => <CheckRow key={check.command} check={check} />)}</ul>
        : <p className="vc-empty">The agent changed files but did not run a test, lint, type-check or build command afterwards, so nothing confirms these edits work.</p>}
      {!!old.length && <>
        <div className="vc-section">Earlier runs (before later edits)</div>
        <ul className="vc-list">{old.map((check, index) => <CheckRow key={`${check.command}-${index}`} check={check} old />)}</ul>
        {outdated.length > MAX_OLD && <button type="button" className="vc-more" onClick={() => setShowAllOld((value) => !value)}>{showAllOld ? "Show fewer" : `Show ${outdated.length - MAX_OLD} more`}</button>}
      </>}
      {files > 0 && <>
        <div className="vc-section">Changed files</div>
        <ul className="vc-files">{summary.changedPaths.slice(0, MAX_FILES).map((path) => <li key={path} title={path}>{path}</li>)}
          {files > MAX_FILES && <li className="vc-files-more">+{files - MAX_FILES} more</li>}</ul>
      </>}
      <p className="vc-note">Only commands run after the last edit count toward the result. A passing run shows the command succeeded, not that every requirement is met.</p>
    </div>
  </details>;
}
