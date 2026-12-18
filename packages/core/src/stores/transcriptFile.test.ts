/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { BODY_VERSION, journalFile, journalLimits, readTranscript, readTranscriptSync, removeTranscript, transcriptStats, TranscriptWriter, type TranscriptParts } from "./transcriptFile";
import { ConversationStore } from "./conversationStore";

const roots: string[] = [];
const limits = { ...journalLimits };
const resetStats = () => { transcriptStats.appends = transcriptStats.appendBytes = transcriptStats.rewrites = transcriptStats.rewriteBytes = 0; };
beforeEach(resetStats);
afterEach(() => { Object.assign(journalLimits, limits); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function tempFile(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-transcript-"));
  roots.push(root);
  return path.join(root, "t.json");
}
type Parts = { turns: any[]; steps: any[]; contextState?: any; runEvents?: any[] };
/** What a reader must return for `parts`: the same data after a trip through JSON. */
const plain = (parts: Parts) => JSON.parse(JSON.stringify({ turns: parts.turns, steps: parts.steps, contextState: parts.contextState, runEvents: parts.runEvents }));
function onDisk(file: string) {
  const read = readTranscriptSync(file);
  const { turns, steps, contextState, runEvents } = read.body as Parts;
  return { read, parts: JSON.parse(JSON.stringify({ turns, steps, contextState, runEvents })) };
}
const step = (i: number, size = 20) => ({ kind: "tool-result", callId: `c${i}`, name: "Read", output: `out ${i} `.repeat(size), status: "completed" });
const tool = (i: number, extra: object = {}) => ({ kind: "tool", callId: `c${i}`, name: "Read", input: {}, status: "completed", result: `result ${i}`, ...extra });
const frameOf = (payload: string) => { const data = Buffer.from(payload, "utf8"); return Buffer.concat([Buffer.from(`${createHash("sha256").update(data).digest("hex").slice(0, 16)} ${data.length} `), data, Buffer.from("\n")]); };
/** Byte offsets at which each journal frame ends (frame 0 is the header). */
function frameEnds(journal: Buffer): number[] {
  const ends: number[] = [];
  for (let at = 0; at < journal.length;) {
    const space = journal.indexOf(0x20, at + 17);
    const length = Number(journal.toString("latin1", at + 17, space));
    at = space + 1 + length + 1;
    ends.push(at);
  }
  return ends;
}

describe("journal records", () => {
  /** Saves `next` and checks that it was appended (not rewritten) and reads back equal. */
  async function appended(writer: TranscriptWriter, file: string, next: Parts, expectAppend = true): Promise<string> {
    const before = { ...transcriptStats };
    const size = fs.existsSync(journalFile(file)) ? fs.statSync(journalFile(file)).size : 0;
    await writer.save(next as TranscriptParts);
    if (expectAppend) expect({ appends: transcriptStats.appends - before.appends, rewrites: transcriptStats.rewrites - before.rewrites }).toEqual({ appends: 1, rewrites: 0 });
    const { read, parts } = onDisk(file);
    expect(read.tail).toBe("clean");
    expect(parts).toEqual(plain(next));
    return fs.readFileSync(journalFile(file)).toString("utf8", size);
  }
  async function started(parts: Parts) {
    const file = tempFile();
    const writer = new TranscriptWriter(file, "conv");
    await writer.save(parts as TranscriptParts);
    expect(transcriptStats.rewrites).toBe(1);
    expect(fs.existsSync(journalFile(file))).toBe(false);
    expect(onDisk(file).parts).toEqual(plain(parts));
    return { file, writer };
  }

  it("writes a base file that an ordinary JSON reader understands, marked with the version and a generation", async () => {
    const parts: Parts = { turns: [{ role: "user", text: "hi" }, { role: "assistant", blocks: [tool(1)], startedAt: 1 }], steps: [step(1)], contextState: {}, runEvents: [{ runId: "r", type: "run-start", at: 1 }] };
    const { file } = await started(parts);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(raw).toMatchObject({ version: BODY_VERSION, id: "conv", gen: expect.any(String), ...plain(parts) });
  });

  it("appends steps, replaces one in the middle, truncates and appends again", async () => {
    let parts: Parts = { turns: [], steps: [step(0), step(1), step(2)] };
    const { file, writer } = await started(parts);
    parts = { ...parts, steps: [...parts.steps, step(3), step(4)] };
    const text = await appended(writer, file, parts);
    // Only the new steps are in the record.
    expect(text).toContain("out 3 ");
    expect(text).not.toContain("out 2 ");
    parts = { ...parts, steps: parts.steps.map((s, i) => i === 1 ? { ...s, output: "replaced" } : s) };
    const replaced = await appended(writer, file, parts);
    expect(replaced).toContain("replaced");
    expect(replaced).not.toContain("out 0 ");
    expect(replaced).not.toContain("out 4 ");
    // A revert: the history is cut, then grows differently.
    parts = { ...parts, steps: [...parts.steps.slice(0, 2), step(9)] };
    await appended(writer, file, parts);
    parts = { ...parts, steps: [] };
    await appended(writer, file, parts);
    parts = { ...parts, steps: [step(10)] };
    await appended(writer, file, parts);
  });

  it("removes entries from the front and the middle without writing the ones that stay", async () => {
    const events = Array.from({ length: 30 }, (_, i) => ({ runId: "r", type: i % 3 ? "tool" : "queue.finished", at: i, data: `event-${i}-` }));
    let parts: Parts = { turns: [], steps: [], runEvents: events };
    const { file, writer } = await started(parts);
    parts = { ...parts, runEvents: [...events.slice(5), { runId: "r", type: "tool", at: 99, data: "event-new-" }] };
    const text = await appended(writer, file, parts);
    expect(text).toContain("event-new-");
    expect(text).not.toContain("event-20-");
    parts = { ...parts, runEvents: parts.runEvents!.filter((event) => !event.type.startsWith("queue.")) };
    const filtered = await appended(writer, file, parts);
    expect(filtered).not.toContain("event-");
  });

  it("creates and removes the run events and the context state", async () => {
    let parts: Parts = { turns: [], steps: [step(0)] };
    const { file, writer } = await started(parts);
    parts = { ...parts, runEvents: [{ runId: "r", type: "a", at: 1 }], contextState: { todos: [{ id: "1", content: "x", status: "pending" }] } };
    await appended(writer, file, parts);
    parts = { ...parts, contextState: {} };
    await appended(writer, file, parts);
    parts = { turns: parts.turns, steps: parts.steps };
    await appended(writer, file, parts);
    expect(onDisk(file).read.body).not.toHaveProperty("contextState");
    expect(onDisk(file).read.body).not.toHaveProperty("runEvents");
    parts = { ...parts, runEvents: [], contextState: null };
    await appended(writer, file, parts);
  });

  it("changes the live turn block by block: a new block, a replaced block, a changed turn field, a subagent's block", async () => {
    const blocks = Array.from({ length: 12 }, (_, i) => tool(i, { result: `big-result-${i}-`.repeat(50) }));
    let parts: Parts = { turns: [{ role: "user", text: "go" }, { role: "assistant", startedAt: 1, blocks }], steps: [] };
    const { file, writer } = await started(parts);
    const live = (change: (turn: any) => any): Parts => ({ ...parts, turns: [...parts.turns.slice(0, -1), change(parts.turns[parts.turns.length - 1])] });
    parts = live((turn) => ({ ...turn, blocks: [...turn.blocks, { kind: "text", text: "streamed" }] }));
    let text = await appended(writer, file, parts);
    expect(text).toContain("streamed");
    expect(text).not.toContain("big-result-");
    parts = live((turn) => ({ ...turn, blocks: [...turn.blocks.slice(0, -1), { kind: "text", text: "streamed more" }] }));
    text = await appended(writer, file, parts);
    expect(text).not.toContain("big-result-");
    parts = live((turn) => ({ ...turn, blocks: turn.blocks.map((block: any, i: number) => i === 4 ? { ...block, status: "failed" } : block) }));
    text = await appended(writer, file, parts);
    expect(text).toContain("big-result-4-");
    expect(text).not.toContain("big-result-3-");
    // The turn itself changes (it ends), its blocks do not.
    parts = live((turn) => ({ ...turn, endedAt: 7, usage: { input: 1 } }));
    text = await appended(writer, file, parts);
    expect(text).toContain("endedAt");
    expect(text).not.toContain("big-result-");
    // A subagent: a tool block holding blocks of its own.
    const sub = Array.from({ length: 6 }, (_, i) => tool(100 + i, { result: `sub-result-${i}-`.repeat(20) }));
    parts = live((turn) => ({ ...turn, blocks: [...turn.blocks, tool(50, { name: "Task", subBlocks: sub })] }));
    await appended(writer, file, parts);
    parts = live((turn) => ({ ...turn, blocks: turn.blocks.map((block: any) => block.subBlocks ? { ...block, subBlocks: [...block.subBlocks, { kind: "text", text: "sub streamed" }] } : block) }));
    text = await appended(writer, file, parts);
    expect(text).toContain("sub streamed");
    expect(text).not.toContain("sub-result-");
    parts = live((turn) => ({ ...turn, blocks: turn.blocks.map((block: any) => block.subBlocks ? { ...block, status: "failed", subBlocks: block.subBlocks.slice(0, 3) } : block) }));
    text = await appended(writer, file, parts);
    expect(text).not.toContain("sub-result-");
    // A new turn after it, then the transcript is cut back (edit of an earlier message).
    parts = { ...parts, turns: [...parts.turns, { role: "user", text: "next" }, { role: "assistant", blocks: [], startedAt: 9 }] };
    await appended(writer, file, parts);
    parts = { ...parts, turns: [parts.turns[0], { role: "user", text: "edited" }] };
    await appended(writer, file, parts);
  });

  it("keeps the context state's long lists out of small changes: checkpoint steps and agent histories", async () => {
    const history = (label: string, n: number) => Array.from({ length: n }, (_, i) => ({ kind: "user", text: `${label}-history-${i}-` }));
    const agent = (id: string, n: number, extra: object = {}) => ({ id, title: id, model: "m", readonly: true, status: "running", history: history(id, n), mailbox: [], updatedAt: 1, ...extra });
    const checkpoint = { version: 1, throughStep: 4, prefixDigest: "d", steps: Array.from({ length: 6 }, (_, i) => ({ kind: "user", text: `checkpoint-step-${i}-` })) };
    let parts: Parts = { turns: [], steps: [], contextState: { checkpoint, agents: [agent("a", 5), agent("b", 5)], todos: [] } };
    const { file, writer } = await started(parts);
    const context = (change: (state: any) => any): Parts => ({ ...parts, contextState: change(parts.contextState) });
    // A small field changes: none of the lists is written.
    parts = context((state) => ({ ...state, todos: [{ id: "1", content: "todo", status: "pending" }] }));
    let text = await appended(writer, file, parts);
    expect(text).toContain("todo");
    expect(text).not.toMatch(/history-|checkpoint-step-/);
    // One agent's history grows.
    parts = context((state) => ({ ...state, agents: state.agents.map((a: any) => a.id === "b" ? { ...a, history: [...a.history, { kind: "user", text: "b-new-entry" }] } : { ...a }) }));
    text = await appended(writer, file, parts);
    expect(text).toContain("b-new-entry");
    expect(text).not.toMatch(/history-|checkpoint-step-/);
    // The checkpoint advances: its fields change and its steps grow.
    parts = context((state) => ({ ...state, checkpoint: { ...state.checkpoint, throughStep: 9, steps: [...state.checkpoint.steps, { kind: "user", text: "checkpoint-added" }] } }));
    text = await appended(writer, file, parts);
    expect(text).toContain("checkpoint-added");
    expect(text).not.toMatch(/history-|checkpoint-step-/);
    // Agents are reordered, one is added, one changes a field: histories that exist are moved, not written.
    parts = context((state) => ({ ...state, agents: [agent("c", 2), { ...state.agents[1], status: "completed" }, state.agents[0]] }));
    text = await appended(writer, file, parts);
    expect(text).toContain("c-history-1-");
    expect(text).not.toMatch(/[ab]-history-|checkpoint-step-/);
    // One agent is removed, the checkpoint is replaced by another one, then dropped.
    parts = context((state) => ({ ...state, agents: [state.agents[2], state.agents[0]], checkpoint: { version: 1, throughStep: 1, prefixDigest: "e", steps: [{ kind: "user", text: "other" }] } }));
    await appended(writer, file, parts);
    parts = context((state) => ({ agents: state.agents }));
    await appended(writer, file, parts);
    // Two agents sharing an id cannot be told apart: their histories are written with the rest.
    parts = context(() => ({ agents: [agent("x", 2), agent("x", 3)] }));
    await appended(writer, file, parts);
    parts = context((state) => ({ agents: [state.agents[1], { ...state.agents[0], history: [...state.agents[0].history, { kind: "user", text: "dup" }] }] }));
    await appended(writer, file, parts);
    parts = context(() => ({ agents: [agent("x", 1)] }));
    await appended(writer, file, parts);
  });

  it("writes nothing when nothing changed, even when every object is a new copy", async () => {
    const parts: Parts = { turns: [{ role: "user", text: "go" }, { role: "assistant", blocks: [tool(1), tool(2, { subBlocks: [tool(3)] })] }], steps: [step(1), step(2)], contextState: { agents: [{ id: "a", history: [step(5)], mailbox: [] }], checkpoint: { version: 1, steps: [step(6)] } }, runEvents: [{ runId: "r", type: "x", at: 1 }] };
    const { file, writer } = await started(parts);
    await writer.save({ ...parts } as TranscriptParts);
    await writer.save(structuredClone(parts) as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    expect(fs.existsSync(journalFile(file))).toBe(false);
    // After the copies, a real change still costs only that change.
    const next = structuredClone(parts);
    next.steps.push(step(3));
    const text = await appended(writer, file, next);
    expect(text).not.toContain("out 1 ");
  });

  it("keeps text with line breaks, quotes, astral characters and lone surrogates intact", async () => {
    let parts: Parts = { turns: [], steps: [] };
    const { file, writer } = await started(parts);
    const odd = "line\nbreak\r\n \"quoted\" \\ tab\t   \u{1F600} lone\uD83D end \u0000";
    parts = { turns: [{ role: "user", text: odd }], steps: [{ kind: "user", text: odd }], contextState: { note: odd }, runEvents: [{ runId: odd, type: "t", at: 1 }] };
    await appended(writer, file, parts);
    expect((onDisk(file).read.body as any).steps[0].text).toBe(odd);
    // One frame per line.
    expect(fs.readFileSync(journalFile(file), "utf8").trimEnd().split("\n")).toHaveLength(2);
  });

  it("reads the same transcript synchronously and asynchronously", async () => {
    let parts: Parts = { turns: [{ role: "user", text: "a" }], steps: [step(0)] };
    const { file, writer } = await started(parts);
    parts = { ...parts, steps: [...parts.steps, step(1)], runEvents: [{ runId: "r", type: "run-start", at: 1, data: { workspaceRoot: "/w" } }] };
    await appended(writer, file, parts);
    const asynchronous = await readTranscript(file);
    expect(asynchronous.body).toEqual(readTranscriptSync(file).body);
    expect(asynchronous.disk).toEqual(readTranscriptSync(file).disk);
    expect(asynchronous.journalRecords).toBe(1);
  });
});

describe("random histories", () => {
  /** Deterministic generator: a failure can be replayed from its seed. */
  function random(seed: number) {
    let state = seed >>> 0;
    const next = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(items: T[]): T => items[Math.floor(next() * items.length)] };
  }
  function mutate(parts: Parts, r: ReturnType<typeof random>, n: number): Parts {
    const text = () => `t${n}-${"x".repeat(r.int(40))}`;
    const lastAssistant = parts.turns.length && parts.turns[parts.turns.length - 1].role === "assistant";
    const liveTurn = (change: (turn: any) => any): Parts => lastAssistant ? { ...parts, turns: [...parts.turns.slice(0, -1), change(parts.turns[parts.turns.length - 1])] } : { ...parts, turns: [...parts.turns, { role: "assistant", blocks: [], startedAt: n }] };
    const context = (change: (state: any) => any): Parts => ({ ...parts, contextState: change(parts.contextState ?? {}) });
    switch (r.int(24)) {
      case 0: case 1: case 2: return { ...parts, steps: [...parts.steps, { kind: "user", text: text() }] };
      case 3: return parts.steps.length ? { ...parts, steps: parts.steps.map((s, i) => i === r.int(parts.steps.length) ? { ...s, text: text() } : s) } : parts;
      case 4: return { ...parts, steps: parts.steps.slice(0, r.int(parts.steps.length + 1)) };
      case 5: return { ...parts, steps: parts.steps.filter(() => r.int(4) > 0) };
      case 6: return { ...parts, turns: [...parts.turns, { role: "user", text: text() }] };
      case 7: case 8: case 9: return liveTurn((turn) => ({ ...turn, blocks: [...turn.blocks, r.int(3) ? { kind: "text", text: text() } : { kind: "tool", callId: `c${n}`, name: "Task", subBlocks: [{ kind: "text", text: text() }] }] }));
      case 10: return liveTurn((turn) => ({ ...turn, blocks: turn.blocks.map((block: any, i: number) => i === r.int(turn.blocks.length) ? { ...block, text: text() } : block) }));
      case 11: return liveTurn((turn) => ({ ...turn, blocks: turn.blocks.map((block: any) => block.subBlocks && r.int(2) ? { ...block, status: text(), subBlocks: r.int(3) ? [...block.subBlocks, { kind: "text", text: text() }] : block.subBlocks.slice(1) } : block) }));
      case 12: return liveTurn((turn) => ({ ...turn, endedAt: n, blocks: r.int(2) ? turn.blocks : turn.blocks.slice(0, r.int(turn.blocks.length + 1)) }));
      case 13: return { ...parts, turns: parts.turns.slice(0, r.int(parts.turns.length + 1)) };
      case 14: return { ...parts, runEvents: [...(parts.runEvents ?? []).slice(r.int(3)), { runId: "r", type: text(), at: n }] };
      case 15: return r.int(4) ? parts : { turns: parts.turns, steps: parts.steps, contextState: parts.contextState };
      case 16: return context((state) => ({ ...state, todos: [{ id: text() }] }));
      case 17: return context((state) => ({ ...state, agents: [...(state.agents ?? []), { id: r.int(6) ? `a${n}` : "same", title: text(), history: [{ kind: "user", text: text() }], mailbox: [] }] }));
      case 18: return context((state) => ({ ...state, agents: (state.agents ?? []).map((agent: any) => r.int(2) ? { ...agent, history: [...agent.history, { kind: "user", text: text() }] } : { ...agent, title: text() }) }));
      case 19: return context((state) => state.agents?.length ? { ...state, agents: r.int(2) ? [...state.agents].reverse() : state.agents.filter(() => r.int(3) > 0) } : state);
      case 20: return context((state) => ({ ...state, checkpoint: state.checkpoint && r.int(4) ? { ...state.checkpoint, throughStep: n, steps: r.int(3) ? [...state.checkpoint.steps, { kind: "user", text: text() }] : state.checkpoint.steps.slice(r.int(2)) } : { version: 1, throughStep: n, prefixDigest: text(), steps: [{ kind: "user", text: text() }] } }));
      case 21: return context((state) => { const { checkpoint: _checkpoint, ...rest } = state; return r.int(3) ? rest : undefined; });
      // Every object replaced by an equal copy (what a restart, or a caller that clones, looks like).
      case 22: return structuredClone(parts);
      default: return { ...parts, steps: [...parts.steps, { kind: "tool-result", callId: `c${n}`, output: text() }], turns: liveTurn((turn) => ({ ...turn, blocks: [...turn.blocks, { kind: "text", text: text() }] })).turns };
    }
  }

  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`reads back every saved state (seed ${seed})`, async () => {
      // Small limits on the odd seeds, so new base files are written in between.
      if (seed % 2) Object.assign(journalLimits, { minBytes: 3_000, baseFraction: 0.5 });
      const r = random(seed);
      const file = tempFile();
      let writer = new TranscriptWriter(file, "conv");
      let parts: Parts = { turns: [], steps: [] };
      await writer.save(parts as TranscriptParts);
      for (let n = 0; n < 350; n++) {
        parts = mutate(parts, r, n);
        if (parts.contextState === undefined) { const { contextState: _none, ...rest } = parts; parts = rest; }
        await writer.save(parts as TranscriptParts);
        const { read, parts: saved } = onDisk(file);
        expect(read.tail, `save ${n}`).toBe("clean");
        expect(saved, `save ${n}`).toEqual(plain(parts));
        if (r.int(25) === 0) {
          // A restart: a new writer continues from what the files hold. Sometimes the caller keeps its own (equal) objects.
          expect(read.disk, `save ${n}`).toBeDefined();
          const body = read.body as Parts;
          const loaded: Parts = { turns: body.turns, steps: body.steps, ...(body.contextState !== undefined ? { contextState: body.contextState } : {}), ...(body.runEvents !== undefined ? { runEvents: body.runEvents } : {}) };
          writer = new TranscriptWriter(file, "conv");
          writer.adopt(loaded as TranscriptParts, read.disk);
          if (r.int(2)) parts = loaded;
        }
      }
      expect(transcriptStats.appends).toBeGreaterThan(200);
      if (seed % 2) expect(transcriptStats.rewrites).toBeGreaterThan(2); else expect(transcriptStats.rewrites).toBe(1);
    });
  }
});

