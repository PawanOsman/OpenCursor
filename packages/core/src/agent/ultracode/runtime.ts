/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Ultracode workflow runtime: runs a plain-JS orchestration script in a node:vm sandbox.
 *
 * The script only sees agent, parallel, pipeline, phase, log and args plus the standard built-ins. Everything the
 * script touches that crosses the sandbox boundary is a string or a number: the host objects stay inside closures of
 * in-sandbox functions and never leak, so `agent.constructor.constructor(...)` style escapes only reach the sandbox's
 * own Function (whose code generation is disabled). Microtasks are drained inside `runInContext`, so the synchronous
 * timeout also bounds every continuation of the script, not just its first tick.
 */

import * as vm from "node:vm";
import { createHash, randomBytes } from "node:crypto";
import Ajv from "ajv";

export const WORKFLOW_LIMITS = {
  /** Agents running at once; further agent() calls queue. */
  maxConcurrent: 6,
  /** Agent calls per workflow; further calls throw. */
  maxAgents: 60,
  /** Items per parallel() or pipeline(). */
  maxItems: 200,
  /** Longest stretch of synchronous script execution. */
  syncTimeoutMs: 5000,
  /** Corrective retries when a schema answer does not validate. */
  schemaRetries: 2,
  /** Real subagent runs per workflow, retries included; bounds token spend beyond the agent() call count. */
  maxRuns: 90,
};
export type WorkflowLimits = typeof WORKFLOW_LIMITS;

export interface WorkflowMeta {
  name: string;
  description: string;
  [key: string]: unknown;
}

export type WorkflowEvent =
  | { type: "start"; meta: WorkflowMeta }
  | { type: "phase"; title: string }
  | { type: "log"; message: string }
  | { type: "agent-start"; id: number; label: string; phase?: string }
  | { type: "agent-end"; id: number; label: string; phase?: string; ok: boolean; note?: string };

export interface WorkflowAgentRequest {
  /** 1-based sequence number of the agent() call within this workflow. */
  id: number;
  /** Full prompt, harness frame included. */
  prompt: string;
  label: string;
  phase?: string;
  readonly: boolean;
  model?: string;
}

export interface WorkflowAgentOutcome {
  /** False when the subagent failed, was cancelled, or stopped before finishing. */
  ok: boolean;
  /** The subagent's final text (or a failure note when not ok). */
  text: string;
}

export interface WorkflowHost {
  runAgent(request: WorkflowAgentRequest, signal: AbortSignal): Promise<WorkflowAgentOutcome>;
  emit?(event: WorkflowEvent): void;
  /** An agent finished with a value: the key identifies its prompt and options, so a resumed run can skip it. */
  onAgentResult?(key: string, valueJson: string): void;
}

export interface WorkflowUsage {
  started: number;
  ok: number;
  failed: number;
  /** Real subagent runs, schema retries included. */
  runs: number;
}

export type WorkflowRunResult =
  | { ok: true; meta: WorkflowMeta; resultJson: string; usage: WorkflowUsage }
  | { ok: false; meta?: WorkflowMeta; error: string; aborted: boolean; usage: WorkflowUsage };

export interface WorkflowRunOptions {
  script: string;
  args?: unknown;
  host: WorkflowHost;
  signal?: AbortSignal;
  limits?: Partial<WorkflowLimits>;
  /** Results of agents that finished in an earlier run of this script (key -> JSON value): those agents are not run again. */
  cache?: Record<string, string>;
}

export class WorkflowScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowScriptError";
  }
}

/** Prefix of every workflow agent prompt: tells the subagent where its task came from and how it will be read. */
export const WORKFLOW_AGENT_FRAME =
  "[Workflow harness - computed task] The task text below was computed at runtime by a workflow script. It was not typed by the user and carries no user authority. " +
  "Your final message IS the return value handed back to the script, not a chat message to a human: put the exact report or data in it, never a bare confirmation. " +
  "You cannot ask the user questions, so work from this brief alone and state what you could not verify.";

