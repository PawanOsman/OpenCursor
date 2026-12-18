/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Ultracode workflow progress: every stage of the script with its agents and counts. One component serves the chat
// card (the Workflow tool call) and the session details rail (compact, several workflows at once).
import * as React from "react";
import { workflowStages, type WorkflowSnapshot, type WorkflowStageRow, type WorkflowSnapshotAgent } from "@opencursor/core/shared/workflowSnapshot";
import { Icon } from "../../shared/icons";
import { formatElapsed } from "../desktop/panes/tasksModel";
import { workflowAgentCallId, workflowState, workflowViewOf, type WorkflowView } from "../workflowModel";
import type { ToolBlock } from "../types";

export function useTicker(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const STAGE_LABEL: Record<WorkflowStageRow["status"], string> = { pending: "Waiting", running: "Running", done: "Done", failed: "Failed" };

function StageIcon({ status }: { status: WorkflowStageRow["status"] }) {
  if (status === "running") return <span className="status-spinner" aria-hidden="true" />;
  if (status === "done") return <Icon name="check" size={13} className="wf-ok" />;
  if (status === "failed") return <Icon name="close" size={13} className="wf-fail" />;
  return <Icon name="circle" size={12} className="wf-wait" />;
}

/** One segment per stage, coloured by status: the whole workflow at a glance. */
export function StageStrip({ stages }: { stages: WorkflowStageRow[] }) {
  return (
    <span className="wf-strip" role="img" aria-label={stages.map(stage => `${stage.title}: ${STAGE_LABEL[stage.status]}`).join(", ")}>
      {stages.map(stage => {
        const finished = stage.ok + stage.failed;
        const fill = stage.status === "done" || stage.status === "failed" ? 100 : stage.total ? Math.round((finished / stage.total) * 100) : 0;
        return (
          <span key={stage.title} className={`wf-seg is-${stage.status}`} title={`${stage.title}: ${stage.total ? `${finished}/${stage.total}` : STAGE_LABEL[stage.status]}`}>
            <span style={{ width: `${fill}%` }} />
          </span>
        );
      })}
    </span>
  );
}

export interface WorkflowAgentActions {
  /** Opens the transcript of a workflow agent. */
  onOpenAgent?(callId: string): void;
  onStopAgent?(callId: string): void;
}

function AgentRow({ agent, now, callId, actions }: { agent: WorkflowSnapshotAgent; now: number; callId: string; actions: WorkflowAgentActions }) {
  const elapsed = formatElapsed((agent.endedAt ?? now) - agent.startedAt);
  const id = workflowAgentCallId(callId, agent.id);
  return (
    <li className={`wf-agent is-${agent.state}`} title={agent.note ?? agent.label}>
      {agent.state === "running" ? <span className="status-spinner" aria-hidden="true" />
        : agent.state === "ok" ? <Icon name="check" size={11} className="wf-ok" /> : <Icon name="close" size={11} className="wf-fail" />}
      {actions.onOpenAgent
        ? <button type="button" className="wf-agent-label wf-link" onClick={() => actions.onOpenAgent!(id)}>{agent.label}</button>
        : <span className="wf-agent-label">{agent.label}</span>}
      <span className="wf-time">{elapsed}</span>
      {agent.state === "running" && actions.onStopAgent && (
        <button type="button" className="dk-stop wf-stop" title="Stop this agent" aria-label={`Stop ${agent.label}`} onClick={() => actions.onStopAgent!(id)}><Icon name="stop" size={10} /></button>
      )}
    </li>
  );
}

const NO_ACTIONS: WorkflowAgentActions = {};

/**
 * Stages in order; the agents of a stage show while it runs or failed, and for finished runs on request.
 * Memoised: the same snapshot text parses to the same object, so events that leave the snapshot alone do not render it again.
 */
export const WorkflowProgress = React.memo(function WorkflowProgress({ snapshot, running, callId = "", compact = false, actions = NO_ACTIONS }: {
  snapshot: WorkflowSnapshot; running: boolean; callId?: string; compact?: boolean; actions?: WorkflowAgentActions;
}) {
  const now = useTicker(running);
  const stages = React.useMemo(() => workflowStages(snapshot), [snapshot]);
  const [openStage, setOpenStage] = React.useState<string | null>(null);
  // An agent started outside every declared stage (before the first phase() call, or under a name the plan does not list) would otherwise never show.
  const titles = new Set(snapshot.phases);
  const orphans = snapshot.phases.length ? snapshot.agents.filter(agent => !titles.has(agent.phase ?? "")) : [];
  const done = stages.filter(stage => stage.status === "done").length;
  // A stage the run never reached is not waiting once the run is over.
  const label = (status: WorkflowStageRow["status"]) => status === "pending" && snapshot.endedAt !== undefined ? "Not run" : STAGE_LABEL[status];
  const elapsed = formatElapsed((snapshot.endedAt ?? now) - snapshot.startedAt);
  return (
    <div className={`wf${compact ? " is-compact" : ""}`}>
      {!compact && (
        <div className="wf-summary">
          <span>{done} of {stages.length} stage{stages.length === 1 ? "" : "s"}</span>
          <span className="wf-time">{elapsed}</span>
        </div>
      )}
      <ol className="wf-stages">
        {stages.map(stage => {
          const agents = snapshot.agents.filter(agent => (agent.phase ?? "") === (stage.title === snapshot.name && !snapshot.phases.length ? "" : stage.title));
          const expanded = agents.length > 0 && (stage.status === "running" || stage.status === "failed" || openStage === stage.title);
          const finished = stage.ok + stage.failed;
          return (
            <li key={stage.title} className={`wf-stage is-${stage.status}`}>
              <button type="button" className="wf-stage-head" aria-expanded={expanded} disabled={!agents.length}
                onClick={() => setOpenStage(value => value === stage.title ? null : stage.title)}>
                <StageIcon status={stage.status} />
                <span className="wf-stage-title">{stage.title}</span>
                <span className="wf-stage-count">{stage.total ? `${finished}/${stage.total}` : label(stage.status)}</span>
              </button>
              {stage.total > 0 && (
                <span className="wf-bar" aria-hidden="true"><span style={{ width: `${Math.round((finished / stage.total) * 100)}%` }} className={stage.failed ? "has-failed" : undefined} /></span>
              )}
              {expanded && <ul className="wf-agents">{agents.map(agent => <AgentRow key={agent.id} agent={agent} now={now} callId={callId} actions={actions} />)}</ul>}
            </li>
          );
        })}
      </ol>
      {orphans.length > 0 && <ul className="wf-agents wf-orphans">{orphans.map(agent => <AgentRow key={agent.id} agent={agent} now={now} callId={callId} actions={actions} />)}</ul>}
      {snapshot.error && <div className="wf-error">{snapshot.error}</div>}
      {snapshot.log.length > 0 && running && <div className="wf-log" title={snapshot.log[snapshot.log.length - 1]}>{snapshot.log[snapshot.log.length - 1]}</div>}
    </div>
  );
});

const STATE_LABEL = { running: "Running", completed: "Done", failed: "Failed", cancelled: "Stopped" } as const;

/** Heading text of a workflow: its name and how it ended. */
export function workflowTitle(view: WorkflowView): string {
  const { snapshot } = view;
  if (!snapshot) return "Workflow";
  const state = workflowState(view);
  return state === "failed" ? `${snapshot.name} (failed)` : state === "cancelled" ? `${snapshot.name} (stopped)` : snapshot.name;
}

export { STATE_LABEL as WORKFLOW_STATE_LABEL };

/** The Workflow tool call in the chat: the plan and its progress instead of a bare "Running...". */
export function WorkflowCard({ block, actions = NO_ACTIONS }: { block: ToolBlock; actions?: WorkflowAgentActions }) {
  // Keyed on what the view is made of, not on the block: the block is replaced on every event of the workflow's agents
  // (their transcripts live on it), while the card only shows the snapshot in its result, its status and its id.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const view = React.useMemo(() => workflowViewOf(block), [block.result, block.status, block.callId]);
  const [open, setOpen] = React.useState(true);
  const stages = React.useMemo(() => view.snapshot ? workflowStages(view.snapshot) : [], [view.snapshot]);
  return (
    <div className={`wf-card${view.running ? " is-running" : ""}`}>
      <button type="button" className="wf-card-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Icon name={open ? "chevD" : "chevR"} size={11} />
        <Icon name="task" size={14} />
        <span className="wf-card-title">Workflow</span>
        <span className="wf-card-name">{view.snapshot ? workflowTitle(view) : ""}</span>
        {view.snapshot && !open && <StageStrip stages={stages} />}
        {view.running && <span className="status-spinner" aria-hidden="true" />}
      </button>
      {open && (view.snapshot
        ? <>
          <StageStrip stages={stages} />
          <WorkflowProgress snapshot={view.snapshot} running={view.running} callId={block.callId} actions={actions} />
        </>
        : <div className="wf-plain">{view.running ? "Starting workflow…" : (block.result ?? "").split("\n")[0]}</div>)}
    </div>
  );
}