describe("damage and crashes", () => {
  /** A transcript with a base and three journal records; states[i] is what the files hold after i records. */
  async function journaled() {
    const file = tempFile();
    const writer = new TranscriptWriter(file, "conv");
    const states: Parts[] = [{ turns: [{ role: "user", text: "go" }, { role: "assistant", blocks: [tool(0)], startedAt: 1 }], steps: [step(0)], contextState: { todos: [] } }];
    await writer.save(states[0] as TranscriptParts);
    for (let i = 1; i <= 3; i++) {
      const previous = states[i - 1];
      states.push({ ...previous, steps: [...previous.steps, step(i)], turns: [previous.turns[0], { ...previous.turns[1], blocks: [...previous.turns[1].blocks, tool(i)] }], runEvents: [...(previous.runEvents ?? []), { runId: "r", type: "tool", at: i }] });
      await writer.save(states[i] as TranscriptParts);
    }
    expect(transcriptStats).toMatchObject({ appends: 3, rewrites: 1 });
    return { file, writer, states, journal: fs.readFileSync(journalFile(file)) };
  }

  it("drops a torn last record: the journal cut at every byte of it reads as the save before", async () => {
    const { file, states, journal } = await journaled();
    const ends = frameEnds(journal);
    expect(ends).toHaveLength(4);
    expect(ends[3]).toBe(journal.length);
    for (let cut = ends[2]; cut < journal.length; cut++) {
      fs.writeFileSync(journalFile(file), journal.subarray(0, cut));
      const { read, parts } = onDisk(file);
      expect(parts, `cut at ${cut}`).toEqual(plain(states[2]));
      expect(read.journalRecords).toBe(2);
      expect(read.tail, `cut at ${cut}`).toBe(cut === ends[2] ? "clean" : "torn");
      // Nothing may be appended after a torn record.
      expect(read.disk === undefined, `cut at ${cut}`).toBe(cut !== ends[2]);
    }
  });

  it("reads a journal cut at any byte at all as one of the saved states, in order", async () => {
    const { file, states, journal } = await journaled();
    const ends = frameEnds(journal);
    for (let cut = 0; cut <= journal.length; cut++) {
      fs.writeFileSync(journalFile(file), journal.subarray(0, cut));
      const complete = Math.max(0, ends.filter((end) => end <= cut).length - 1);
      expect(onDisk(file).parts, `cut at ${cut}`).toEqual(plain(states[complete]));
    }
  });

  it("saves over a torn journal with a new base and loses nothing that was read", async () => {
    const { file, states, journal } = await journaled();
    fs.writeFileSync(journalFile(file), journal.subarray(0, journal.length - 7));
    const { read } = onDisk(file);
    const body = read.body as Parts;
    const writer = new TranscriptWriter(file, "conv");
    writer.adopt(body as TranscriptParts, read.disk);
    const next = { ...body, steps: [...body.steps, step(50)] };
    resetStats();
    await writer.save(next as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    expect(fs.existsSync(journalFile(file))).toBe(false);
    expect(onDisk(file).parts).toEqual(plain({ ...states[2], steps: [...states[2].steps, step(50)] }));
  });

  it("stops at a record whose bytes changed, whose chain is broken, or that does not apply", async () => {
    const { file, states, journal } = await journaled();
    const ends = frameEnds(journal);
    // A flipped byte inside the second record.
    const flipped = Buffer.from(journal);
    flipped[ends[1] + 40] ^= 0x01;
    fs.writeFileSync(journalFile(file), flipped);
    expect(onDisk(file)).toMatchObject({ parts: plain(states[1]), read: { tail: "damaged", journalRecords: 1 } });
    expect(onDisk(file).read.disk).toBeUndefined();
    // A well-formed record from a writer that did not see the record before it (the second record removed).
    fs.writeFileSync(journalFile(file), Buffer.concat([journal.subarray(0, ends[1]), journal.subarray(ends[2])]));
    expect(onDisk(file)).toMatchObject({ parts: plain(states[1]), read: { tail: "damaged", journalRecords: 1 } });
    // A record that continues the chain but cannot be applied (its first operation works, its second does not): nothing of it stays.
    const last = journal.toString("latin1", ends[2], ends[2] + 16);
    const broken = frameOf(JSON.stringify({ prev: last, n: [2, 5], ops: [{ p: ["steps"], seq: [0, 4, [{ kind: "user", text: "half" }]] }, { p: ["turns", 7, "blocks"], seq: [0, 0, []] }] }));
    fs.writeFileSync(journalFile(file), Buffer.concat([journal, broken]));
    expect(onDisk(file)).toMatchObject({ parts: plain(states[3]), read: { tail: "damaged", journalRecords: 3 } });
    // The same for a record whose result has an unexpected size, and for operations that reach outside the transcript.
    for (const ops of [
      [{ p: ["steps"], seq: [0, 4, [{ kind: "user", text: "extra" }]] }],
      [{ p: ["version"], v: 9 }],
      [{ p: ["steps", 0, "__proto__"], v: { polluted: true } }],
      [{ p: ["steps"], seq: [0, 4, [], 0, 4, []] }],
      [{ p: ["steps"], seq: [2, 9, []] }],
      [{ p: ["contextState"], v: {}, keep: [[["todos"], ["nope"]]] }],
      [{ p: ["turns", 0], del: true }],
    ]) {
      fs.writeFileSync(journalFile(file), Buffer.concat([journal, frameOf(JSON.stringify({ prev: last, n: [2, 4], ops }))]));
      expect(onDisk(file), JSON.stringify(ops)).toMatchObject({ parts: plain(states[3]), read: { tail: "damaged", journalRecords: 3 } });
    }
    expect(({} as any).polluted).toBeUndefined();
  });

  it("survives a crash at every step of writing a new base", async () => {
    const { file, writer, states, journal } = await journaled();
    const oldBase = fs.readFileSync(file);
    // Force the next save to write a new base.
    Object.assign(journalLimits, { minBytes: 0, baseFraction: 0 });
    const next: Parts = { ...states[3], steps: [...states[3].steps, step(4)] };
    resetStats();
    await writer.save(next as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    const newBase = fs.readFileSync(file);
    expect(fs.existsSync(journalFile(file))).toBe(false);
    const dir = path.dirname(file);
    const set = (base: Buffer, side: Buffer | undefined, temporary?: Buffer) => {
      for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name));
      fs.writeFileSync(file, base);
      if (side) fs.writeFileSync(journalFile(file), side);
      if (temporary) fs.writeFileSync(`${file}.0000.tmp`, temporary);
    };
    // 1. Crash while the temporary file is being written (cut at a few places) or before it is renamed: the old files are untouched.
    for (const cut of [0, 10, Math.floor(newBase.length / 2), newBase.length]) {
      set(oldBase, journal, newBase.subarray(0, cut));
      expect(onDisk(file).parts, `temporary file of ${cut} bytes`).toEqual(plain(states[3]));
    }
    // 2. Crash after the rename, before the old journal is removed: the journal names the old base and is not applied.
    set(newBase, journal);
    const stale = onDisk(file);
    expect(stale.parts).toEqual(plain(next));
    expect(stale.read).toMatchObject({ tail: "clean", journalRecords: 0 });
    // ...and the next save never appends to it: it writes a new base and removes the old journal; the one after that appends.
    const body = stale.read.body as Parts;
    const resumed = new TranscriptWriter(file, "conv");
    resumed.adopt(body as TranscriptParts, stale.read.disk);
    Object.assign(journalLimits, limits);
    let after = { ...body, steps: [...body.steps, step(5)] };
    resetStats();
    await resumed.save(after as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    expect(fs.existsSync(journalFile(file))).toBe(false);
    expect(onDisk(file).parts).toEqual(plain({ ...next, steps: [...next.steps, step(5)] }));
    after = { ...after, steps: [...after.steps, step(6)] };
    await resumed.save(after as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 1, rewrites: 1 });
    expect(onDisk(file).parts).toEqual(plain({ ...next, steps: [...next.steps, step(5), step(6)] }));
    // 3. After the removal: the new base alone.
    set(newBase, undefined);
    expect(onDisk(file).parts).toEqual(plain(next));
    // 4. The first journal write of a base is cut anywhere: the base alone.
    const fresh = new TranscriptWriter(file, "conv");
    fresh.adopt(onDisk(file).read.body as unknown as TranscriptParts, onDisk(file).read.disk);
    await fresh.save({ ...next, steps: [...next.steps, step(8)] } as TranscriptParts);
    const first = fs.readFileSync(journalFile(file));
    expect(onDisk(file).parts).toEqual(plain({ ...next, steps: [...next.steps, step(8)] }));
    for (let cut = 0; cut < first.length; cut += 5) {
      set(newBase, first.subarray(0, cut));
      expect(onDisk(file).parts, `new journal of ${cut} bytes`).toEqual(plain(next));
    }
  });

  it("never mixes two writers: the one that finds the files changed writes its own state whole", async () => {
    const file = tempFile();
    const a = new TranscriptWriter(file, "conv");
    let mine: Parts = { turns: [], steps: [step(0)] };
    await a.save(mine as TranscriptParts);
    const read = readTranscriptSync(file);
    const b = new TranscriptWriter(file, "conv");
    b.adopt(read.body as unknown as TranscriptParts, read.disk);
    const theirs: Parts = { turns: [], steps: [...(read.body as Parts).steps, { kind: "user", text: "from b" }] };
    await b.save(theirs as TranscriptParts);
    expect(onDisk(file).parts).toEqual(plain(theirs));
    // A does not know about B's record: it must not append after it.
    mine = { ...mine, steps: [...mine.steps, { kind: "user", text: "from a" }] };
    resetStats();
    await a.save(mine as TranscriptParts);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    expect(onDisk(file).parts).toEqual(plain(mine));
    // And B, whose base was replaced, does the same.
    await b.save({ ...theirs, steps: [...theirs.steps, step(7)] } as TranscriptParts);
    expect(transcriptStats.rewrites).toBe(2);
    expect(onDisk(file).parts).toEqual(plain({ ...theirs, steps: [...theirs.steps, step(7)] }));
  });

  it("reads the old single-file format, ignores a journal beside it, and refuses a newer journal", async () => {
    const file = tempFile();
    const old = { version: 1, id: "conv", turns: [{ role: "user", text: "old" }], steps: [step(1)], contextState: {}, runEvents: [{ runId: "r", type: "run-start", at: 1 }] };
    fs.writeFileSync(file, JSON.stringify(old));
    expect(onDisk(file).parts).toEqual(plain(old));
    // An old file is always written whole first.
    expect(readTranscriptSync(file).disk).toBeUndefined();
    const { file: other, journal } = await journaled();
    fs.writeFileSync(journalFile(file), journal);
    expect(onDisk(file).parts).toEqual(plain(old));
    // No version field at all (the first files).
    fs.writeFileSync(file, JSON.stringify({ turns: old.turns, steps: old.steps }));
    expect(onDisk(file).parts).toEqual(plain({ turns: old.turns, steps: old.steps }));
    // A journal of a later format on a current base is refused, not skipped.
    const gen = JSON.parse(fs.readFileSync(other, "utf8")).gen;
    fs.writeFileSync(journalFile(other), frameOf(JSON.stringify({ journal: 2, id: "conv", base: gen })));
    expect(() => readTranscriptSync(other)).toThrow(/newer OpenCursor/);
    fs.writeFileSync(other, JSON.stringify({ version: BODY_VERSION + 1, turns: [] }));
    expect(() => readTranscriptSync(other)).toThrow(/newer OpenCursor/);
    fs.writeFileSync(other, "[1,2]");
    expect(() => readTranscriptSync(other)).toThrow(SyntaxError);
  });

  it("removes both files", async () => {
    const { file } = await journaled();
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(["t.journal", "t.json"]);
    await removeTranscript(file);
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
    await removeTranscript(file);
  });
});

