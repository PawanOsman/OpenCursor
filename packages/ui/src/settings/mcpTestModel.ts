/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Pure state for the MCP "Test connection" pane: event reducer and tool-argument forms. */

import type { McpFailure, McpTestEvent, McpTestSummary, McpTestToolInfo } from "./extensibility";

export type TestPhase = "spawning" | "connecting" | "initialize" | "tools" | "resources" | "prompts" | "ready";
export interface LogLine { id: number; stream: "stdout" | "stderr" | "info" | "http"; text: string; }
export interface CallRecord { callId: string; tool: string; running: boolean; ok?: boolean; text?: string; isError?: boolean; truncated?: boolean; elapsedMs?: number; }
export interface TestState {
  status: "idle" | "running" | "ok" | "failed";
  phase?: TestPhase;
  phases: TestPhase[];
  log: LogLine[];
  summary?: McpTestSummary;
  failure?: McpFailure;
  logTail?: string;
  calls: Record<string, CallRecord>;
  nextLine: number;
}

export const MAX_LOG_LINES = 2000;
export const initialTestState = (): TestState => ({ status: "idle", phases: [], log: [], calls: {}, nextLine: 1 });

export type TestAction = { type: "start" } | { type: "reset" } | { type: "event"; event: McpTestEvent } | { type: "call"; callId: string; tool: string };

export function testReducer(state: TestState, action: TestAction): TestState {
  switch (action.type) {
    case "reset": return initialTestState();
    case "start": return { ...initialTestState(), status: "running" };
    case "call": return { ...state, calls: { ...state.calls, [action.callId]: { callId: action.callId, tool: action.tool, running: true } } };
    case "event": {
      const event = action.event;
      if (event.type === "mcpTestLog") {
        const lines = event.text.split("\n").map((text, index): LogLine => ({ id: state.nextLine + index, stream: event.stream, text }));
        const log = [...state.log, ...lines];
        return { ...state, log: log.length > MAX_LOG_LINES ? log.slice(log.length - MAX_LOG_LINES) : log, nextLine: state.nextLine + lines.length };
      }
      if (event.type === "mcpTestPhase") return { ...state, phase: event.phase, phases: state.phases.includes(event.phase) ? state.phases : [...state.phases, event.phase] };
      if (event.type === "mcpTestResult") return event.ok ? { ...state, status: "ok", summary: event.summary, phase: "ready" } : { ...state, status: "failed", failure: event.failure, logTail: event.logTail };
      if (event.type === "mcpTestCallResult") {
        const previous = state.calls[event.callId];
        return { ...state, calls: { ...state.calls, [event.callId]: { callId: event.callId, tool: previous?.tool ?? "", running: false, ok: event.ok, text: event.text, isError: event.isError, truncated: event.truncated, elapsedMs: event.elapsedMs } } };
      }
      return state;
    }
  }
}

export const PHASE_STEPS: { id: TestPhase; label: string }[] = [
  { id: "spawning", label: "Start" },
  { id: "initialize", label: "Initialize" },
  { id: "tools", label: "Tools" },
  { id: "resources", label: "Resources" },
  { id: "prompts", label: "Prompts" },
];

/** Step state for the stepper, hiding the stdio-only / optional steps that never occurred. */
export function stepStates(state: TestState, transport: string): { id: TestPhase; label: string; state: "done" | "active" | "pending" | "failed" | "skipped" }[] {
  const order: TestPhase[] = ["spawning", "connecting", "initialize", "tools", "resources", "prompts", "ready"];
  const reached = state.phase ? order.indexOf(state.phase) : -1;
  const steps = transport === "stdio" ? PHASE_STEPS : [{ id: "connecting" as TestPhase, label: "Connect" }, ...PHASE_STEPS.slice(2)];
  return steps.map((step) => {
    const index = order.indexOf(step.id);
    if (state.status === "ok") return { ...step, state: state.phases.includes(step.id) ? "done" as const : "skipped" as const };
    if (state.status === "failed") return { ...step, state: index < reached ? "done" as const : index === reached ? "failed" as const : "pending" as const };
    if (state.status === "idle") return { ...step, state: "pending" as const };
    return { ...step, state: index < reached ? "done" as const : index === reached ? "active" as const : "pending" as const };
  });
}

// --- tool arguments ------------------------------------------------------------------------------------------------

export interface FormField { name: string; type: "string" | "number" | "integer" | "boolean" | "enum"; required: boolean; description?: string; options?: string[]; defaultValue?: unknown; }
type Schema = { type?: string | string[]; properties?: Record<string, { type?: string | string[]; enum?: unknown[]; description?: string; default?: unknown }>; required?: string[] };

/** A flat form when every property is a simple scalar/enum; otherwise undefined (use the JSON editor). */
export function schemaToFields(schema: unknown): FormField[] | undefined {
  const typed = schema as Schema | undefined;
  if (!typed || typeof typed !== "object" || !typed.properties || typeof typed.properties !== "object") return typed && typed.type === "object" ? [] : undefined;
  const entries = Object.entries(typed.properties);
  if (entries.length > 12) return undefined;
  const required = new Set(Array.isArray(typed.required) ? typed.required : []);
  const fields: FormField[] = [];
  for (const [name, property] of entries) {
    if (!property || typeof property !== "object") return undefined;
    const type = Array.isArray(property.type) ? property.type.find((candidate) => candidate !== "null") : property.type;
    if (Array.isArray(property.enum) && property.enum.every((value) => typeof value === "string")) { fields.push({ name, type: "enum", required: required.has(name), description: property.description, options: property.enum as string[], defaultValue: property.default }); continue; }
    if (type === "string" || type === "number" || type === "integer" || type === "boolean") fields.push({ name, type, required: required.has(name), description: property.description, defaultValue: property.default });
    else return undefined;
  }
  return fields;
}

/** Build the arguments object from the form values; empty optional fields are omitted. Returns an error for bad numbers. */
export function argsFromForm(fields: FormField[], values: Record<string, string | boolean | undefined>): { args: Record<string, unknown>; error?: string } {
  const args: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (field.type === "boolean") { if (raw !== undefined) args[field.name] = raw === true || raw === "true"; else if (field.required) args[field.name] = false; continue; }
    const text = typeof raw === "string" ? raw : "";
    if (text === "") { if (field.required) return { args, error: `${field.name} is required.` }; continue; }
    if (field.type === "number" || field.type === "integer") {
      const value = Number(text);
      if (!Number.isFinite(value) || (field.type === "integer" && !Number.isInteger(value))) return { args, error: `${field.name} must be ${field.type === "integer" ? "a whole number" : "a number"}.` };
      args[field.name] = value;
    } else args[field.name] = text;
  }
  return { args };
}

export function parseArgsJson(text: string): { args?: Record<string, unknown>; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { args: {} };
  try {
    const value: unknown = JSON.parse(trimmed);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "Arguments must be a JSON object." };
    return { args: value as Record<string, unknown> };
  } catch (error) { return { error: `Invalid JSON: ${(error as Error).message}` }; }
}

/** Tools that are not marked read-only get a confirmation before a test call. */
export const needsConfirmation = (tool: McpTestToolInfo): boolean => tool.annotations?.readOnlyHint !== true;
export const annotationBadges = (tool: McpTestToolInfo): string[] => {
  const a = tool.annotations ?? {};
  return [a.readOnlyHint === true && "read-only", a.destructiveHint === true && "destructive", a.idempotentHint === true && "idempotent", a.openWorldHint === true && "open-world"].filter((value): value is string => !!value);
};
