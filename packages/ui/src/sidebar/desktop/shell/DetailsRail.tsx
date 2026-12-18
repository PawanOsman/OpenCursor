/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Session details column between the chat and the pane dock: Environment, Context, Background tasks and Changes cards.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import type { DesktopEnvironment, DesktopSessionData, DockController } from "../types";
import { deriveTasks, formatElapsed } from "../panes/tasksModel";
import { acquireOverlay } from "../overlay";
import { folderName } from "./shellUtils";
import { workflowsOf, workflowTotals } from "../../workflowModel";
import { WorkflowDock } from "../../components/WorkflowDock";

/** Running subagents and commands of the conversation, plus detached commands that outlive the run that started them. */
function BackgroundCard({ session, controller }: { session: DesktopSessionData; controller: DockController }) {
  const { turns, running: live, liveJobs, background = [], actions } = session;
  // One scan of the transcript for both lists (and it is shared with the title row and the Tasks pane, see tasksModel).
  const { tasks, interrupted } = React.useMemo(() => {
    const top = deriveTasks(turns, live, liveJobs).filter(task => task.depth === 0);
    return { tasks: top.filter(task => task.status === "running"), interrupted: top.filter(task => task.status === "interrupted") };
  }, [turns, live, liveJobs]);
  // De-duplicate by job id: two different jobs may run the same command line.
  const known = new Set(tasks.map(task => task.jobId).filter((id): id is string => !!id));
  const detached = background.filter(job => !known.has(job.id));
  const count = tasks.length + detached.length;
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!count) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [count]);
  const elapsed = (from?: number) => from ? formatElapsed(now - from) : "";
  return (
    <Card title="Background tasks" aside={count > 0 ? <button className="dk-chip dk-chip-btn" onClick={() => controller.open("tasks")}>{count} running</button> : undefined}>
      {count === 0 && !interrupted.length ? <div className="dk-muted">No background tasks.</div> : <>
        {tasks.map(task => (
          <div className="dk-row" key={task.callId}>
            <span className="status-spinner" /><Icon name={task.kind === "subagent" ? "task" : "terminal"} size={14} />
            {task.hasTranscript
              ? <button type="button" className="dk-task-title dk-ellipsis" title={task.title} onClick={() => actions.openSubagent(task.callId)}>{task.title}</button>
              : <span className="dk-ellipsis" title={task.title}>{task.title}</span>}
            <span className="dk-muted dk-time">{elapsed(task.startedAt)}</span>
            {task.canStop && <button type="button" className="dk-stop" title="Stop" aria-label={`Stop ${task.title}`} onClick={() => actions.stopTask(task.callId)}><Icon name="stop" size={11} /></button>}
          </div>
        ))}
        {interrupted.map(task => (
          <div className="dk-row" key={task.callId}>
            <Icon name="task" size={14} />
            <button type="button" className="dk-task-title dk-ellipsis" title={task.title} onClick={() => actions.openSubagent(task.callId)}>{task.title}</button>
            <span className="dk-muted dk-time">Interrupted (app restarted)</span>
            {actions.resumeSubagent && <button type="button" className="dk-chip dk-chip-btn" aria-label={`Resume ${task.title}`} onClick={() => actions.resumeSubagent!(task.callId, task.resumeId)}>Resume</button>}
          </div>
        ))}
        {detached.map(job => (
          <div className="dk-row" key={job.id}>
            <span className="status-spinner" /><Icon name="terminal" size={14} />
            <span className="dk-ellipsis" title={job.command}>{job.title || job.command}</span>
            <span className="dk-muted dk-time">{elapsed(job.startedAt)}</span>
            {actions.stopBackground && <button type="button" className="dk-stop" title="Stop" aria-label={`Stop ${job.title || job.command}`} onClick={() => actions.stopBackground!(job.id)}><Icon name="stop" size={11} /></button>}
          </div>
        ))}
      </>}
    </Card>
  );
}

/** Every Ultracode workflow of the conversation, several at once. Absent until a workflow ran. */
function WorkflowsCard({ session }: { session: DesktopSessionData }) {
  const views = React.useMemo(() => workflowsOf(session.turns), [session.turns]);
  const { actions } = session;
  // Stable, so the memoised workflow rows only render when their own snapshot changes.
  const agentActions = React.useMemo(() => ({ onOpenAgent: actions.openSubagent, onStopAgent: actions.stopTask }), [actions]);
  if (!views.length) return null;
  const running = workflowTotals(views).running;
  return (
    <Card title={views.length > 1 ? "Workflows" : "Workflow"} aside={running > 0 ? <span className="dk-chip">{running} running</span> : undefined}>
      <WorkflowDock views={views} onStop={actions.stopTask}
        actions={agentActions} />
    </Card>
  );
}

