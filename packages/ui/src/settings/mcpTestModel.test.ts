/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { annotationBadges, argsFromForm, initialTestState, MAX_LOG_LINES, needsConfirmation, parseArgsJson, schemaToFields, stepStates, testReducer } from "./mcpTestModel";

const id = "test-0001";
describe("testReducer", () => {
  it("tracks phases, logs and a successful result", () => {
    let state = testReducer(initialTestState(), { type: "start" });
    state = testReducer(state, { type: "event", event: { type: "mcpTestPhase", testId: id, phase: "spawning" } });
    state = testReducer(state, { type: "event", event: { type: "mcpTestLog", testId: id, stream: "stderr", text: "a\nb", at: 1 } });
    state = testReducer(state, { type: "event", event: { type: "mcpTestPhase", testId: id, phase: "initialize" } });
    expect(state.status).toBe("running");
    expect(state.log.map((line) => [line.stream, line.text])).toEqual([["stderr", "a"], ["stderr", "b"]]);
    expect(stepStates(state, "stdio").map((step) => step.state)).toEqual(["done", "active", "pending", "pending", "pending"]);
    state = testReducer(state, { type: "event", event: { type: "mcpTestResult", testId: id, ok: true, summary: { tools: [{ name: "t" }], elapsedMs: 5 } } });
    expect(state.status).toBe("ok");
    expect(stepStates(state, "stdio").find((step) => step.id === "prompts")?.state).toBe("skipped");
  });
  it("records a failure at the phase it happened", () => {
    let state = testReducer(initialTestState(), { type: "start" });
    state = testReducer(state, { type: "event", event: { type: "mcpTestPhase", testId: id, phase: "connecting" } });
    state = testReducer(state, { type: "event", event: { type: "mcpTestResult", testId: id, ok: false, failure: { kind: "network", title: "t", hint: "h" }, logTail: "x" } });
    expect(state.status).toBe("failed");
    expect(stepStates(state, "http").map((step) => step.state)[0]).toBe("failed");
  });
  it("caps the log and tracks calls", () => {
    let state = testReducer(initialTestState(), { type: "start" });
    state = testReducer(state, { type: "event", event: { type: "mcpTestLog", testId: id, stream: "stdout", text: Array.from({ length: MAX_LOG_LINES + 50 }, (_, i) => `l${i}`).join("\n"), at: 1 } });
    expect(state.log).toHaveLength(MAX_LOG_LINES);
    expect(state.log[state.log.length - 1].text).toBe(`l${MAX_LOG_LINES + 49}`);
    state = testReducer(state, { type: "call", callId: "c1", tool: "echo" });
    expect(state.calls.c1.running).toBe(true);
    state = testReducer(state, { type: "event", event: { type: "mcpTestCallResult", testId: id, callId: "c1", ok: true, text: "hi", elapsedMs: 3 } });
    expect(state.calls.c1).toMatchObject({ running: false, ok: true, text: "hi", tool: "echo" });
  });
});

describe("tool argument forms", () => {
  const schema = { type: "object", properties: { text: { type: "string", description: "t" }, n: { type: "integer" }, f: { type: "number" }, on: { type: "boolean" }, mode: { enum: ["a", "b"] } }, required: ["text"] };
  it("builds fields for flat schemas and refuses nested ones", () => {
    expect(schemaToFields(schema)?.map((f) => [f.name, f.type, f.required])).toEqual([["text", "string", true], ["n", "integer", false], ["f", "number", false], ["on", "boolean", false], ["mode", "enum", false]]);
    expect(schemaToFields({ type: "object", properties: { nested: { type: "object" } } })).toBeUndefined();
    expect(schemaToFields({ type: "object" })).toEqual([]);
    expect(schemaToFields(undefined)).toBeUndefined();
    expect(schemaToFields({ type: "object", properties: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`p${i}`, { type: "string" }])) })).toBeUndefined();
  });
  it("coerces values, omits empty optionals and reports errors", () => {
    const fields = schemaToFields(schema)!;
    expect(argsFromForm(fields, { text: "hi", n: "4", f: "1.5", on: true, mode: "b" }).args).toEqual({ text: "hi", n: 4, f: 1.5, on: true, mode: "b" });
    expect(argsFromForm(fields, { text: "hi" }).args).toEqual({ text: "hi" });
    expect(argsFromForm(fields, {}).error).toMatch(/text is required/);
    expect(argsFromForm(fields, { text: "x", n: "1.5" }).error).toMatch(/whole number/);
    expect(argsFromForm(fields, { text: "x", f: "abc" }).error).toMatch(/number/);
  });
  it("parses JSON arguments", () => {
    expect(parseArgsJson("").args).toEqual({});
    expect(parseArgsJson('{"a":1}').args).toEqual({ a: 1 });
    expect(parseArgsJson("[1]").error).toMatch(/object/);
    expect(parseArgsJson("{").error).toMatch(/Invalid JSON/);
  });
  it("annotation helpers", () => {
    expect(needsConfirmation({ name: "x", annotations: { readOnlyHint: true } })).toBe(false);
    expect(needsConfirmation({ name: "x" })).toBe(true);
    expect(annotationBadges({ name: "x", annotations: { readOnlyHint: true, idempotentHint: true } })).toEqual(["read-only", "idempotent"]);
  });
});
