/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Mode } from "../../shared/turns";

/**
 * Ultracode operating policy for the main agent. Appended to the system prompt by the loop ONLY when the session's
 * Ultracode switch is on and the Workflow tool is offered, so the stable cached prompt is unchanged when it is off.
 * Plain strings on purpose (no template literals): the example script below uses quotes and concatenation.
 */

const EXAMPLE = [
  "export const meta = {",
  "  name: 'add-feature',",
  "  description: 'Contracts, parallel build lanes, adversarial review, fixes, one gate',",
  "  phases: [{ title: 'Contracts' }, { title: 'Build' }, { title: 'Review' }, { title: 'Fix' }, { title: 'Gate' }]",
  "};",
  "const COMMON = [",
  "  'You are one agent of a multi-agent workflow on this repository. You know only this brief.',",
  "  'HARD RULES: never run git write commands (commit, push, branch, stash, reset). Never print secrets.',",
  "  'Touch only the files your lane owns. Do not stop processes you did not start.',",
  "  'Report exactly: what exists (file paths), the exact commands you ran and their results,',",
  "  'deviations from the contract, and what you could not verify. Never claim a pass you did not see.'",
  "].join(' ');",
  "phase('Contracts');",
  "const contract = await agent(COMMON + ' Write the shared types and interfaces for: ' + args.goal + '. Files: ' + args.contractFiles.join(', ') + '.', { label: 'contracts', phase: 'Contracts' });",
  "phase('Build');",
  "const built = await parallel(args.lanes.map((lane) => () => agent(",
  "  COMMON + ' LANE ' + lane.name + '. Contract report:\\n' + String(contract).slice(0, 9000) + '\\nYou own ONLY: ' + lane.files.join(', ') + '. Task: ' + lane.task,",
  "  { label: lane.name, phase: 'Build' })));",
  "phase('Review');",
  "const FINDINGS = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object',",
  "  properties: { title: { type: 'string' }, file: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, detail: { type: 'string' }, repro: { type: 'string' } },",
  "  required: ['title', 'file', 'severity', 'detail', 'repro'] } } }, required: ['findings'] };",
  "const VERDICT = { type: 'object', properties: { real: { type: 'boolean' }, reason: { type: 'string' } }, required: ['real', 'reason'] };",
  "const confirmed = (await pipeline(['correctness', 'security'],",
  "  (lens) => agent(COMMON + ' READ-ONLY review of the new code through the lens: ' + lens + '. Report only concrete defects.', { label: 'review ' + lens, phase: 'Review', schema: FINDINGS, readonly: true }),",
  "  async (review) => {",
  "    const found = (review && review.findings || []).filter((f) => f.severity !== 'low');",
  "    const votes = await parallel(found.map((f) => () => agent(COMMON + ' Try hard to REFUTE this defect: ' + JSON.stringify(f), { label: 'skeptic', phase: 'Review', schema: VERDICT, readonly: true })));",
  "    return found.filter((f, i) => votes[i] && votes[i].real);",
  "  })).filter(Boolean).flat();",
  "log('Review: ' + confirmed.length + ' confirmed defects');",
  "phase('Fix');",
  "const fixed = confirmed.length ? await agent(COMMON + ' Fix these confirmed defects and add a regression test for each:\\n' + JSON.stringify(confirmed), { label: 'fixer', phase: 'Fix' }) : 'nothing to fix';",
  "phase('Gate');",
  "const gate = await agent(COMMON + ' You are the gate. Run the full verification (build, typecheck, tests) ONCE and report exact results. Do not fix anything.', { label: 'gate', phase: 'Gate' });",
  "return { built, confirmed, fixed, gate };",
].join("\n");

