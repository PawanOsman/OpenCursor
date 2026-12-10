/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Background tasks pane: the commands and subagents of the active conversation,
// derived from its transcript. Stop reuses the existing cancel message; a
// subagent's transcript opens in the chat.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { PaneHeader } from "../dock/PaneHeader";
import { useDesktopSession } from "../sessionContext";
import { PANE_META } from "../shell/paneMeta";
import { usePersistedState } from "../storage";
import type { PaneProps } from "../types";
import { deriveTasks, formatElapsed, groupTasks, TASK_KIND_LABEL, TASK_STATUS_LABEL, type TaskItem } from "./tasksModel";

type Cleared = Record<string, string[]>;
const MAX_CONVERSATIONS = 50;
const MAX_IDS = 2000;
const isCleared = (value: unknown): value is Cleared =>
  !!value && typeof value === "object" && !Array.isArray(value)
  && Object.values(value as Record<string, unknown>).every(ids => Array.isArray(ids) && ids.every(id => typeof id === "string"));

function TaskRow({ task, now, onStop, onOpen, onResume }: { task: TaskItem; now: number; onStop(callId: string): void; onOpen(callId: string): void; onResume?(callId: string, agentId?: string): void }) {
  const [open, setOpen] = React.useState(false);
  const running = task.status === "running";
  const elapsed = running && task.startedAt ? formatElapsed(now - task.startedAt) : "";
  const detailId = React.useId();
  return (
    <li className="dk-task" data-status={task.status} data-depth={task.depth || undefined}>
      <div className="dk-task-main">
        <span className="dk-task-status" role="img" aria-label={TASK_STATUS_LABEL[task.status]} title={TASK_STATUS_LABEL[task.status]}>
          {running ? <span className="status-spinner" /> : <Icon name={task.status === "completed" ? "check" : task.status === "cancelled" ? "stop" : "close"} size={12} />}
        </span>
        <Icon name={task.kind === "subagent" ? "task" : "terminal"} size={14} />
        <button type="button" className="dk-task-title dk-ellipsis" title={task.title} aria-expanded={task.detail ? open : undefined} aria-controls={task.detail ? detailId : undefined}
          disabled={!task.detail} onClick={() => setOpen(value => !value)}>{task.title}</button>
        {elapsed && <span className="dk-muted dk-time" aria-label={`Running for ${elapsed}`}>{elapsed}</span>}
        {task.hasTranscript && <button type="button" className="dk-chip" onClick={() => onOpen(task.callId)}>View transcript</button>}
        {task.resumeId && onResume && <button type="button" className="dk-chip dk-chip-btn" aria-label={`Resume ${task.title}`} onClick={() => onResume(task.callId, task.resumeId)}>Resume</button>}
        {task.canStop && <button type="button" className="dk-stop" title="Stop" aria-label={`Stop ${task.title}`} onClick={() => onStop(task.callId)}><Icon name="stop" size={11} /></button>}
      </div>
      <div className="dk-task-meta dk-muted">
        {TASK_KIND_LABEL[task.kind]}{!running && <> &middot; {TASK_STATUS_LABEL[task.status]}</>}{task.parentTitle && <> &middot; in {task.parentTitle}</>}
      </div>
      {open && task.detail && <pre id={detailId} className="dk-task-detail">{task.detail}</pre>}
    </li>
  );
}

export function TasksPane({ expanded, onExpand, onClose }: PaneProps) {
  const { turns, conversationId, running: live, liveJobs, actions } = useDesktopSession();
  const [cleared, setCleared] = usePersistedState<Cleared>("tasks", {}, isCleared);
  const [finishedOpen, setFinishedOpen] = React.useState(true);
  const conversationKey = conversationId ?? "new";
  const clearedSet = React.useMemo(() => new Set(cleared[conversationKey] ?? []), [cleared, conversationKey]);
  const tasks = React.useMemo(() => deriveTasks(turns, live, liveJobs), [turns, live, liveJobs]);
  const { running, finished } = React.useMemo(() => groupTasks(tasks, clearedSet), [tasks, clearedSet]);

  const [now, setNow] = React.useState(() => Date.now());
  const hasRunning = running.length > 0;
  React.useEffect(() => {
    if (!hasRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  const clearFinished = () => setCleared(prev => {
    const next: Cleared = { ...prev };
    const ids = [...new Set([...(next[conversationKey] ?? []), ...[...finished].reverse().map(task => task.callId)])].slice(-MAX_IDS);
    delete next[conversationKey];
    next[conversationKey] = ids; // re-insert last so the oldest conversations are evicted first
    const keys = Object.keys(next);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_CONVERSATIONS))) delete next[key];
    return next;
  });

  const empty = running.length === 0 && finished.length === 0;
  return (
    <section className="dk-pane" data-pane="tasks" aria-label={PANE_META.tasks.label}>
      <PaneHeader title={PANE_META.tasks.label} icon="task" expanded={expanded} onExpand={onExpand} onClose={onClose}
        actions={<button type="button" className="dk-chip" disabled={finished.length === 0} onClick={clearFinished}>Clear finished</button>} />
      <div className="dk-pane-body">
        <div className="dk-tasks">
          {empty && <div className="dk-empty">No background tasks. Commands and subagents the agent starts will show up here.</div>}
          {running.length > 0 && (
            <section aria-label="Running tasks">
              <h3 className="dk-tasks-title">Running <span className="dk-muted">({running.length})</span></h3>
              <ul className="dk-tasks-list">
                {running.map(task => <TaskRow key={task.callId} task={task} now={now} onStop={actions.stopTask} onOpen={actions.openSubagent} onResume={actions.resumeSubagent} />)}
              </ul>
            </section>
          )}
          {finished.length > 0 && (
            <section aria-label="Finished tasks">
              <h3 className="dk-tasks-title">
                <button type="button" className="dk-tasks-toggle" aria-expanded={finishedOpen} onClick={() => setFinishedOpen(value => !value)}>
                  <Icon name={finishedOpen ? "chevD" : "chevR"} size={11} /> Finished <span className="dk-muted">({finished.length})</span>
                </button>
              </h3>
              {finishedOpen && <ul className="dk-tasks-list">
                {finished.map(task => <TaskRow key={task.callId} task={task} now={now} onStop={actions.stopTask} onOpen={actions.openSubagent} onResume={actions.resumeSubagent} />)}
              </ul>}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