function Card({ title, aside, children, defaultOpen = true }: { title: string; aside?: React.ReactNode; children?: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <section className="dk-card">
      <div className="dk-card-head">
        <button className="dk-card-title" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {title} <Icon name={open ? "chevD" : "chevR"} size={11} />
        </button>
        {aside}
      </div>
      {open && children && <div className="dk-card-body">{children}</div>}
    </section>
  );
}

export const DETAILS_MIN = 220;
export const DETAILS_MAX = 520;
export const DETAILS_DEFAULT = 272;
export const clampDetailsWidth = (width: number) => Math.min(DETAILS_MAX, Math.max(DETAILS_MIN, Math.round(Number.isFinite(width) ? width : DETAILS_DEFAULT)));

/** Drag/keyboard handle on the details column's left edge: dragging left widens it. */
export function DetailsResizer({ width, onWidth }: { width: number; onWidth(width: number): void }) {
  const drag = React.useRef<{ x: number; width: number; release: () => void }>(null);
  const end = () => { drag.current?.release(); drag.current = null; };
  React.useEffect(() => end, []);
  return (
    <div className="dk-resize dk-resize-details" role="separator" aria-orientation="vertical" aria-label="Resize session details" aria-valuenow={width} aria-valuemin={DETAILS_MIN} aria-valuemax={DETAILS_MAX} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width, release: acquireOverlay() };
      }}
      onPointerMove={event => { if (drag.current) onWidth(clampDetailsWidth(drag.current.width - (event.clientX - drag.current.x))); }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDoubleClick={() => onWidth(DETAILS_DEFAULT)}
      onKeyDown={event => {
        if (event.key === "ArrowLeft") { event.preventDefault(); onWidth(clampDetailsWidth(width + 16)); }
        else if (event.key === "ArrowRight") { event.preventDefault(); onWidth(clampDetailsWidth(width - 16)); }
      }} />
  );
}

export function DetailsRail({ environment, session, controller, onChooseFolder }: {
  environment: DesktopEnvironment;
  session: DesktopSessionData;
  controller: DockController;
  onChooseFolder(): void;
}) {
  const { usedTokens, contextTotal, pendingChanges } = session;
  const pct = contextTotal > 0 ? Math.min(100, Math.round((usedTokens / contextTotal) * 100)) : 0;
  const added = pendingChanges.reduce((n, c) => n + (c.added ?? 0), 0);
  const removed = pendingChanges.reduce((n, c) => n + (c.removed ?? 0), 0);
  const path = session.root ?? environment.workspace;
  const platform = environment.platform === "win32" ? "Windows" : environment.platform === "darwin" ? "macOS" : environment.platform === "linux" ? "Linux" : environment.platform;
  return (
    <aside className="dk-details" aria-label="Session details">
      <Card title="Environment">
        <div className="dk-row"><Icon name="laptop" size={14} /><span className="dk-ellipsis">{platform ?? "This computer"}</span>
          <span className={"dk-chip" + (environment.elevated ? " elevated" : "")}>{environment.elevated ? "Admin" : "User"}</span>
        </div>
        <button className="dk-row dk-row-btn" title={path ?? "No folder open. Click to open one."} onClick={() => path ? controller.open("files") : onChooseFolder()}>
          <Icon name="folder" size={14} /><span className="dk-ellipsis">{folderName(path) ?? "No folder"}</span>
        </button>
        {environment.branch && <div className="dk-row"><Icon name="gitBranch" size={14} /><span className="dk-ellipsis">{environment.branch}</span></div>}
      </Card>
      <Card title="Context" aside={<span className="dk-meter" aria-label={`${pct}% of the context window used`}><span>{pct}%</span><span className="dk-bar"><span style={{ width: `${pct}%` }} /></span></span>}>
        <div className="dk-muted">{Math.round(usedTokens / 100) / 10}k of {Math.round(contextTotal / 1000)}k tokens</div>
      </Card>
      <WorkflowsCard session={session} />
      <BackgroundCard session={session} controller={controller} />
      <Card title="Changes">
        {pendingChanges.length === 0
          ? <div className="dk-muted">No pending changes.</div>
          : <div className="dk-row"><Icon name="fileCode" size={14} /><span className="rv-add">+{added}</span><span className="rv-del">-{removed}</span>
            <span className="dk-row-actions"><button className="dk-chip dk-chip-btn" onClick={() => controller.open("changes")}>Review</button></span></div>}
      </Card>
    </aside>
  );
}
