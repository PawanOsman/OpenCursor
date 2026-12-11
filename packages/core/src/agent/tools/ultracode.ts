/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { defineTool } from "./types";
import { checkWorkflowSyntax, parseWorkflowScript, runWorkflowScript, type WorkflowEvent } from "../ultracode/runtime";
import { encodeWorkflowSnapshot, type WorkflowSnapshot } from "../../shared/workflowSnapshot";

/** Longest result text returned to the model. */
export const WORKFLOW_RESULT_CAP = 12000;
/** Log lines kept in the snapshot. */
const LOG_LINES = 12;

/** A review stage needs a stage that acts on what it finds, or the agent ends up fixing outside the workflow. */
export function missingFixStage(meta: { [key: string]: unknown }, body: string): string | undefined {
  const titles: string[] = [];
  for (const item of Array.isArray(meta.phases) ? meta.phases : []) titles.push(typeof item === "string" ? item : typeof (item as { title?: unknown })?.title === "string" ? (item as { title: string }).title : "");
  for (const match of body.matchAll(/\bphase\(\s*(['"`])([^'"`]*)\1/g)) titles.push(match[2]);
  const reviewing = titles.some(title => /review|audit|verify|critique|skeptic/i.test(title));
  const fixing = titles.some(title => /fix|recover|heal|repair|remediat/i.test(title));
  if (!reviewing || fixing) return undefined;
  return "this workflow reviews but has no fix stage. Add phase('Fix') (declare it in meta.phases) that runs a fixer agent on the confirmed findings and then re-checks them (repeat up to 3 rounds), skipped only when the review found nothing. A review that cannot lead to a fix is not allowed.";
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}... [${text.length - max} more characters]` : text);

/**
 * Workflow: start an Ultracode orchestration script in the background. The call returns at once; the script keeps running
 * (also after the agent's run ends) and its report resumes the agent. Progress snapshots stream onto the Workflow card;
 * the workflow's agents have no cards of their own (their call ids derive from this call's id).
 */
// Mutating: its agents write files, so the loop must serialize it against every other call and refresh the file view after it.
/** What a stopped or failed workflow leaves behind, so `resume` can run it again without repeating the agents that already finished. */
const resumable = new Map<string, { script: string; args: unknown; description: string; cache: Record<string, string> }>();
const RESUMABLE_MAX = 30;

export const workflowTool = defineTool("Workflow", true, async (input, signal, callId, ctx) => {
  const run = ctx?.runWorkflow;
  if (ctx?.ultracodeActive && !ctx.ultracodeActive()) return { output: "error: Ultracode is off for this chat, so workflows cannot run. Do the work yourself or with Task; tell the user to turn Ultracode on if they want a workflow.", outcome: { status: "failed" } };
  if (!run) return { output: "error: workflows are not available in this run (Ultracode is off, or this is a subagent)", outcome: { status: "failed" } };
  let script = typeof input?.script === "string" ? input.script : "";
  let args: unknown = input?.args;
  let description = typeof input?.description === "string" ? input.description : "";
  let previous: Record<string, string> = {};
  const resumeId = typeof input?.resume === "string" ? input.resume.trim() : "";
  if (resumeId) {
    const saved = resumable.get(resumeId);
    if (!saved) return { output: `error: workflow ${resumeId} cannot be resumed (it is unknown, finished, or the app restarted). Launch it again with its script.`, outcome: { status: "failed" } };
    script = saved.script; args = saved.args; description = description || saved.description; previous = saved.cache;
    resumable.delete(resumeId); // the new run keeps its own record if it stops again
  }
  if (!script.trim()) return { output: "error: script must be a non-empty string", outcome: { status: "failed" } };
  const base = callId || "workflow";
  // The card shows the plan before the first agent starts and every change after it: one full snapshot per update.
  const snapshot: WorkflowSnapshot = { v: 1, rev: 0, name: description.trim() ? description.trim().slice(0, 120) : "Workflow", phases: [], agents: [], log: [], startedAt: Date.now() };
  const addPhase = (title: string | undefined) => { if (title && !snapshot.phases.includes(title)) snapshot.phases.push(title); };
  const stamp = () => { snapshot.rev = (snapshot.rev ?? 0) + 1; return encodeWorkflowSnapshot(snapshot); };
  const push = () => { if (callId) ctx?.emitToolProgress?.(callId, stamp()); };
  const note = (line: string) => { snapshot.log.push(line.slice(0, 300)); if (snapshot.log.length > LOG_LINES) snapshot.log.splice(0, snapshot.log.length - LOG_LINES); };
  const apply = (event: WorkflowEvent) => {
    switch (event.type) {
      case "start": {
        snapshot.name = event.meta.name || snapshot.name;
        snapshot.description = event.meta.description;
        const declared = Array.isArray(event.meta.phases) ? event.meta.phases : [];
        for (const item of declared) addPhase(typeof item === "string" ? item : typeof (item as { title?: unknown })?.title === "string" ? (item as { title: string }).title : undefined);
        break;
      }
      case "phase": addPhase(event.title); snapshot.current = event.title; break;
      case "log": note(event.message); break;
      case "agent-start": addPhase(event.phase); snapshot.agents.push({ id: event.id, label: event.label, phase: event.phase, state: "running", startedAt: Date.now() }); break;
      case "agent-end": {
        const agent = snapshot.agents.find(item => item.id === event.id);
        if (agent) { agent.state = event.ok ? "ok" : "failed"; agent.endedAt = Date.now(); if (!event.ok && event.note) agent.note = clip(event.note.replace(/\s+/g, " "), 160); }
        break;
      }
    }
  };
  // Bad scripts fail here, before anything is launched.
  let parsed: ReturnType<typeof parseWorkflowScript>;
  try { parsed = parseWorkflowScript(script); } catch (error) { return { output: "error: " + (error instanceof Error ? error.message : String(error)), outcome: { status: "failed" } }; }
  // A script that does not compile never gets a card: the model reads the error and sends a corrected script.
  const syntax = checkWorkflowSyntax(parsed.body);
  if (syntax) return { output: "error: the script does not compile: " + syntax + " Fix it and call Workflow again.", outcome: { status: "failed" } };
  const missing = missingFixStage(parsed.meta, parsed.body);
  if (missing) return { output: "error: " + missing, outcome: { status: "failed" } };
  const launch = ctx?.launchWorkflow;
  if (!launch || !callId) return { output: "error: workflows are not available in this run", outcome: { status: "failed" } };
  const finish = (outcome: NonNullable<WorkflowSnapshot["outcome"]>, error?: string) => {
    for (const agent of snapshot.agents) if (agent.state === "running") { agent.state = "failed"; agent.endedAt = Date.now(); }
    snapshot.endedAt = Date.now(); snapshot.outcome = outcome; if (error) snapshot.error = clip(error, 300);
    push();
  };
  // The work runs detached from this call: it returns the report that resumes the agent when the workflow ends.
  const done: Record<string, string> = { ...previous };
  const work = async (own: AbortSignal): Promise<string> => {
    const result = await runWorkflowScript({
      script,
      args,
      signal: own,
      cache: previous,
      host: {
        runAgent: (request, agentSignal) => run(
          request.prompt,
          { callId: base + ".w" + request.id, label: request.label, phase: request.phase, readonly: request.readonly, model: request.model },
          agentSignal,
        ),
        emit: (event) => { apply(event); push(); },
        onAgentResult: (key, valueJson) => { done[key] = valueJson; },
      },
    });
    const usage = `${result.usage.started} agent${result.usage.started === 1 ? "" : "s"} started, ${result.usage.ok} ok, ${result.usage.failed} failed${result.usage.runs > result.usage.started ? `, ${result.usage.runs} runs including schema retries` : ""}`;
    const title = snapshot.name ? `Workflow "${snapshot.name}"` : "Workflow";
    if (!result.ok) {
      const keep = () => { resumable.delete(base); resumable.set(base, { script, args, description, cache: done }); while (resumable.size > RESUMABLE_MAX) resumable.delete(resumable.keys().next().value as string); };
      keep();
      const how = ` To continue it, call Workflow with resume="${base}" (agents that already finished are not run again).`;
      if (result.aborted || own.aborted) { finish("cancelled"); return `${title} was stopped (${usage}).${how}`; }
      finish("failed", result.error);
      return `${title} failed: ${result.error}\nUsage: ${usage}.${how}`;
    }
    resumable.delete(base);
    finish("completed");
    return `${title} finished. Usage: ${usage}.\nResult:\n${clip(result.resultJson, WORKFLOW_RESULT_CAP)}`;
  };
  const id = launch(callId, snapshot.name, work);
  if (!id) return { output: "error: too many workflows are already running. Wait for one to finish (its result arrives automatically), then launch this one.", outcome: { status: "failed" } };
  // The card leads with the plan; the model reads the rest.
  return {
    output: stamp() + "\n" + `Workflow "${snapshot.name}" started in the background (id ${callId}). It keeps running while you continue; its result is delivered automatically when it ends, and the conversation resumes then. Launch other independent workflows now if there are any, tell the user briefly what is running, then end your reply without more tool calls. Do not wait for it, poll it or ask the user to message you.`,
    outcome: { status: "completed" },
  };
});