describe("the conversation store on journaled transcripts", () => {
  function memento() {
    const values: Record<string, string> = {};
    return {
      get: <T>(key: string, fallback?: T): T | undefined => key in values ? JSON.parse(values[key]) : fallback,
      update: async (key: string, value: unknown) => { if (value === undefined) delete values[key]; else values[key] = JSON.stringify(value); },
    };
  }
  function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-journal-store-"));
    roots.push(root);
    const context = { workspaceState: memento(), globalState: memento(), storageUri: { fsPath: root } };
    return { context, dir: path.join(root, "conversations") };
  }
  /** A fresh Memento identity models a restart of the host. */
  function restart(context: ReturnType<typeof fixture>["context"]) {
    const state = context.workspaceState;
    return new ConversationStore({ ...context, workspaceState: { get: state.get.bind(state), update: state.update.bind(state) } } as any);
  }
  const big = (i: number) => ({ kind: "tool-result" as const, callId: `c${i}`, name: "Read", output: `${i}:`.padEnd(50_000, "x"), status: "completed" as const });
  const small = (i: number) => ({ kind: "user" as const, text: `small step ${i}` });

  it("writes a bounded amount per save while the transcript grows (2000 saves on top of large earlier steps)", async () => {
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    const steps: any[] = Array.from({ length: 100 }, (_, i) => big(i));
    let turns: any[] = [{ role: "user", text: "go" }, { role: "assistant", startedAt: 1, blocks: Array.from({ length: 100 }, (_, i) => tool(i, { result: `${i}:`.padEnd(20_000, "r") })) }];
    await store.update(conversation.id, { turns, steps });
    await store.flush();
    const base = fs.statSync(path.join(dir, fs.readdirSync(dir)[0])).size;
    expect(base).toBeGreaterThan(7_000_000);
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    resetStats();
    let largest = 0, firstHundred = 0, lastHundred = 0;
    for (let i = 0; i < 2000; i++) {
      steps.push(small(i));
      // The live turn gets a block every tenth save, like a run that streams and calls tools.
      if (i % 10 === 0) turns = [turns[0], { ...turns[1], blocks: [...turns[1].blocks, { kind: "text", text: `note ${i}` }] }];
      const before = transcriptStats.appendBytes + transcriptStats.rewriteBytes;
      await store.update(conversation.id, { turns, steps });
      const written = transcriptStats.appendBytes + transcriptStats.rewriteBytes - before;
      largest = Math.max(largest, written);
      if (i < 100) firstHundred += written;
      if (i >= 1900) lastHundred += written;
    }
    await store.flush();
    // Every save was one journal record of a few hundred bytes: the 7 MB before it were never written again.
    expect(transcriptStats).toMatchObject({ appends: 2000, rewrites: 0 });
    expect(largest).toBeLessThan(1_000);
    expect(transcriptStats.appendBytes).toBeLessThan(400_000);
    // ...and a save late in the run costs what one early in it does.
    expect(lastHundred).toBeLessThan(firstHundred * 1.5);
    const reopened = restart(context).get(conversation.id)!;
    expect(reopened.steps).toHaveLength(2100);
    expect(reopened.steps[2099]).toEqual(small(1999));
    expect(reopened.steps[0]).toEqual(big(0));
    expect((reopened.turns[1] as any).blocks).toHaveLength(300);
  }, 120_000);

  it("writes new base files rarely: the bytes written stay within a small multiple of the transcript", async () => {
    Object.assign(journalLimits, { minBytes: 20_000, baseFraction: 0.5 });
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    const steps: any[] = [];
    for (let i = 0; i < 1500; i++) {
      steps.push({ kind: "user", text: `${i}:`.padEnd(1_000, "s") });
      await store.update(conversation.id, { steps });
    }
    await store.flush();
    const size = fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
    // Rewriting on every save would have written about 750 times the final size.
    expect(transcriptStats.rewrites).toBeLessThan(20);
    expect(transcriptStats.appendBytes + transcriptStats.rewriteBytes).toBeLessThan(size * 6);
    expect(restart(context).get(conversation.id)!.steps).toEqual(steps);
  }, 120_000);

  it("continues the journal after a restart, though no object is the same as before", async () => {
    const { context } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    const steps = Array.from({ length: 40 }, (_, i) => big(i));
    const turns: any[] = [{ role: "user", text: "go" }, { role: "assistant", startedAt: 1, endedAt: 2, blocks: Array.from({ length: 20 }, (_, i) => tool(i)) }];
    await store.update(conversation.id, { turns, steps, contextState: { todos: [] } });
    await store.update(conversation.id, { steps: [...steps, small(1)] });
    await store.flush();
    const reopened = restart(context);
    // The next run starts from a copy of the stored transcript and adds to it.
    const copy = reopened.get(conversation.id)!;
    resetStats();
    await reopened.update(conversation.id, { turns: [...copy.turns, { role: "user", text: "again" }], steps: [...copy.steps, small(2)], contextState: { todos: [] } });
    await reopened.flush();
    expect(transcriptStats).toMatchObject({ appends: 1, rewrites: 0 });
    expect(transcriptStats.appendBytes).toBeLessThan(600);
    const again = restart(context).get(conversation.id)!;
    expect(again.steps).toHaveLength(42);
    expect(again.turns).toHaveLength(3);
  });

  it("loads the last complete save when the journal ends in a torn record, and saves on from there", async () => {
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    await store.update(conversation.id, { steps: [small(0)], turns: [{ role: "user", text: "go" }] });
    await store.update(conversation.id, { steps: [small(0), small(1)] });
    await store.update(conversation.id, { steps: [small(0), small(1), small(2)] });
    await store.flush();
    const side = path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith(".journal"))!);
    const journal = fs.readFileSync(side);
    fs.writeFileSync(side, journal.subarray(0, journal.length - 9));
    const reopened = restart(context);
    expect(reopened.get(conversation.id)!.steps).toEqual([small(0), small(1)]);
    await reopened.update(conversation.id, { steps: [small(0), small(1), small(3)] });
    await reopened.flush();
    expect(restart(context).get(conversation.id)!.steps).toEqual([small(0), small(1), small(3)]);
    // An interrupted append is not kept; a record damaged in place is.
    expect(fs.readdirSync(dir).some((name) => name.includes(".corrupt-"))).toBe(false);
    await reopened.update(conversation.id, { steps: [small(0), small(1), small(3), small(4)] });
    await reopened.update(conversation.id, { steps: [small(0), small(1), small(3), small(4), small(5)] });
    await reopened.flush();
    const damaged = fs.readFileSync(side);
    damaged[frameEnds(damaged)[0] + 30] ^= 0x01;
    fs.writeFileSync(side, damaged);
    const third = restart(context);
    expect(third.get(conversation.id)!.steps).toEqual([small(0), small(1), small(3)]);
    expect(fs.readdirSync(dir).filter((name) => name.includes(".journal.corrupt-"))).toHaveLength(1);
  });

  it("loads a transcript in the old format and saves it in the new one", async () => {
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    await store.update(conversation.id, { steps: [small(0)], turns: [{ role: "user", text: "go" }] });
    await store.flush();
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    // What a build before the journal wrote.
    fs.writeFileSync(file, JSON.stringify({ version: 1, id: conversation.id, turns: [{ role: "user", text: "old build" }], steps: [small(7), small(8)], contextState: { todos: [] }, runEvents: [{ runId: "r", type: "run-start", at: 1 }] }));
    const reopened = restart(context);
    expect(reopened.get(conversation.id)).toMatchObject({ turns: [{ role: "user", text: "old build" }], steps: [small(7), small(8)], contextState: { todos: [] }, runEvents: [{ runId: "r", type: "run-start", at: 1 }] });
    resetStats();
    await reopened.update(conversation.id, { steps: [small(7), small(8), small(9)] });
    await reopened.update(conversation.id, { steps: [small(7), small(8), small(9), small(10)] });
    await reopened.flush();
    expect(transcriptStats).toMatchObject({ appends: 1, rewrites: 1 });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ version: BODY_VERSION, gen: expect.any(String) });
    expect(restart(context).get(conversation.id)).toMatchObject({ turns: [{ role: "user", text: "old build" }], steps: [small(7), small(8), small(9), small(10)] });
  });

  it("removes the transcript and its journal with the conversation", async () => {
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const keep = await store.create(), doomed = await store.create();
    for (const id of [keep.id, doomed.id]) {
      await store.update(id, { steps: [small(0)] });
      await store.update(id, { steps: [small(0), small(1)] });
    }
    await store.flush();
    expect(fs.readdirSync(dir)).toHaveLength(4);
    await store.delete(doomed.id);
    await store.flush();
    const left = fs.readdirSync(dir);
    expect(left).toHaveLength(2);
    expect(left.map((name) => path.extname(name)).sort()).toEqual([".journal", ".json"]);
    expect(restart(context).get(keep.id)!.steps).toEqual([small(0), small(1)]);
  });

  it("keeps a transcript inline when its journal cannot be appended to, and writes it whole once it can", async () => {
    const { context, dir } = fixture();
    const store = new ConversationStore(context as any);
    const conversation = await store.create();
    await store.update(conversation.id, { steps: [small(0)] });
    await store.update(conversation.id, { steps: [small(0), small(1)] });
    await store.flush();
    const file = path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith(".json"))!);
    // The disk fills up: appends fail.
    const real = fsp.appendFile;
    fsp.appendFile = (async () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); }) as typeof fsp.appendFile;
    syncBuiltinESMExports();
    try {
      await expect(store.update(conversation.id, { steps: [small(0), small(1), small(2)] })).rejects.toThrow(/no space/);
      await store.flush().catch(() => {});
      await store.flush().catch(() => {});
    } finally { fsp.appendFile = real; syncBuiltinESMExports(); }
    // The Memento holds what the files could not take; the files still hold the last save that reached them.
    expect((context.workspaceState.get<any[]>("ocursor.conversations")!)[0].steps).toEqual([small(0), small(1), small(2)]);
    expect((readTranscriptSync(file).body as any).steps).toEqual([small(0), small(1)]);
    // A restart finds it there (and moves it back to its file, which works again by then).
    const restarted = restart(context);
    expect(restarted.get(conversation.id)!.steps).toEqual([small(0), small(1), small(2)]);
    await restarted.flush();
    await restarted.flush();
    expect((readTranscriptSync(file).body as any).steps).toEqual([small(0), small(1), small(2)]);
    // After a failed save the writer does not trust the journal: the next save writes the transcript whole, and the Memento lets go of it.
    resetStats();
    await store.update(conversation.id, { steps: [small(0), small(1), small(2), small(3)] });
    await store.flush();
    await store.flush();
    expect(transcriptStats).toMatchObject({ appends: 0, rewrites: 1 });
    expect((readTranscriptSync(file).body as any).steps).toEqual([small(0), small(1), small(2), small(3)]);
    expect((context.workspaceState.get<any[]>("ocursor.conversations")!)[0]).toMatchObject({ steps: [], bodyInFile: true });
  });

  it("releases a journaled transcript from memory and reads it back whole", async () => {
    const { context } = fixture();
    const store = new ConversationStore(context as any);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const conversation = await store.create();
      ids.push(conversation.id);
      await store.update(conversation.id, { steps: [small(i)] });
      await store.update(conversation.id, { steps: [small(i), small(i + 100)], turns: [{ role: "user", text: `chat ${i}` }] });
    }
    await store.flush();
    expect(store.isUnloaded(ids[0])).toBe(true);
    await store.preload(ids[0]);
    expect(store.isUnloaded(ids[0])).toBe(false);
    expect(store.peek(ids[0])!.steps).toEqual([small(0), small(100)]);
    resetStats();
    await store.update(ids[0], { steps: [small(0), small(100), small(200)] });
    await store.flush();
    expect(transcriptStats).toMatchObject({ appends: 1, rewrites: 0 });
    expect(store.list({ query: "chat 7" }).map((c) => c.id)).toEqual([ids[7]]);
    expect(restart(context).get(ids[0])!.steps).toEqual([small(0), small(100), small(200)]);
  });
});
