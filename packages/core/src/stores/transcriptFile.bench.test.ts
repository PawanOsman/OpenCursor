/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Measurement, not a test: what one save of a long conversation costs. Skipped unless OCURSOR_BENCH=1.
 *   cd apps/vscode && OCURSOR_BENCH=1 npx vitest run ../../packages/core/src/stores/transcriptFile.bench.test.ts --execArgv=--expose-gc
 * "before" is what the store did until the journal: render the whole transcript text (BodyJson) and replace the file.
 */

import { afterAll, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BodyJson } from "./bodyJson";
import { atomicWrite } from "./durableFiles";
import { ConversationStore } from "./conversationStore";
import { journalLimits, readTranscriptSync, transcriptStats, TranscriptWriter } from "./transcriptFile";

const enabled = process.env.OCURSOR_BENCH === "1";
const roots: string[] = [];
afterAll(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const collect = (): void => { (globalThis as { gc?: () => void }).gc?.(); };
const heapMb = (): number => { collect(); return Math.round(process.memoryUsage().heapUsed / 1e6); };
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
/** A flat string of its own (padEnd and repeat build ropes that take no memory until they are written). */
const filled = (label: string, length: number, fill: string): string => label + Buffer.alloc(length - label.length, fill).toString("latin1");
function memento() {
  const values: Record<string, string> = {};
  return {
    get: <T>(key: string, fallback?: T): T | undefined => key in values ? JSON.parse(values[key]) : fallback,
    update: async (key: string, value: unknown) => { if (value === undefined) delete values[key]; else values[key] = JSON.stringify(value); },
  };
}
/** 50 M characters of tool output in the model history, and a run of 500 tool calls in the UI transcript. */
function transcript() {
  const steps: any[] = [];
  for (let i = 0; i < 500; i++) {
    steps.push({ kind: "assistant", text: "", calls: [{ id: `c${i}`, name: "Bash", arguments: "{}" }] });
    steps.push({ kind: "tool-result", callId: `c${i}`, name: "Bash", output: filled(`${i}:`, 100_000, "o"), status: "completed" });
  }
  const turns: any[] = [{ role: "user", text: "go" }, { role: "assistant", startedAt: 1, blocks: Array.from({ length: 500 }, (_, i) => ({ kind: "tool", callId: `c${i}`, name: "Bash", input: {}, status: "completed", result: filled(`${i}:`, 4_000, "r") })) }];
  return { steps, turns };
}
const small = (i: number) => ({ kind: "tool-result", callId: `n${i}`, name: "Read", output: `new output ${i} `.repeat(20), status: "completed" });

it.skipIf(!enabled)("one save of a 52 MB transcript: before and after", async () => {
  const lines: string[] = [];
  const SAVES = 30;

  // Before: the whole text, every save.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-bench-old-"));
    roots.push(root);
    const file = path.join(root, "t.json");
    const empty = heapMb();
    const { steps, turns } = transcript();
    const data = heapMb() - empty;
    const body = new BodyJson();
    await atomicWrite(file, body.render(1, "id", { turns, steps }));
    const times: number[] = [];
    let bytes = 0;
    for (let i = 0; i < SAVES; i++) {
      steps.push(small(i));
      const start = performance.now();
      const text = body.render(1, "id", { turns, steps });
      await atomicWrite(file, text);
      times.push(performance.now() - start);
      bytes = Buffer.byteLength(text);
    }
    lines.push(`before  per save: ${median(times).toFixed(1)} ms (median of ${SAVES}), ${(bytes / 1e6).toFixed(1)} MB written each`);
    lines.push(`before  heap: transcript ${data} MB, with the writer's state ${heapMb() - empty} MB`);
    void body;
  }

  // After, the writer alone (same input as "before", for the heap figure).
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-bench-writer-"));
    roots.push(root);
    const empty = heapMb();
    const { steps, turns } = transcript();
    const data = heapMb() - empty;
    const writer = new TranscriptWriter(path.join(root, "t.json"), "id");
    await writer.save({ turns, steps });
    const times: number[] = [];
    for (let i = 0; i < SAVES; i++) {
      steps.push(small(i));
      const start = performance.now();
      await writer.save({ turns, steps });
      times.push(performance.now() - start);
    }
    lines.push(`after   writer alone, per save: ${median(times).toFixed(2)} ms`);
    lines.push(`after   heap: transcript ${data} MB, with the writer's state ${heapMb() - empty} MB`);
    void writer;
    transcriptStats.appends = transcriptStats.appendBytes = transcriptStats.rewrites = transcriptStats.rewriteBytes = 0;
  }

  // After: through the store, as a run saves.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-bench-new-"));
    roots.push(root);
    const context = { workspaceState: memento(), globalState: memento(), storageUri: { fsPath: root } };
    const empty = heapMb();
    const { steps, turns } = transcript();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    let start = performance.now();
    await store.update(conversation.id, { turns, steps });
    await store.flush();
    lines.push(`after   first save (whole file, streamed, fsync): ${(performance.now() - start).toFixed(0)} ms, ${(transcriptStats.rewriteBytes / 1e6).toFixed(1)} MB`);
    transcriptStats.appends = transcriptStats.appendBytes = transcriptStats.rewrites = transcriptStats.rewriteBytes = 0;
    const times: number[] = [];
    for (let i = 0; i < SAVES; i++) {
      steps.push(small(i));
      start = performance.now();
      await store.update(conversation.id, { turns, steps });
      times.push(performance.now() - start);
    }
    await store.flush();
    expect(transcriptStats.rewrites).toBe(0);
    lines.push(`after   per save: ${median(times).toFixed(2)} ms (median of ${SAVES}), ${Math.round(transcriptStats.appendBytes / transcriptStats.appends)} bytes written each`);
    lines.push(`after   heap through the store: caller's transcript, the store's private copy and the writer's state ${heapMb() - empty} MB`);
    // A new base once the journal is large: force one and time it.
    Object.assign(journalLimits, { minBytes: 0, baseFraction: 0 });
    steps.push(small(999));
    start = performance.now();
    await store.update(conversation.id, { turns, steps });
    await store.flush();
    lines.push(`after   a save that writes a new base: ${(performance.now() - start).toFixed(0)} ms, ${(transcriptStats.rewriteBytes / 1e6).toFixed(1)} MB`);
    Object.assign(journalLimits, { minBytes: 512 * 1024, baseFraction: 0.5 });
    const dir = path.join(root, "conversations");
    start = performance.now();
    const read = readTranscriptSync(path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith(".json"))!));
    lines.push(`after   load: ${(performance.now() - start).toFixed(0)} ms (${(read.body.steps as unknown[]).length} steps)`);
  }
  console.log(`\n${lines.join("\n")}\n(gc ${typeof (globalThis as { gc?: unknown }).gc === "function" ? "available" : "not available: heap figures include garbage"})`);
}, 600_000);