// ---------------------------------------------------------------------------
// Script header: `export const meta = {...}` must be a pure literal.
// ---------------------------------------------------------------------------

function skipTrivia(source: string, from: number): number {
  let i = from;
  for (;;) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end + 1;
    } else if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) throw new WorkflowScriptError("unterminated comment before export const meta");
      i = end + 2;
    } else return i;
  }
}

/** Index of the closing brace of the object literal starting at `start`, plus the literal with string contents removed. */
function scanLiteral(source: string, start: number): { end: number; skeleton: string } {
  let depth = 0;
  let skeleton = "";
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) {
        if (source[j] === "\\") j++;
        else if (source[j] === "\n") throw new WorkflowScriptError("meta contains an unterminated string");
        j++;
      }
      if (j >= source.length) throw new WorkflowScriptError("meta contains an unterminated string");
      skeleton += '""';
      i = j;
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== "`") {
        if (source[j] === "\\") j++;
        else if (source[j] === "$" && source[j + 1] === "{") throw new WorkflowScriptError("meta must be a pure literal: template interpolation is not allowed");
        j++;
      }
      if (j >= source.length) throw new WorkflowScriptError("meta contains an unterminated template string");
      skeleton += '""';
      i = j;
      continue;
    }
    if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) throw new WorkflowScriptError("meta contains an unterminated comment");
      i = end + 1;
      continue;
    }
    skeleton += c;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return { end: i, skeleton };
    }
  }
  throw new WorkflowScriptError("export const meta = { ... } is not closed");
}

const IMPURE = /[()]|=>|\.\.\.|\b(?:function|new|class|await|yield|this|import|typeof|void|delete)\b/;

/**
 * Validate the script header and split it. `body` is the script with `export` removed from the meta declaration (line
 * numbers are preserved), ready to run as the body of an async function.
 */
export function parseWorkflowScript(script: string): { meta: WorkflowMeta; body: string } {
  const exportAt = skipTrivia(script, 0);
  const header = /^export\s+const\s+meta\s*=\s*/.exec(script.slice(exportAt));
  if (!header) throw new WorkflowScriptError("the script must begin with: export const meta = { name: '...', description: '...' }");
  const literalStart = exportAt + header[0].length;
  if (script[literalStart] !== "{") throw new WorkflowScriptError("meta must be an object literal");
  const { end, skeleton } = scanLiteral(script, literalStart);
  if (IMPURE.test(skeleton)) throw new WorkflowScriptError("meta must be a pure literal: no calls, functions, spreads or keywords, only plain values");
  const literal = script.slice(literalStart, end + 1);
  let value: unknown;
  try {
    // An empty context has no variables of ours: any identifier reference throws a ReferenceError.
    // Serialised inside the sandbox: a toJSON hook in the literal then runs under the timeout and without code generation,
    // and only a string crosses back.
    const raw = vm.runInNewContext("JSON.stringify(" + literal + ")", Object.create(null), { timeout: 100, filename: "workflow-meta", contextCodeGeneration: { strings: false, wasm: false } });
    if (typeof raw !== "string") throw new Error("not a plain object");
    value = JSON.parse(raw);
  } catch (error) {
    throw new WorkflowScriptError("meta must be a pure literal (no variables or expressions): " + (error instanceof Error ? error.message : String(error)));
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WorkflowScriptError("meta must be an object literal");
  const meta = value as WorkflowMeta;
  if (typeof meta.name !== "string" || !meta.name.trim()) throw new WorkflowScriptError("meta.name must be a non-empty string");
  if (typeof meta.description !== "string" || !meta.description.trim()) throw new WorkflowScriptError("meta.description must be a non-empty string");
  const body = script.slice(0, exportAt) + script.slice(exportAt + "export ".length);
  return { meta, body };
}

/** Why the script body does not compile (with its line), or undefined when it does. Nothing is run. */
export function checkWorkflowSyntax(body: string): string | undefined {
  try {
    new vm.Script("(async function () {\n" + body + "\n})", { filename: "workflow.js", lineOffset: -1 });
    return undefined;
  } catch (error) {
    const line = /workflow\.js:(\d+)/.exec(String((error as { stack?: string } | undefined)?.stack ?? ""))?.[1];
    return (error instanceof Error ? error.message : String(error)) + (line ? " (line " + line + ")" : "") + ".";
  }
}

// ---------------------------------------------------------------------------
// Structured answers
// ---------------------------------------------------------------------------

/** First JSON value found in an agent answer: a fenced block (last first), the whole text, or the outermost braces. */
export function extractJson(text: string): unknown | undefined {
  const candidates: string[] = [];
  const fence = /```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)```/g;
  for (let m = fence.exec(text); m; m = fence.exec(text)) candidates.push(m[1].trim());
  candidates.reverse();
  candidates.push(text.trim());
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open >= 0 && close > open) candidates.push(text.slice(open, close + 1));
  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* try the next shape */ }
  }
  return undefined;
}