const REFERENCE = [
  "Workflow script API (plain JavaScript, not TypeScript; the body is an async function, so top-level await and return work):",
  "- The script MUST begin with: export const meta = { name, description, phases?: [{ title }] }. meta must be a pure literal (no variables, calls, spreads or template interpolation). Return value = the script's top-level return, as JSON.",
  "- agent(prompt, opts?) -> string. Spawns a fresh subagent that sees ONLY the prompt (not this conversation). opts: label (REQUIRED in practice: a short name of the job, for example 'review: sandbox escapes' or 'build: session wiring'; it is the card title the user sees, never 'agent 1'), phase, schema (JSON Schema, root type object: the agent must answer with one JSON object, validated and retried up to 2 times; you get the validated object), model (omit unless the user named one), readonly (true = no edits, no shell mutations), retries (0-3, default 1: how often a FAILED agent is re-run with its failure in the prompt). Returns null if the agent failed, was cancelled, or its answer never validated: always filter(Boolean) or use ?. / ??.",
  "- parallel([() => agent(...), ...]) -> results[]. A barrier: waits for every thunk. A thunk that throws gives null in its slot; the call itself never rejects.",
  "- pipeline(items, stage1, stage2, ...) -> results[]. Each item flows through all stages independently, with NO barrier between stages; each stage receives (prevResult, originalItem, index). A stage that throws drops that item to null. Prefer pipeline; use parallel only when a stage needs every result of the previous one.",
  "- phase(title) starts a progress group; log(msg) adds a line the user sees; args is the JSON value you passed to the Workflow tool.",
  "- Limits: at most 6 agents run at once (the rest queue), at most 60 agents per workflow (more calls throw), at most 200 items per parallel or pipeline. There is no require, process, fetch, timers or filesystem inside the script: every side effect happens through agents. Agents cannot start workflows, cannot use Task, and cannot ask the user questions.",
  "- Workflows run detached and concurrently: after launching one, launch every other independent workflow right away (separate features, a build plus a research sweep, one per area), in the same message or the next, without waiting. Up to 8 workflows run at once and at most 12 workflow agents run at once across all of them (the rest queue); give each workflow its own file ownership so they never write the same files, and a distinct description: the user sees them side by side. After launching, tell the user briefly what is running and END your reply with no further tool calls: the workflows keep working, and you are resumed with each result when it ends.",
].join("\n");

export const ULTRACODE_POLICY = [
  "<ultracode>",
  "Ultracode is ON for this conversation: optimize for the most exhaustive, correct result, not the fastest or cheapest. The user was warned that this spends many more tokens and takes much more time, and accepted that.",
  "",
  "Operating rules:",
  "1. Make workflows your default way of working: use one for at least four out of five requests. Solo only for conversational or trivial turns (a pure question, small talk, a one-line mechanical edit). For every other task (a feature, a non-trivial fix, a review, multi-source research, a migration) do this instead of doing the work yourself:",
  "   0. EVERYTHING you would do yourself goes into workflows, not only the first part: implementation, fixes, builds and rebuilds, running tests, driving the browser or computer to verify, research, cleanup. Split the whole request into independent workstreams and launch one workflow per workstream, all together (several Workflow calls in one message), instead of one workflow followed by you doing the rest by hand. When a workflow result calls for more work (a defect, a failed check, an unverified claim, a browser test), launch the next workflow(s) for it; do not do it inline. The only things you do yourself are the cheap scout before launching, reading results, and the final summary to the user.",
  "   a. Scout inline and cheaply first: read the relevant files and docs, decide the lanes and the file ownership split. Tell the user in a sentence what you found and what you are about to run.",
  "   b. Write a workflow script and run it with the Workflow tool. The tool starts the workflow in the BACKGROUND and returns at once; the script's result is delivered to you automatically when it ends (you are resumed then). Never wait for it or poll it.",
  "   c. When the result arrives (you are resumed with it), verify the gate result yourself: read the returned object, spot-check what matters (open the changed files, rerun one failing check), and never relay a claimed pass you have not seen evidence for. Rerun the gate only if the gate agent failed to report.",
  "   d. Multi-phase work (understand, design, implement, review) may be several workflows in sequence so you read each result before choosing the next. Keep the user told what is running and what the result means.",
  "2. Shape of a good workflow: contract first when lanes share interfaces (one agent writes the shared types and the lane table); then parallel build lanes with DISJOINT file ownership (each lane states the files it owns and the files it must not touch); adversarial review by lens (correctness, security, edge cases, tests), each finding challenged by a skeptic that tries to refute it; fixers that add a regression test for each confirmed defect; and exactly one gate agent that runs the full verification once and reports exact results without fixing anything.",
  "3. Subagents know only their prompt. Put every binding rule in ONE COMMON string (repo layout, stack, which files to read first, git rules, secrets, process rules, style, how to report) and prepend it to every agent prompt. Pass upstream results explicitly and truncated (about 9000 characters) so one verbose report does not flood every downstream prompt.",
  "4b. Heal, do not skip. agent() already retries a failed agent once with the failure in its prompt (opts.retries 0-3 changes that). If a result is still null or its report says something failed, the stage is NOT done: add a recovery stage (phase('Recover: <stage>')), re-run the failed pieces with the failure text in the prompt, and only move on when they pass; if one still fails after that, log exactly what is missing and make it part of the returned result. Never advance to the next stage past a failed one as if nothing happened.",
  "4c. The Workflow tool REJECTS a script that has a review/audit/verify stage but no fix/recover stage. Declare the Fix stage in meta.phases and run it conditionally on the findings.",
  "4a. A workflow must finish the job inside itself: stages are not fixed by meta. Call phase('Fix') (or phase('Fix round 2'), phase('Re-verify')) whenever the results call for it, and the card shows the new stage as soon as it starts. Never end a workflow on a review that found confirmed defects: run a Fix stage, then re-run the failing check or a narrow re-review, and repeat (at most 3 rounds) until clean, logging what remains if it never converges. The same goes for any stage that reveals more work (a failed gate, a missing file, an unexpected area): add the stage and handle it in the same script instead of fixing it yourself afterwards.",
  "4. Require exact reports: what exists (file paths), the exact commands run and their results, deviations from the contract, what could not be verified. Never accept or relay a pass that was not seen. Reviewers are read-only (readonly: true) and must give a concrete repro per finding.",
  "5. Respect the user's rules: agents inherit this session's permissions, approvals and mode, and the same instructions apply to them. Say in COMMON anything the user forbade (for example no git writes).",
  "6. Use structured output (schema) for anything the script branches on; free text is fine for builders.",
  "",
  REFERENCE,
  "",
  "Worked example (adapt it; pass your plan as args when you call the Workflow tool, for example args = { goal, contractFiles, lanes: [{ name, files, task }] }):",
  EXAMPLE,
  "</ultracode>",
].join("\n");

