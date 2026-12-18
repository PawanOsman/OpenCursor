/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ConversationStore } from "./conversationStore";
import { BodyJson } from "./bodyJson";
import { readTranscriptSync, transcriptStats } from "./transcriptFile";
import type { Step } from "../agent/types";
import type { Turn } from "../shared/turns";

const roots: string[] = [];
const resetWrites = () => { transcriptStats.appends = transcriptStats.appendBytes = transcriptStats.rewrites = transcriptStats.rewriteBytes = 0; };
afterEach(() => { vi.restoreAllMocks(); resetWrites(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function memento() {
  const values: Record<string, string> = {};
  return {
    get: <T>(key: string, fallback?: T): T | undefined => key in values ? JSON.parse(values[key]) : fallback,
    update: async (key: string, value: unknown) => { if (value === undefined) delete values[key]; else values[key] = JSON.stringify(value); },
  };
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-perf-"));
  roots.push(root);
  return { context: { workspaceState: memento(), globalState: memento(), storageUri: { fsPath: root } }, dir: path.join(root, "conversations") };
}
/** Transcript saves that reached the disk: journal appends plus whole-file writes. */
const bodyWrites = () => transcriptStats.appends + transcriptStats.rewrites;
/** The transcript as any reader sees it: the base file with its journal applied. */
const savedBody = (dir: string) => readTranscriptSync(path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith(".json"))!)).body as any;
const toolStep = (i: number, extra: Partial<Extract<Step, { kind: "tool-result" }>> = {}): Step[] => [
  { kind: "assistant", text: "", calls: [{ id: `c${i}`, name: "Read", arguments: "{}" }] },
  { kind: "tool-result", callId: `c${i}`, name: "Read", output: `output ${i} `.repeat(200), status: "completed", ...extra },
];
const turnsOf = (n: number): Turn[] => [
  { role: "user", text: "go" },
  { role: "assistant", startedAt: 1, blocks: Array.from({ length: n }, (_, i) => ({ kind: "tool" as const, callId: `c${i}`, name: "Read", input: {}, status: "completed" as const, result: `result ${i}` })) },
];

it("does not rewrite the transcript for run events, and writes them with the next save or flush", async () => {
  const { context, dir } = fixture();
  const store = new ConversationStore(context as any);
  const conversation = await store.create();
  await store.update(conversation.id, { turns: turnsOf(2), steps: [{ kind: "user", text: "go" }] });
  await store.flush();
  resetWrites();
  for (let i = 0; i < 50; i++) await store.appendRunEvent(conversation.id, { runId: "r", type: "tool-result", at: i, data: { callId: `c${i}` } });
  expect(bodyWrites()).toBe(0);
  expect(store.peek(conversation.id)!.runEvents).toHaveLength(50);
  await store.flush();
  // One journal entry holding the events; the transcript itself is not written again.
  expect(transcriptStats).toMatchObject({ appends: 1, rewrites: 0 });
  const saved = savedBody(dir);
  expect(saved.runEvents).toHaveLength(50);
  expect(saved.turns).toHaveLength(2);
});

it("a regular save carries pending run events; large event payloads are cut down to their size", async () => {
  const { context } = fixture();
  const store = new ConversationStore(context as any);
  const conversation = await store.create();
  await store.appendRunEvent(conversation.id, { runId: "r", type: "tool-result", at: 1, data: { callId: "a", output: "x".repeat(100_000) } });
  await store.update(conversation.id, { turns: turnsOf(1) });
  await store.flush();
  expect(bodyWrites()).toBe(1);
  const event = store.peek(conversation.id)!.runEvents![0];
  expect(event.data).toEqual({ truncated: true, chars: expect.any(Number) });
});

it("rewrites the transcript file with the lazily appended events after a timeout even without another save", async () => {
  vi.useFakeTimers();
  try {
    const { context } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    await store.appendRunEvent(conversation.id, { runId: "r", type: "run-start", at: 1, data: { workspaceRoot: "/w" } });
    expect(bodyWrites()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_500);
    await store.flush();
    expect(bodyWrites()).toBeGreaterThanOrEqual(1);
  } finally { vi.useRealTimers(); }
});

it("get copies the whole transcript, peek hands out the stored one without copying", async () => {
  const { context } = fixture();
  const store = new ConversationStore(context as any);
  const conversation = await store.create();
  await store.update(conversation.id, { turns: turnsOf(300), steps: Array.from({ length: 300 }, (_, i) => toolStep(i)).flat() });
  const clone = vi.spyOn(globalThis, "structuredClone");
  const peeked = store.peek(conversation.id)!;
  expect(store.peek(conversation.id)).toBe(peeked);
  expect(store.has(conversation.id)).toBe(true);
  expect(store.getMetadata(conversation.id)?.id).toBe(conversation.id);
  // metadata copies only the small record, never the transcript
  expect(clone.mock.calls.every(([value]) => value != null && typeof value === "object" && !("turns" in value) && !("steps" in value))).toBe(true);
  clone.mockClear();
  const copy = store.get(conversation.id)!;
  expect(clone).toHaveBeenCalled();
  expect(copy.steps).not.toBe(peeked.steps);
  expect(copy.steps).toEqual(peeked.steps);
});

it("saves an unchanged history without cloning or re-serializing it while only the text streams", async () => {
  const { context } = fixture();
  const store = new ConversationStore(context as any);
  const conversation = await store.create();
  const steps: Step[] = Array.from({ length: 400 }, (_, i) => toolStep(i)).flat();
  const contextState = { todos: [{ id: "1", content: "t", status: "pending" }] } as any;
  await store.update(conversation.id, { turns: turnsOf(5), steps, contextState });
  await store.flush();
  resetWrites();
  const clone = vi.spyOn(globalThis, "structuredClone");
  const stringify = vi.spyOn(JSON, "stringify");
  let turns = turnsOf(5);
  for (let i = 0; i < 10; i++) {
    turns = [...turns.slice(0, -1), { ...turns[turns.length - 1], blocks: [...(turns[turns.length - 1] as any).blocks, { kind: "text", text: `token ${i}` }] } as Turn];
    // The caller hands over its live, unchanged history array and a fresh snapshot of the context each time.
    await store.update(conversation.id, { turns, steps, contextState: { ...contextState } });
  }
  await store.flush();
  expect(bodyWrites()).toBeGreaterThanOrEqual(1);
  expect(transcriptStats.rewrites).toBe(0);
  // Cloning: only new turns (never the 800 step entries); serializing: no step is stringified again.
  const cloned = clone.mock.calls.map(([value]) => value as any);
  expect(cloned.some((value) => value?.kind === "tool-result" || value?.kind === "assistant" && "calls" in value)).toBe(false);
  const stringified = stringify.mock.calls.map(([value]) => value as any);
  expect(stringified.some((value) => value?.kind === "tool-result")).toBe(false);
  expect(savedBody(fixtureDir(context)).steps).toHaveLength(800);
});
function fixtureDir(context: { storageUri: { fsPath: string } }) { return path.join(context.storageUri.fsPath, "conversations"); }

it("appends one step to a long history by serializing only that step", () => {
  const body = new BodyJson();
  const steps: Step[] = Array.from({ length: 1000 }, (_, i) => toolStep(i)).flat();
  const first = body.render(1, "id", { turns: turnsOf(3), steps });
  expect(body.last.steps).toBe(2000);
  steps.push(...toolStep(1000));
  const second = body.render(1, "id", { turns: turnsOf(3), steps });
  expect(body.last.steps).toBe(2);
  expect(JSON.parse(second).steps).toHaveLength(2002);
  expect(JSON.parse(first).steps).toHaveLength(2000);
  body.render(1, "id", { turns: turnsOf(3), steps });
  expect(body.last.steps).toBe(0);
});

it("writes only the newest images to disk and keeps the rest of the step", () => {
  const body = new BodyJson();
  const image = { mime: "image/png", base64: "QUJD".repeat(1000) };
  const steps: Step[] = Array.from({ length: 9 }, (_, i) => toolStep(i, { image, name: i % 2 ? "BrowserScreenshot" : "Computer" })).flat();
  const saved = JSON.parse(body.render(1, "id", { turns: [], steps })).steps as Step[];
  const results = saved.filter((step) => step.kind === "tool-result") as Extract<Step, { kind: "tool-result" }>[];
  expect(results.filter((step) => step.image)).toHaveLength(4);
  expect(results.slice(-4).every((step) => step.image)).toBe(true);
  expect(results[0].image).toBeUndefined();
  expect(results[0].output).toMatch(/\[earlier (screenshot|image) omitted\]$/);
  // The lossless copy in memory is untouched
  expect(steps.filter((step) => step.kind === "tool-result" && step.image)).toHaveLength(9);
});

it("clips the saved output of finished subagents but not of running ones", () => {
  const body = new BodyJson();
  const history = (): Step[] => [{ kind: "user", text: "q" }, { kind: "assistant", text: "", calls: [{ id: "x", name: "Read", arguments: "{}" }] }, { kind: "tool-result", callId: "x", name: "Read", output: "y".repeat(50_000), status: "completed", image: { mime: "image/png", base64: "QUJD" } }];
  const agents = [
    { id: "a", title: "done", model: "m", readonly: true, status: "completed", history: history(), mailbox: [], updatedAt: 1 },
    { id: "b", title: "busy", model: "m", readonly: true, status: "running", history: history(), mailbox: [], updatedAt: 1 },
  ] as any;
  const saved = JSON.parse(body.render(1, "id", { turns: [], steps: [], contextState: { agents } })).contextState.agents;
  expect(saved[0].history[2].output.length).toBeLessThan(5_000);
  expect(saved[0].history[2].image).toBeUndefined();
  expect(saved[0].history).toHaveLength(3);
  expect(saved[1].history[2].output).toHaveLength(50_000);
});

it("keeps the context checkpoint steps incremental", () => {
  const body = new BodyJson();
  const steps: Step[] = Array.from({ length: 500 }, (_, i) => toolStep(i)).flat();
  const state = { checkpoint: { version: 1 as const, throughStep: 1000, prefixDigest: "d", steps: [...steps] } };
  body.render(1, "id", { turns: [], steps, contextState: state });
  expect(body.last.checkpointSteps).toBe(1000);
  body.render(1, "id", { turns: [], steps, contextState: { ...state, todos: [{ id: "1", content: "c", status: "pending" } as any] } });
  expect(body.last.checkpointSteps).toBe(0);
  const text = body.render(1, "id", { turns: [], steps, contextState: state });
  expect(JSON.parse(text).contextState.checkpoint.steps).toHaveLength(1000);
});

it("isolates the stored transcript from later edits of objects the caller handed over", async () => {
  const { context } = fixture();
  const store = new ConversationStore(context as any);
  const conversation = await store.create();
  const steps: Step[] = [{ kind: "user", text: "original" }];
  const pending = store.update(conversation.id, { steps });
  (steps[0] as any).text = "edited by the caller";
  steps.push({ kind: "user", text: "more" });
  await pending;
  expect(store.peek(conversation.id)!.steps).toEqual([{ kind: "user", text: "original" }]);
});

it("reads a conversation that is only on disk without blocking, then saves over it", async () => {
  const { context } = fixture();
  const first = new ConversationStore(context as any);
  const conversation = await first.create();
  await first.update(conversation.id, { turns: turnsOf(3), steps: [{ kind: "user", text: "go" }] });
  await first.flush();
  const state = context.workspaceState;
  const reopened = new ConversationStore({ ...context, workspaceState: { get: state.get.bind(state), update: state.update.bind(state) } } as any);
  expect(reopened.isUnloaded(conversation.id)).toBe(true);
  const loading = reopened.preload(conversation.id);
  // The read is asynchronous: nothing is in memory when preload() returns control.
  expect(reopened.isUnloaded(conversation.id)).toBe(true);
  await loading;
  expect(reopened.isUnloaded(conversation.id)).toBe(false);
  expect(reopened.peek(conversation.id)!.steps).toEqual([{ kind: "user", text: "go" }]);
});