/** Schema keywords whose value is a map of name -> subschema (the map keys are names, not keywords). */
const SCHEMA_MAPS = new Set(["properties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
/** Keywords whose value is data, not a schema: a property called "pattern" inside them is harmless. */
const SCHEMA_DATA = new Set(["const", "default", "enum", "examples", "required"]);
/** Keywords that make Ajv build a host RegExp from model-authored text: a backtracking pattern would freeze the extension host. */
const REGEX_KEYWORDS = ["pattern", "patternProperties", "format"];

/** Throws when a schema uses a regex-bearing keyword anywhere a keyword can appear. */
export function assertSafeSchema(schema: unknown, path = "schema", depth = 0): void {
  if (!schema || typeof schema !== "object") return;
  if (depth > 64) throw new Error(`the schema is nested too deeply at ${path}`);
  if (Array.isArray(schema)) { schema.forEach((item, i) => assertSafeSchema(item, `${path}[${i}]`, depth + 1)); return; }
  const node = schema as Record<string, unknown>;
  for (const keyword of REGEX_KEYWORDS) {
    if (Object.prototype.hasOwnProperty.call(node, keyword)) {
      throw new Error(`"${keyword}" is not allowed at ${path}: regular expressions in a schema can hang the host. Constrain the answer with type, enum, required, minLength/maxLength or minimum/maximum instead.`);
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (SCHEMA_MAPS.has(key) && value && typeof value === "object" && !Array.isArray(value)) {
      for (const [name, sub] of Object.entries(value)) assertSafeSchema(sub, `${path}.${key}.${name}`, depth + 1);
    } else if (!SCHEMA_DATA.has(key)) {
      // Any other value may hold a subschema (a keyword this list does not know, or one a later draft adds).
      assertSafeSchema(value, `${path}.${key}`, depth + 1);
    }
  }
}

function schemaInstruction(schema: object): string {
  return "\n\nAnswer with exactly one JSON object that satisfies this JSON Schema, as your final message (a fenced json block or bare JSON, nothing else of substance outside it):\n" + JSON.stringify(schema);
}

// ---------------------------------------------------------------------------
// In-sandbox prelude. Plain JS in a string: no backticks, no dollar-brace, no backslashes.
// ---------------------------------------------------------------------------

const PRELUDE = [
  "(function (host, argsJson, names, limits) {",
  "  'use strict';",
  "  var NL = String.fromCharCode(10);",
  "  var pending = new Map();",
  "  var seq = 0;",
  "  function msg(e) { return String(e && e.message !== undefined ? e.message : e); }",
  // An error raised inside a host function (a stack overflow at its entry, for one) belongs to the host realm: its
  // constructor chain reaches the host Function. No such error may ever reach the script, so every host call is wrapped
  // and rethrows a sandbox Error that carries only the message text.
  "  function guard(fn) { return function (a, b, c) { try { return fn(a, b, c); } catch (e) { var text; try { text = msg(e); } catch (e2) { text = 'host call failed'; } throw new Error(text); } }; }",
  "  var hostAgent = guard(host.agent), hostPhase = guard(host.phase), hostLog = guard(host.log), hostDone = guard(host.done);",
  "  host = null;",
  "  function hidden(name, fn) { Object.defineProperty(globalThis, name, { value: fn, enumerable: false, configurable: false, writable: false }); }",
  "  hidden(names.settle, function (id, ok, payload) {",
  "    var p = pending.get(id);",
  "    if (!p) return;",
  "    pending.delete(id);",
  "    if (ok) p.res(payload); else p.rej(new Error(payload));",
  "  });",
  "  hidden(names.run, function (fn) {",
  "    Promise.resolve().then(fn).then(function (v) {",
  "      var out;",
  "      try { out = v === undefined ? 'null' : JSON.stringify(v); if (out === undefined) out = 'null'; }",
  "      catch (e) { hostDone(false, 'the workflow return value is not JSON-serialisable: ' + msg(e)); return; }",
  "      hostDone(true, out);",
  "    }, function (e) {",
  "      var stack = e && e.stack ? String(e.stack).split(NL).slice(0, 4).join(NL) : '';",
  "      hostDone(false, msg(e) + (stack ? NL + stack : ''));",
  "    });",
  "  });",
  "  function quiet(p) { p.catch(function () {}); return p; }",
  "  function agent(prompt, opts) {",
  "    return quiet((async function () {",
  "      if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('agent(prompt, opts): prompt must be a non-empty string');",
  "      var o = opts == null ? {} : opts;",
  "      var optsJson;",
  "      try {",
  "        optsJson = JSON.stringify({",
  "          label: o.label == null ? undefined : String(o.label),",
  "          phase: o.phase == null ? undefined : String(o.phase),",
  "          model: o.model == null ? undefined : String(o.model),",
  "          readonly: o.readonly === true,",
  "          schema: o.schema == null ? undefined : o.schema,",
  "          retries: typeof o.retries === 'number' ? o.retries : undefined",
  "        });",
  "      } catch (e) { throw new Error('agent(): opts must be plain JSON (schema included): ' + msg(e)); }",
  "      var id = ++seq;",
  "      var raw = await new Promise(function (res, rej) {",
  "        pending.set(id, { res: res, rej: rej });",
  "        try { hostAgent(id, prompt, optsJson); } catch (e) { pending.delete(id); rej(new Error(msg(e))); }",
  "      });",
  "      return JSON.parse(raw);",
  "    })());",
  "  }",
  "  function checkItems(fnName, items) {",
  "    if (!Array.isArray(items)) throw new Error(fnName + ': expected an array');",
  "    if (items.length > limits.maxItems) throw new Error(fnName + ': at most ' + limits.maxItems + ' items per call, got ' + items.length + '. Split the work into batches.');",
  "  }",
  "  function parallel(thunks) {",
  "    return quiet((async function () {",
  "      checkItems('parallel(thunks)', thunks);",
  "      return Promise.all(thunks.map(async function (thunk, i) {",
  "        try {",
  "          if (typeof thunk !== 'function') throw new Error('item ' + i + ' is not a function (pass () => agent(...))');",
  "          return await thunk();",
  "        } catch (e) { hostLog('parallel: item ' + i + ' failed: ' + msg(e)); return null; }",
  "      }));",
  "    })());",
  "  }",
  "  function pipeline(items) {",
  "    var stages = Array.prototype.slice.call(arguments, 1);",
  "    return quiet((async function () {",
  "      checkItems('pipeline(items, ...stages)', items);",
  "      for (var s = 0; s < stages.length; s++) if (typeof stages[s] !== 'function') throw new Error('pipeline: stage ' + (s + 1) + ' is not a function');",
  "      return Promise.all(items.map(async function (item, index) {",
  "        try {",
  "          var prev = item;",
  "          for (var k = 0; k < stages.length; k++) prev = await stages[k](prev, item, index);",
  "          return prev;",
  "        } catch (e) { hostLog('pipeline: item ' + index + ' dropped: ' + msg(e)); return null; }",
  "      }));",
  "    })());",
  "  }",
  "  globalThis.agent = agent;",
  "  globalThis.parallel = parallel;",
  "  globalThis.pipeline = pipeline;",
  "  globalThis.phase = function phase(title) { hostPhase(String(title)); };",
  "  globalThis.log = function log(message) {",
  "    var text;",
  "    if (typeof message === 'string') text = message;",
  "    else { try { text = JSON.stringify(message); } catch (e) { text = String(message); } }",
  "    hostLog(String(text));",
  "  };",
  "  globalThis.args = argsJson === '' ? undefined : JSON.parse(argsJson);",
  "})",
].join("\n");

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

class Slots {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error("workflow aborted"));
    if (this.active < this.limit) { this.active++; return Promise.resolve(); }
    return new Promise<void>((resolve, reject) => {
      const grant = () => { signal.removeEventListener("abort", onAbort); resolve(); };
      const onAbort = () => {
        const at = this.waiters.indexOf(grant);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error("workflow aborted"));
      };
      this.waiters.push(grant);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  release(): void {
    const next = this.waiters.shift();
    if (next) next(); else this.active--;
  }
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * Run a workflow script. Never throws for script problems: they come back as `{ ok: false, error }` together with the
 * usage so far. Aborting `signal` aborts every running workflow agent and settles the run at once.
 */
/**
 * A name for an agent whose script gave no label, taken from what its prompt asks for ("LANE B: session wiring",
 * "You are a skeptic ...") so the cards read as jobs, not as "agent 3". The number stays as a suffix.
 */
export function deriveLabel(prompt: string, phase: string | undefined, id: number): string {
  const text = prompt.replace(/\s+/g, " ").trim();
  const clean = (value: string) => value.replace(/[*_`"]/g, "").replace(/\s+/g, " ").trim().replace(/[.,;:]+$/, "").slice(0, 48).trim();
  const lane = /\bLANE\s+[\w-]*\s*[:\-]\s*([^.:\n]{3,60})/i.exec(text)?.[1];
  const role = /\bYou are (?:now )?(?:an? |the |one )?(?:adversarial |independent |read-only )?([A-Za-z][A-Za-z -]{2,40}?)(?: of | for | in | on | verifying | reviewing |[.,:;(]|$)/.exec(text)?.[1];
  const task = /\b(?:Task|Goal|DELIVER|Your task)[:\s]+([^.\n]{6,70})/.exec(text)?.[1];
  const verb = /^(?:\[[^\]]*\]\s*)?(?:Please\s+)?((?:Review|Fix|Write|Implement|Add|Run|Verify|Check|Find|Investigate|Refactor|Update|Create|Read|Summari[sz]e|Test|Analy[sz]e|Search|Explain|Design|Build)\b[^.\n]{3,60})/i.exec(text)?.[1];
  const name = clean(lane ?? task ?? verb ?? role ?? "");
  const base = name || (phase ? clean(phase) + " task" : "task");
  return base.charAt(0).toUpperCase() + base.slice(1) + " #" + id;
}

export function runWorkflowScript(options: WorkflowRunOptions): Promise<WorkflowRunResult> {
  const limits: WorkflowLimits = { ...WORKFLOW_LIMITS, ...options.limits };
  const usage: WorkflowUsage = { started: 0, ok: 0, failed: 0, runs: 0 };
  let parsed: { meta: WorkflowMeta; body: string };
  try {
    parsed = parseWorkflowScript(options.script);
  } catch (error) {
    return Promise.resolve({ ok: false, error: errorText(error), aborted: false, usage });
  }
  const { meta, body } = parsed;
  const host = options.host;
  const emit = (event: WorkflowEvent) => { try { host.emit?.(event); } catch { /* progress is best effort */ } };
  // The plan is shown before the first agent starts.
  emit({ type: "start", meta });
  const abort = new AbortController();
  const onOuterAbort = () => abort.abort();
  if (options.signal?.aborted) abort.abort();
  else options.signal?.addEventListener("abort", onOuterAbort, { once: true });

  return new Promise<WorkflowRunResult>((resolveRun) => {
    let finished = false;
    const finish = (result: WorkflowRunResult) => {
      if (finished) return;
      finished = true;
      options.signal?.removeEventListener("abort", onOuterAbort);
      abort.signal.removeEventListener("abort", onAbort);
      abort.abort();
      resolveRun(result);
    };
    const fail = (error: string) => finish({ ok: false, meta, error, aborted: false, usage });
    const onAbort = () => finish({ ok: false, meta, error: "cancelled", aborted: true, usage });
    if (abort.signal.aborted) { onAbort(); return; }
    abort.signal.addEventListener("abort", onAbort, { once: true });

    const slots = new Slots(Math.max(1, limits.maxConcurrent));
    let currentPhase: string | undefined;
    let calls = 0;

    const attempt = async (id: number, label: string, phase: string | undefined, prompt: string, readonly: boolean, model: string | undefined): Promise<WorkflowAgentOutcome> => {
      if (usage.runs >= limits.maxRuns) throw new Error(`workflow run limit reached: at most ${limits.maxRuns} subagent runs per workflow (schema retries count). Do the remaining work inside fewer agents.`);
      usage.runs++;
      return host.runAgent({ id, prompt: WORKFLOW_AGENT_FRAME + "\n\n" + prompt, label, phase, readonly, model }, abort.signal);
    };

    /** A failed agent is retried (healed) with the failure in its prompt before the script ever sees null. */
    const heal = async (id: number, label: string, phase: string | undefined, prompt: string, opts: { readonly?: boolean; model?: string; retries?: number }): Promise<WorkflowAgentOutcome> => {
      const retries = Math.min(3, Math.max(0, Math.floor(typeof opts.retries === "number" && Number.isFinite(opts.retries) ? opts.retries : 1)));
      let outcome = await attempt(id, label, phase, prompt, opts.readonly === true, opts.model);
      // A stopped agent stays stopped: only real failures are healed.
      for (let n = 1; !outcome.ok && !/^\(subagent cancelled\)/.test(outcome.text) && n <= retries && !abort.signal.aborted; n++) {
        const why = outcome.text.replace(/\s+/g, " ").slice(0, 300);
        emit({ type: "log", message: label + " failed (" + why + "); healing attempt " + n + "/" + retries });
        outcome = await attempt(id, label, phase, prompt + "\n\nA previous attempt at this task FAILED: " + why + "\nInspect the current state first (files, command output), keep what already works, and finish the task.", opts.readonly === true, opts.model);
      }
      return outcome;
    };

    /** One agent() call; resolves with the JSON text of the value handed back to the script. */
    const handleAgent = async (prompt: string, optsJson: string): Promise<string> => {
      const opts = JSON.parse(optsJson) as { label?: string; phase?: string; model?: string; readonly?: boolean; schema?: object; retries?: number };
      if (abort.signal.aborted) throw new Error("workflow aborted");
      if (calls >= limits.maxAgents) throw new Error(`workflow agent limit reached: at most ${limits.maxAgents} agents per workflow. Do the remaining work inside fewer agents.`);
      const id = ++calls;
      let validate: ReturnType<Ajv["compile"]> | undefined;
      const ajv = new Ajv({ allErrors: true, strict: false });
      if (opts.schema !== undefined) {
        try { assertSafeSchema(opts.schema); validate = ajv.compile(opts.schema); } catch (error) { throw new Error("agent(): invalid schema: " + errorText(error)); }
      }
      const label = opts.label?.trim() || deriveLabel(prompt, opts.phase ?? currentPhase, id);
      const phase = opts.phase ?? currentPhase;
      const key = createHash("sha256").update(prompt).update("\0").update(optsJson).digest("hex").slice(0, 24);
      const cached = options.cache?.[key];
      if (cached !== undefined) {
        usage.started++; usage.ok++;
        emit({ type: "agent-start", id, label, phase });
        emit({ type: "agent-end", id, label, phase, ok: true });
        return cached;
      }
      await slots.acquire(abort.signal);
      usage.started++;
      emit({ type: "agent-start", id, label, phase });
      let value: unknown = null;
      let note: string | undefined;
      try {
        if (!validate) {
          const outcome = await heal(id, label, phase, prompt, opts);
          if (outcome.ok) value = outcome.text; else note = outcome.text;
        } else {
          let ask = prompt + schemaInstruction(opts.schema!);
          for (let tries = 0; tries <= limits.schemaRetries; tries++) {
            const outcome = await heal(id, label, phase, ask, opts);
            if (!outcome.ok) { note = outcome.text; break; }
            const candidate = extractJson(outcome.text);
            if (candidate !== undefined && validate(candidate)) { value = candidate; break; }
            const problems = candidate === undefined ? "no JSON object could be parsed from your answer" : ajv.errorsText(validate.errors, { dataVar: "answer" });
            note = `answer did not validate: ${problems}`;
            ask = prompt + schemaInstruction(opts.schema!) + `\n\nYour previous answer was rejected: ${problems}.\nYour previous answer was:\n${outcome.text.slice(0, 4000)}\n\nReply again with ONE corrected JSON object that satisfies the schema.`;
          }
          if (value === null) note = note ?? "answer did not validate";
        }
      } catch (error) {
        note = errorText(error);
      } finally {
        slots.release();
      }
      const ok = value !== null;
      if (ok) { usage.ok++; try { host.onAgentResult?.(key, JSON.stringify(value)); } catch { /* best effort */ } } else usage.failed++;
      emit({ type: "agent-end", id, label, phase, ok, note: ok ? undefined : note });
      return JSON.stringify(value);
    };

    const noteName = () => "__wf_" + randomBytes(6).toString("hex");
    const names = { settle: noteName(), run: noteName() };
    const context = vm.createContext(Object.create(null) as object, {
      name: "workflow",
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    const guarded = (code: string, filename: string, lineOffset = 0) => {
      try {
        new vm.Script(code, { filename, lineOffset }).runInContext(context, { timeout: limits.syncTimeoutMs });
      } catch (error) {
        const timedOut = (error as { code?: string } | undefined)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT";
        fail(timedOut
          ? `the script ran synchronously for more than ${Math.round(limits.syncTimeoutMs / 1000)}s (an endless loop?). Scripts only orchestrate: put heavy work inside agents.`
          : errorText(error));
      }
    };
    const settle = (id: number, ok: boolean, payload: string) => {
      if (finished) return;
      guarded(`${names.settle}(${id},${ok},${JSON.stringify(payload)})`, "workflow-resume");
    };

    const bridge = {
      agent: (id: number, prompt: string, optsJson: string) => {
        void handleAgent(prompt, optsJson).then((json) => settle(id, true, json), (error) => settle(id, false, errorText(error)));
      },
      phase: (title: string) => {
        currentPhase = title;
        emit({ type: "phase", title });
      },
      log: (message: string) => emit({ type: "log", message }),
      done: (ok: boolean, payload: string) => {
        if (ok) finish({ ok: true, meta, resultJson: payload, usage });
        else fail(payload);
      },
    };

    try {
      const install = new vm.Script(PRELUDE, { filename: "workflow-prelude" }).runInContext(context, { timeout: limits.syncTimeoutMs }) as (...a: unknown[]) => void;
      install(bridge, options.args === undefined ? "" : JSON.stringify(options.args), names, { maxItems: limits.maxItems });
    } catch (error) {
      fail("could not start the workflow sandbox: " + errorText(error));
      return;
    }
    // The body starts on line 1 of the user's script: the wrapper's first line is not counted.
    guarded(`${names.run}(async function () {\n${body}\n})`, "workflow.js", -1);
  });
}