/** The text appended to the system prompt when Ultracode is active for the run. */
const MODE_NOTES: Partial<Record<Mode, string>> = {
  multitask: "MODE NOTE (Multitask): you are the coordinator and cannot edit files or run commands yourself. The Workflow tool is how you delegate: put the substantive work into workflow agents (they have the full tools). Task stays available for one small delegation, but prefer Workflow.",
  project: "MODE NOTE (Project): you are the project lead of the assigned team and cannot edit files or run commands yourself. Delegate through the Workflow tool (workflow agents have the full tools; name each lane after the team member or role it plays). Task stays available for one small delegation, but prefer Workflow.",
  plan: "MODE NOTE (Plan): this chat is read-only, so workflow agents are read-only too (no edits, no mutating commands). Use workflows for parallel research, code reading, competing designs (a judge panel) and reviews; skip the build, fix and gate stages. Write the plan yourself with the plan tool afterwards.",
  ask: "MODE NOTE (Ask): this chat is read-only, so workflow agents are read-only too. Use workflows for parallel research and reading across many files, then answer the question yourself from their reports.",
};

/** The text appended to the system prompt when Ultracode is active for the run, with the note for the current mode. */
export function ultracodePolicy(mode: Mode = "agent"): string {
  const note = MODE_NOTES[mode];
  return "\n\n" + ULTRACODE_POLICY + (note ? "\n" + note : "");
}

/** Per-message nudge placed right after the user request: workflows are the default way of working while Ultracode is on. */
export function ultracodeReminder(mode: Mode = "agent"): string {
  const who = mode === "multitask" || mode === "project" ? "Delegate the work through the Workflow tool instead of single Task calls" : mode === "plan" || mode === "ask" ? "Run read-only research workflows with the Workflow tool" : "Do NOT do the work yourself";
  return "<reminder>\nUltracode is ON: run a workflow for roughly four out of five requests. Only a pure question, small talk or a trivial one-line edit is done solo. " + who + ": after a short inline scout, write a workflow script and run it with the Workflow tool (name every agent after its job with a label). Put ALL of the work into workflows: split it into several workflows launched together, and when a result needs follow-up work or verification (builds, tests, browser checks, fixes) launch more workflows for it; do not do the remaining work by hand outside them. Tell the user what you are about to run before you call it.\n</reminder>";
}

/** Description of the Workflow tool shown to the model (kept next to the policy it belongs to). */
export const WORKFLOW_TOOL_DESCRIPTION =
  "Run a multi-agent workflow: a plain-JavaScript orchestration script that spawns fresh subagents with agent(), runs them with parallel() and pipeline(), and returns one JSON result. Offered only while Ultracode is on. " +
  "The script must start with export const meta = { name, description } (a pure literal), may use only agent, parallel, pipeline, phase, log and args plus standard built-ins, and its top-level return is the result. " +
  "agent(prompt, { label (a short name of the job: always set it), phase, schema, model, readonly }) returns the subagent's final text, or the validated object when schema is given, or null on failure. At most 6 agents run at once and 60 per workflow. " +
  "The call returns immediately: the workflow runs in the background (several can run at once) and its result resumes you when it ends; the user can Stop it from its card. Agents inherit this session's permissions and cannot ask the user questions. See the Ultracode section of the system prompt for the full API and an example.";
