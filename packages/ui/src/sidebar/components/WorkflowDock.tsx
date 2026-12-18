/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Session details rail section for Ultracode: every workflow of the conversation, several at once. One compact row per
// workflow (state, stages as a segmented strip, elapsed, stop), expandable to its stages and agents.
import * as React from "react";
import { workflowStages } from "@opencursor/core/shared/workflowSnapshot";
import { Icon } from "../../shared/icons";
import { usePersistedState } from "../desktop/storage";
import { formatElapsed } from "../desktop/panes/tasksModel";
import { orderWorkflows, workflowState, workflowTotals, type WorkflowView } from "../workflowModel";
import { StageStrip, useTicker, WORKFLOW_STATE_LABEL, WorkflowProgress, workflowTitle, type WorkflowAgentActions } from "./WorkflowProgress";

const FINISHED_VISIBLE = 3;
const MAX_CLEARED = 2000;
const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

function StateIcon({ state }: { state: ReturnType<typeof workflowState> }) {
  if (state === "running") return <span className="status-spinner" aria-hidden="true" />;
  if (state === "completed") return <Icon name="check" size={13} className="wf-ok" />;
  if (state === "failed") return <Icon name="close" size={13} className="wf-fail" />;
  return <Icon name="stop" size={11} className="wf-wait" />;
}

interface WorkflowRowProps {
  view: WorkflowView; now: number; open: boolean; onToggle(callId: string, open: boolean): void; onStop?(callId: string): void; actions: WorkflowAgentActions;
}

// A row shows the snapshot, the running flag and the call's id and status, nothing else of the block. The block object is
// replaced on every event of the workflow's agents while its snapshot (cached by text) stays the same object.
const sameRow = (a: WorkflowRowProps, b: WorkflowRowProps) =>
  a.view.snapshot === b.view.snapshot && a.view.running === b.view.running && a.view.block.callId === b.view.block.callId && a.view.block.status === b.view.block.status
  && a.now === b.now && a.open === b.open && a.onToggle === b.onToggle && a.onStop === b.onStop && a.actions === b.actions;

const WorkflowRow = React.memo(function WorkflowRow({ view, now, open, onToggle, onStop, actions }: WorkflowRowProps) {
  const { snapshot, block } = view;
  const state = workflowState(view);
  const stages = React.useMemo(() => snapshot ? workflowStages(snapshot) : [], [snapshot]);
  const doneStages = stages.filter(stage => stage.status === "done").length;
  const active = stages.find(stage => stage.status === "running");
  const runningAgents = snapshot?.agents.filter(agent => agent.state === "running").length ?? 0;
  const elapsed = snapshot ? formatElapsed((snapshot.endedAt ?? now) - snapshot.startedAt) : "";
  const name = workflowTitle(view);
  return (
    <li className={`wfd-item is-${state}`}>
      <div className="wfd-head">
        <button type="button" className="wfd-toggle" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${name}`} onClick={() => onToggle(block.callId, open)}>
          <Icon name={open ? "chevD" : "chevR"} size={10} />
          <StateIcon state={state} />
          <span className="wfd-name dk-ellipsis" title={snapshot?.description ?? name}>{name}</span>
        </button>
        <span className="wfd-meta">{stages.length ? `${doneStages}/${stages.length}` : ""}</span>
        <span className="wf-time">{elapsed}</span>
        {state === "running" && onStop && <button type="button" className="dk-stop" title="Stop this workflow" aria-label={`Stop ${name}`} onClick={() => onStop(block.callId)}><Icon name="stop" size={11} /></button>}
      </div>
      {snapshot && <StageStrip stages={stages} />}
      {snapshot && !open && (
        <div className="wfd-sub dk-ellipsis">
          {state === "running"
            ? `${active?.title ?? snapshot.current ?? "Starting"}${runningAgents ? ` · ${runningAgents} agent${runningAgents === 1 ? "" : "s"} running` : ""}`
            : snapshot.error ?? `${WORKFLOW_STATE_LABEL[state]} · ${snapshot.agents.length} agent${snapshot.agents.length === 1 ? "" : "s"}`}
        </div>
      )}
      {open && snapshot && <WorkflowProgress snapshot={snapshot} running={view.running} callId={block.callId} compact actions={actions} />}
      {!snapshot && <div className="wfd-sub">{view.running ? "Starting…" : "No progress recorded."}</div>}
    </li>
  );
}, sameRow);

/** All workflows of the conversation, running ones first; finished ones collapse to the latest few. */
export function WorkflowDock({ views, onStop, actions }: { views: readonly WorkflowView[]; onStop?(callId: string): void; actions: WorkflowAgentActions }) {
  const ordered = React.useMemo(() => orderWorkflows(views), [views]);
  const [opened, setOpened] = React.useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(new Set());
  // Persisted: the dock unmounts when its rail section is collapsed, and cleared workflows must not come back.
  const [clearedIds, setClearedIds] = usePersistedState<string[]>("workflowsCleared", [], isIdList);
  const cleared = React.useMemo(() => new Set(clearedIds), [clearedIds]);
  const [showAll, setShowAll] = React.useState(false);
  const visible = React.useMemo(() => ordered.filter(view => view.running || !cleared.has(view.block.callId)), [ordered, cleared]);
  // Cleared workflows leave the counts too.
  const totals = React.useMemo(() => workflowTotals(visible), [visible]);
  const now = useTicker(totals.running > 0);
  const finished = visible.filter(view => !view.running);
  const shown = showAll ? visible : visible.filter(view => view.running || finished.indexOf(view) < FINISHED_VISIBLE);
  const single = visible.length === 1;
  // A lone workflow shows its stages open; with several, rows stay compact until expanded.
  const isOpen = (view: WorkflowView) => opened.has(view.block.callId) || single && !closed.has(view.block.callId);
  const toggle = React.useCallback((id: string, wasOpen: boolean) => {
    const next = !wasOpen;
    setOpened(prev => { const set = new Set(prev); if (next) set.add(id); else set.delete(id); return set; });
    setClosed(prev => { const set = new Set(prev); if (next) set.delete(id); else set.add(id); return set; });
  }, []);
  return (
    <div className="wfd">
      {totals.running > 0 || totals.agentsOk + totals.agentsFailed > 0 ? (
        <div className="wfd-totals" aria-label="Workflow totals">
          <span className="wfd-totals-label">Agents</span>
          <span title="Agents running now">{totals.agentsRunning} running</span>
          <span title="Agents finished" className="wf-ok">{totals.agentsOk} done</span>
          {totals.agentsFailed > 0 && <span title="Agents failed" className="wf-fail">{totals.agentsFailed} failed</span>}
          {finished.length > 0 && <button type="button" className="wfd-clear" onClick={() => setClearedIds(prev => [...new Set([...prev, ...finished.map(view => view.block.callId)])].slice(-MAX_CLEARED))}>Clear finished</button>}
        </div>
      ) : null}
      <ul className="wfd-list">
        {shown.map(view => <WorkflowRow key={view.block.callId} view={view} now={now} open={isOpen(view)} onToggle={toggle} onStop={onStop} actions={actions} />)}
      </ul>
      {!showAll && visible.length > shown.length && <button type="button" className="wfd-more" onClick={() => setShowAll(true)}>Show {visible.length - shown.length} more</button>}
    </div>
  );
}
