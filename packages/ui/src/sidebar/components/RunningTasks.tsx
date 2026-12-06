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
import { TextSwap } from "../../shared/TextTransitions";
import { AnimatedDisclosure } from "../../shared/AnimatedDisclosure";
import { TASK_KIND_LABEL, type TaskItem } from "../desktop/panes/tasksModel";
import type { BackgroundJob, OutMessage } from "../types";

export interface BackgroundOutput { convId: string; id: string; text: string; done: boolean }

interface Props {
  convId: string | null | undefined;
  jobs: readonly BackgroundJob[];
  tasks: readonly TaskItem[];
  output: BackgroundOutput | null;
  post(message: OutMessage): void;
  onOpenSubagent(callId: string): void;
}

/** Everything still running for this conversation, collapsed to a count like the changed-files bar and expandable to its rows. */
export function RunningTasks({ convId, jobs, tasks, output, post, onOpenSubagent }: Props) {
  const [open, setOpen] = React.useState(false);
  const [watching, setWatching] = React.useState<string | null>(null);
  const detailsId = React.useId();
  const total = jobs.length + tasks.length;
  // Ask the host for a command's output only while it is shown; a command that is gone closes its own view.
  const shown = watching && jobs.some((job) => job.id === watching) ? watching : null;
  React.useEffect(() => {
    if (!open || !shown || !convId) return;
    post({ type: "watchBackground", convId, id: shown });
    return () => post({ type: "unwatchBackground" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown, convId]);
  const text = output && output.id === shown && output.convId === convId ? output.text : "";
  const log = React.useRef<HTMLPreElement>(null);
  React.useEffect(() => { const el = log.current; if (el) el.scrollTop = el.scrollHeight; }, [text, shown]);
  if (total === 0) return null;

  const label = `${total} task${total === 1 ? "" : "s"} running`;
  return (
    <div className="review-bar tasks-bar">
      <div className="review-head" onClick={() => setOpen((value) => !value)}>
        <div className="review-title" role="button" tabIndex={0} aria-label="Running tasks" aria-expanded={open} aria-controls={detailsId}
          onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpen((value) => !value); } }}>
          <span className="spinner tasks-spinner" aria-hidden="true" />
          <TextSwap text={label} />
        </div>
      </div>
      <AnimatedDisclosure open={open}>
        <div className="review-details" id={detailsId}>
          <div className="review-list tasks-list" role="list">
            {tasks.map((task) => (
              <div className="tasks-item" role="listitem" key={task.callId}>
                <div className="tasks-row">
                  <span className="spinner" aria-hidden="true" />
                  {task.kind === "subagent"
                    ? <button type="button" className="tasks-title tasks-link" title="Open this subagent" onClick={() => onOpenSubagent(task.callId)}>{task.title}</button>
                    : <span className="tasks-title" title={task.detail || task.title}>{task.title}</span>}
                  <span className="background-label">{TASK_KIND_LABEL[task.kind]}</span>
                  {task.canStop && <button type="button" className="q-btn" title="Stop" aria-label={`Stop ${task.title}`}
                    onClick={() => post({ type: "cancelSubagent", callId: task.callId, reason: "user" })}><Icon name="stop" size={12} /></button>}
                </div>
              </div>
            ))}
            {jobs.map((job) => (
              <div className="tasks-item" role="listitem" key={job.id}>
                <div className="tasks-row">
                  <span className="spinner" aria-hidden="true" />
                  <span className="tasks-title" title={job.command}>{job.title}</span>
                  <span className="background-label">Background command</span>
                  <button type="button" className="q-btn" aria-pressed={shown === job.id} title="Show live output" aria-label={`Output of ${job.title}`}
                    onClick={() => setWatching(shown === job.id ? null : job.id)}><Icon name="terminal" size={12} /></button>
                  <button type="button" className="q-btn" title="Stop this command" aria-label={`Stop background command: ${job.title}`}
                    onClick={() => post({ type: "stopBackground", convId: convId ?? undefined, id: job.id })}><Icon name="stop" size={12} /></button>
                </div>
                {shown === job.id && <pre className="tasks-output" ref={log} aria-label={`Output of ${job.title}`}>{text || "Waiting for output…"}</pre>}
              </div>
            ))}
          </div>
        </div>
      </AnimatedDisclosure>
    </div>
  );
}
