/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * One conversation's transcript on disk: a base file plus an append-only journal.
 *
 *   <name>.json      {"version":2,"id":..,"gen":"<uuid>","turns":[..],"steps":[..],"contextState":..,"runEvents":[..]}
 *                    The whole transcript at one moment. Always replaced atomically (temporary file, fsync, rename) and given
 *                    a new "gen" each time.
 *   <name>.journal   Frames, one per line:  <16 hex of sha256(payload)> <payload byte length> <payload JSON>\n
 *                    Frame 1 (header):  {"journal":1,"id":..,"base":"<gen of the base it belongs to>"}
 *                    Later frames:      {"prev":"<hash of the frame before>","n":[turns,steps],"ops":[..]}
 *                    Each frame is one save: the changes since the save before it.
 *
 * A save appends one frame holding only what changed. When the journal outgrows a share of the base, the next save writes a
 * new base and removes the journal. Reading applies the journal to the base, frame by frame, and stops at the first frame
 * that is incomplete, fails its checksum, does not continue the chain, or does not apply: what was read up to there is a
 * state some earlier save produced. A journal whose header names another base (a crash between writing a new base and
 * removing the old journal, or a file from another writer) is not applied at all; the next save writes a new base and removes it.
 *
 * Operations (paths are arrays of property names and array indexes, starting at turns, steps, contextState or runEvents):
 *   {"p":path,"seq":[a,b,[..], a,b,[..], ..]}   the array at path becomes old[a..b) + inserted values, for each triple in turn
 *   {"p":path,"v":value,"keep":[[to,from],..]}  the value at path becomes v; each `from` path of the old value is moved to `to` in v
 *   {"p":path,"del":true}                       the property at path is removed
 */

import * as fs from "node:fs/promises";
import * as syncFs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { renameWithRetry, syncDirectory, withTransientFsRetry } from "./durableFiles";

/** Transcript file format version. Older files are migrated on load; newer ones are refused, never overwritten. */
export const BODY_VERSION = 2;
/** Journal frame format. A journal of a later format is refused like a newer transcript. */
const JOURNAL_VERSION = 1;
/**
 * One step per source version: migrations[n] upgrades a version-n body to n+1.
 * 1 -> 2: the body is unchanged. Version 2 adds the "gen" marker and the journal file beside the transcript, which a version-1
 * reader would ignore (and then overwrite the transcript without it), so such a reader must refuse the file.
 */
const BODY_MIGRATIONS: Record<number, (body: Record<string, unknown>) => Record<string, unknown>> = {};

export function migrateBody(body: Record<string, unknown>): Record<string, unknown> {
  const raw = body.version;
  let version = typeof raw === "number" && Number.isInteger(raw) && raw >= 1 ? raw : 1;
  if (version > BODY_VERSION) throw newerFormat(`transcript format v${version}`);
  let current = body;
  while (version < BODY_VERSION) { current = BODY_MIGRATIONS[version]?.(current) ?? current; version++; }
  return current;
}
function newerFormat(what: string): Error {
  return Object.assign(new Error(`This conversation was saved by a newer OpenCursor (${what}); update the extension to open it. The file was left untouched.`), { code: "EBODYNEWER" });
}

/** When the journal would grow past max(minBytes, base size * baseFraction), the save writes a new base instead. */
export const journalLimits = { minBytes: 512 * 1024, baseFraction: 0.5 };
/** What reached the disk (diagnostics and tests). */
export const transcriptStats = { appends: 0, appendBytes: 0, rewrites: 0, rewriteBytes: 0 };

export function journalFile(file: string): string {
  return `${file.endsWith(".json") ? file.slice(0, -5) : file}.journal`;
}

export interface TranscriptParts {
  turns: readonly unknown[];
  steps: readonly unknown[];
  contextState?: unknown;
  runEvents?: readonly unknown[];
}

type Path = (string | number)[];
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const jsonText = (value: unknown): string => JSON.stringify(value) ?? "null";

// ---------------------------------------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------------------------------------

const HASH_CHARS = 16;
function hashOf(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex").slice(0, HASH_CHARS);
}
function frame(payload: string): { line: Buffer; hash: string } {
  const data = Buffer.from(payload, "utf8");
  const hash = hashOf(data);
  return { line: Buffer.concat([Buffer.from(`${hash} ${data.length} `, "latin1"), data, Buffer.from("\n", "latin1")]), hash };
}
/** "torn": the bytes end before the frame does (an interrupted append). "bad": the bytes are not a frame. */
function readFrame(buffer: Buffer, start: number): { payload: Buffer; hash: string; end: number } | "torn" | "bad" {
  let i = start;
  for (; i < start + HASH_CHARS; i++) {
    if (i >= buffer.length) return "torn";
    const byte = buffer[i];
    if (!((byte >= 0x30 && byte <= 0x39) || (byte >= 0x61 && byte <= 0x66))) return "bad";
  }
  if (i >= buffer.length) return "torn";
  if (buffer[i++] !== 0x20) return "bad";
  let length = 0, digits = 0;
  for (; ; i++) {
    if (i >= buffer.length) return "torn";
    const byte = buffer[i];
    if (byte === 0x20) break;
    if (byte < 0x30 || byte > 0x39 || ++digits > 12) return "bad";
    length = length * 10 + (byte - 0x30);
  }
  if (!digits) return "bad";
  i++;
  if (i + length + 1 > buffer.length) return "torn";
  if (buffer[i + length] !== 0x0a) return "bad";
  const payload = buffer.subarray(i, i + length);
  const hash = buffer.toString("latin1", start, start + HASH_CHARS);
  if (hashOf(payload) !== hash) return "bad";
  return { payload, hash, end: i + length + 1 };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Applying operations (reading)
// ---------------------------------------------------------------------------------------------------------------------------

const ROOTS = new Set(["turns", "steps", "contextState", "runEvents"]);
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9]*$/;
function invalid(reason: string): never { throw new Error(`transcript journal: ${reason}`); }
function checkKey(key: unknown): asserts key is string | number {
  if (typeof key === "number") { if (!Number.isInteger(key) || key < 0) invalid("bad index"); return; }
  if (typeof key !== "string" || !SAFE_KEY.test(key) || key === "constructor" || key === "prototype") invalid("bad key");
}
function child(node: unknown, key: unknown): unknown {
  checkKey(key);
  if (Array.isArray(node)) {
    if (typeof key !== "number" || key >= node.length) invalid("index out of range");
    return node[key];
  }
  if (!isObject(node) || typeof key !== "string" || !Object.prototype.hasOwnProperty.call(node, key)) invalid("missing property");
  return node[key];
}
function walk(node: unknown, steps: unknown): unknown {
  if (!Array.isArray(steps)) invalid("bad path");
  let current = node;
  for (const key of steps) current = child(current, key);
  return current;
}
/** Set an existing array slot or an object property (which may be new). */
function assign(parent: unknown, key: unknown, value: unknown): void {
  checkKey(key);
  if (Array.isArray(parent)) {
    if (typeof key !== "number" || key >= parent.length) invalid("index out of range");
    parent[key] = value;
  } else if (isObject(parent) && typeof key === "string") parent[key] = value;
  else invalid("bad target");
}
function applyOp(body: Json, op: unknown): void {
  if (!isObject(op)) invalid("bad operation");
  const steps = op.p;
  if (!Array.isArray(steps) || !steps.length || typeof steps[0] !== "string" || !ROOTS.has(steps[0])) invalid("bad path");
  const parent = walk(body, steps.slice(0, -1));
  const key = steps[steps.length - 1];
  checkKey(key);
  if (op.seq !== undefined) {
    const before = child(parent, key), seq = op.seq;
    if (!Array.isArray(before) || !Array.isArray(seq) || seq.length % 3 !== 0) invalid("bad sequence");
    const after: unknown[] = [];
    let cursor = 0;
    for (let i = 0; i < seq.length; i += 3) {
      const from = seq[i], to = seq[i + 1], inserted = seq[i + 2];
      // Ranges never overlap or go back: an element is taken at most once, so the transcript stays a tree.
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < cursor || to < from || to > before.length || !Array.isArray(inserted)) invalid("bad range");
      for (let j = from; j < to; j++) after.push(before[j]);
      for (const value of inserted) after.push(value);
      cursor = to;
    }
    assign(parent, key, after);
  } else if (op.del === true) {
    if (!isObject(parent) || typeof key !== "string") invalid("bad removal");
    delete parent[key];
  } else if ("v" in op) {
    const value = op.v;
    if (op.keep !== undefined) {
      if (!Array.isArray(op.keep)) invalid("bad keep");
      const before = op.keep.length ? child(parent, key) : undefined;
      for (const pair of op.keep) {
        if (!Array.isArray(pair) || pair.length !== 2 || !Array.isArray(pair[0]) || !pair[0].length) invalid("bad keep");
        const moved = walk(before, pair[1]);
        assign(walk(value, pair[0].slice(0, -1)), pair[0][pair[0].length - 1], moved);
      }
    }
    assign(parent, key, value);
  } else invalid("unknown operation");
}

export type JournalTail = "clean" | "torn" | "damaged";
interface JournalRead {
  /** Bytes of the journal that were applied (header included). 0 when the journal does not belong to this base. */
  bytes: number;
  lastHash: string;
  records: number;
  /** "torn": the journal ends inside a frame. "damaged": a complete part of it could not be used. */
  tail: JournalTail;
}

/**
 * Apply a journal to its base `body`, in place. `parse` returns a fresh copy of the base: it is used when a frame fails halfway,
 * so that a partly applied frame never survives.
 */
function applyJournal(parse: () => Json, journal: Buffer, gen: string, body: Json = parse()): { body: Json; read: JournalRead } {
  const none = (tail: JournalTail): { body: Json; read: JournalRead } => ({ body, read: { bytes: 0, lastHash: "", records: 0, tail } });
  if (!journal.length) return none("clean");
  const header = readFrame(journal, 0);
  if (header === "torn") return none("torn");
  if (header === "bad") return none("damaged");
  let info: unknown;
  try { info = JSON.parse(header.payload.toString("utf8")); } catch { return none("damaged"); }
  if (!isObject(info) || typeof info.journal !== "number") return none("damaged");
  if (info.journal > JOURNAL_VERSION) throw newerFormat(`transcript journal v${info.journal}`);
  // Another base's journal: everything it holds is already in (or was superseded by) this base.
  if (info.base !== gen) return none("clean");
  if (!Array.isArray(body.turns)) body.turns = [];
  if (!Array.isArray(body.steps)) body.steps = [];
  const read: JournalRead = { bytes: header.end, lastHash: header.hash, records: 0, tail: "clean" };
  while (read.bytes < journal.length) {
    const next = readFrame(journal, read.bytes);
    if (next === "torn") { read.tail = "torn"; break; }
    if (next === "bad") { read.tail = "damaged"; break; }
    let record: unknown;
    try { record = JSON.parse(next.payload.toString("utf8")); } catch { read.tail = "damaged"; break; }
    if (!isObject(record) || record.prev !== read.lastHash || !Array.isArray(record.ops)) { read.tail = "damaged"; break; }
    try {
      for (const op of record.ops) applyOp(body, op);
      const counts = record.n;
      if (!Array.isArray(counts) || (body.turns as unknown[]).length !== counts[0] || (body.steps as unknown[]).length !== counts[1]) invalid("unexpected length");
    } catch {
      // The frame may be half applied: read again from the base, up to the frame before it.
      const again = applyJournal(parse, journal.subarray(0, read.bytes), gen);
      again.read.tail = "damaged";
      return again;
    }
    read.bytes = next.end;
    read.lastHash = next.hash;
    read.records++;
  }
  return { body, read };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Reading a transcript
// ---------------------------------------------------------------------------------------------------------------------------

interface FileMark { size: number; mtimeMs: number; ino: number }
const sameMark = (a: FileMark | undefined, b: FileMark | undefined): boolean => !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
const markFrom = (stat: { size: number; mtimeMs: number; ino: number }): FileMark => ({ size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino });

/** What a writer must know about the files to append to them. */
export interface DiskState {
  gen: string;
  base: FileMark;
  /** Journal bytes that belong to this base; 0 = the next append starts the journal anew. */
  journalBytes: number;
  journal?: FileMark;
  lastHash: string;
}

export interface LoadedTranscript {
  /** The transcript: base with its journal applied, migrated to the current version. */
  body: Json;
  /** Present when the files are in a state later saves can append to. */
  disk?: DiskState;
  /** How the journal ended. Anything but "clean" means later saves were not read; "damaged" is not an interrupted append. */
  tail: JournalTail;
  journalRecords: number;
}

/**
 * The one place that turns the stored bytes into a transcript. Throws a SyntaxError (no `code`) when the base is not a
 * transcript, and an EBODYNEWER error when a newer build wrote it.
 */
export function parseTranscript(baseText: string, journal?: Buffer): { body: Json; gen?: string; read?: JournalRead } {
  let gen: string | undefined;
  const parse = (): Json => {
    const raw: unknown = JSON.parse(baseText);
    if (!isObject(raw)) throw new SyntaxError("The transcript file does not hold a transcript.");
    const body = migrateBody(raw);
    gen = raw.version === BODY_VERSION && typeof raw.gen === "string" && raw.gen ? raw.gen : undefined;
    return body;
  };
  const body = parse();
  if (!journal || !gen) return { body, gen };
  return { ...applyJournal(parse, journal, gen, body), gen };
}

function loaded(parsed: ReturnType<typeof parseTranscript>, base: FileMark, journal: FileMark | undefined, stable: boolean): LoadedTranscript {
  const read = parsed.read;
  const result: LoadedTranscript = { body: parsed.body, tail: read?.tail ?? "clean", journalRecords: read?.records ?? 0 };
  // Appending is only safe onto exactly what was read: a base of this format, a journal read to its end, files that did not change meanwhile.
  if (parsed.gen && stable && (!read || read.tail === "clean") && (!read?.bytes || read.bytes === journal?.size)) {
    result.disk = { gen: parsed.gen, base, journalBytes: read?.bytes ?? 0, ...(read?.bytes ? { journal } : {}), lastHash: read?.lastHash ?? "" };
  }
  return result;
}
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Read a transcript (synchronously). Throws ENOENT when there is none. */
export function readTranscriptSync(file: string): LoadedTranscript {
  const side = journalFile(file);
  const stat = (target: string): FileMark | undefined => { try { return markFrom(syncFs.statSync(target)); } catch (error) { if (missing(error)) return undefined; throw error; } };
  const baseBefore = stat(file), journalBefore = stat(side);
  const text = syncFs.readFileSync(file, "utf8");
  let journal: Buffer | undefined;
  try { journal = syncFs.readFileSync(side); } catch (error) { if (!missing(error)) throw error; }
  const baseAfter = stat(file), journalAfter = stat(side);
  const stable = sameMark(baseBefore, baseAfter) && (journal ? sameMark(journalBefore, journalAfter) && journalAfter?.size === journal.length : !journalBefore && !journalAfter);
  return loaded(parseTranscript(text, journal), baseAfter ?? { size: -1, mtimeMs: -1, ino: -1 }, journalAfter, stable);
}

/** Read a transcript without blocking. Throws ENOENT when there is none. */
export async function readTranscript(file: string): Promise<LoadedTranscript> {
  const side = journalFile(file);
  const stat = async (target: string): Promise<FileMark | undefined> => { try { return markFrom(await fs.stat(target)); } catch (error) { if (missing(error)) return undefined; throw error; } };
  const baseBefore = await stat(file), journalBefore = await stat(side);
  const text = await fs.readFile(file, "utf8");
  let journal: Buffer | undefined;
  try { journal = await fs.readFile(side); } catch (error) { if (!missing(error)) throw error; }
  const baseAfter = await stat(file), journalAfter = await stat(side);
  const stable = sameMark(baseBefore, baseAfter) && (journal ? sameMark(journalBefore, journalAfter) && journalAfter?.size === journal.length : !journalBefore && !journalAfter);
  return loaded(parseTranscript(text, journal), baseAfter ?? { size: -1, mtimeMs: -1, ino: -1 }, journalAfter, stable);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Finding what changed (writing)
// ---------------------------------------------------------------------------------------------------------------------------

/** Serializes the values a save inserts; the last text is remembered because a value is compared right before it is inserted. */
class Texts {
  private last: { value: unknown; text: string } | undefined;
  of(value: unknown): string {
    if (this.last && this.last.value === value) return this.last.text;
    const text = jsonText(value);
    this.last = value && typeof value === "object" ? { value, text } : undefined;
    return text;
  }
}

/**
 * How to turn `before` into `after` when they are not the same object: the operations that do it (none when they hold the
 * same data), or undefined when `after` should simply be written in its place.
 */
type Pair = (texts: Texts, before: unknown, after: unknown, at: Path) => string[] | undefined;

const pairValue: Pair = (texts, before, after) => {
  if (typeof before !== typeof after) return undefined;
  return texts.of(after) === jsonText(before) ? [] : undefined;
};
/** Two objects that each hold one long list (a turn's blocks, a subagent's blocks): the rest is compared as text, the list element by element. */
function pairHolder(texts: Texts, before: Json, after: Json, at: Path, key: string, pair: Pair): string[] {
  const { [key]: listBefore, ...headBefore } = before;
  const { [key]: listAfter, ...headAfter } = after;
  const ops: string[] = [];
  const head = jsonText(headAfter);
  if (head !== jsonText(headBefore)) ops.push(`{"p":${JSON.stringify(at)},"v":${head},"keep":[[[${JSON.stringify(key)}],[${JSON.stringify(key)}]]]}`);
  for (const op of diffList(texts, [...at, key], listBefore as unknown[], listAfter as unknown[], pair)) ops.push(op);
  return ops;
}
const pairBlock: Pair = (texts, before, after, at) => {
  if (isObject(before) && isObject(after) && before.kind === "tool" && after.kind === "tool" && Array.isArray(before.subBlocks) && Array.isArray(after.subBlocks)) return pairHolder(texts, before, after, at, "subBlocks", pairBlock);
  return pairValue(texts, before, after, at);
};
const pairTurn: Pair = (texts, before, after, at) => {
  if (isObject(before) && isObject(after) && before.role === "assistant" && after.role === "assistant" && Array.isArray(before.blocks) && Array.isArray(after.blocks)) return pairHolder(texts, before, after, at, "blocks", pairBlock);
  return pairValue(texts, before, after, at);
};

/**
 * Operations that turn the stored array `before` into `after`. Elements are immutable (the transcript replaces entries, it
 * never edits them), so an element that is the same object is unchanged: those are found by a pointer walk and nothing of
 * them is serialized. Elements that are different objects are compared by `pair` (after a restart no object is the same, yet
 * the data is).
 */
function diffList(texts: Texts, at: Path, before: readonly unknown[], after: readonly unknown[], pair: Pair): string[] {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix++;
  if (prefix === before.length && prefix === after.length) return [];
  let suffix = 0;
  while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const oldEnd = before.length - suffix, newEnd = after.length - suffix;
  const triples: string[] = [];
  const nested: string[] = [];
  // The run of old elements being copied, and what is inserted after it.
  let from = 0, to = prefix, inserted: string[] = [];
  const copy = (index: number): void => {
    if (!inserted.length && index === to) { to++; return; }
    triples.push(`${from},${to},[${inserted.join(",")}]`);
    from = index; to = index + 1; inserted = [];
  };
  let cursor = prefix;
  let position: Map<unknown, number> | undefined, incoming: Set<unknown> | undefined;
  for (let k = prefix; k < newEnd; k++) {
    const element = after[k];
    if (cursor < oldEnd) {
      if (before[cursor] === element) { copy(cursor++); continue; }
      if (!position) { position = new Map(); for (let i = oldEnd - 1; i >= cursor; i--) position.set(before[i], i); }
      // The same object further on: what lies between was removed.
      const found = position.get(element);
      if (found !== undefined && found >= cursor) { copy(found); cursor = found + 1; continue; }
      if (!incoming) { incoming = new Set(); for (let i = k; i < newEnd; i++) incoming.add(after[i]); }
      // The old element at this place is not used later, so this one stands in its place: same data, a changed list inside it, or a replacement.
      if (!incoming.has(before[cursor])) {
        const ops = pair(texts, before[cursor], element, [...at, k]);
        if (ops) { copy(cursor++); for (const op of ops) nested.push(op); continue; }
        cursor++;
      }
    }
    inserted.push(texts.of(element));
  }
  if (suffix > 0) {
    if (!inserted.length && oldEnd === to) to = before.length;
    else { triples.push(`${from},${to},[${inserted.join(",")}]`); from = oldEnd; to = before.length; inserted = []; }
  }
  const whole = !triples.length && from === 0 && to === before.length && !inserted.length;
  if (whole) return nested;
  triples.push(`${from},${to},[${inserted.join(",")}]`);
  return [`{"p":${JSON.stringify(at)},"seq":[${triples.join(",")}]}`, ...nested];
}

/** The context state split into its small part (text) and its long lists (the checkpoint's steps, each agent's history). */
interface ContextSnapshot {
  /** Text of the state without the long lists. */
  head: string;
  /** `head` plus which lists are kept apart: equal shapes differ only inside those lists. */
  shape: string;
  /** The whole state, built from `head` and private copies of the lists. */
  value: unknown;
  checkpointSteps?: unknown[];
  /** Per agent index: its id and history when the history is kept as a list of its own. */
  agents: ({ id: string; history: unknown[] } | undefined)[];
}
function snapshotContext(state: unknown): ContextSnapshot {
  if (!isObject(state)) { const text = jsonText(state); return { head: text, shape: text, value: JSON.parse(text), agents: [] }; }
  const { checkpoint, agents, ...rest } = state;
  const head: Json = { ...rest };
  const lists: ContextSnapshot["agents"] = Array.isArray(agents) ? new Array(agents.length).fill(undefined) : [];
  if (Array.isArray(agents)) {
    const seen = new Map<unknown, number>();
    for (const agent of agents) if (isObject(agent)) seen.set(agent.id, (seen.get(agent.id) ?? 0) + 1);
    head.agents = agents.map((agent, index) => {
      if (!isObject(agent) || typeof agent.id !== "string" || seen.get(agent.id) !== 1 || !Array.isArray(agent.history)) return agent;
      const { history, ...other } = agent;
      lists[index] = { id: agent.id, history: history.slice() };
      return other;
    });
  } else if (agents !== undefined) head.agents = agents;
  let checkpointSteps: unknown[] | undefined;
  if (isObject(checkpoint) && Array.isArray(checkpoint.steps)) {
    const { steps, ...other } = checkpoint;
    checkpointSteps = steps.slice();
    head.checkpoint = other;
  } else if (checkpoint !== undefined) head.checkpoint = checkpoint;
  const text = jsonText(head);
  // Built from the text, so the base file and the journal's view of the small part can never differ.
  const value = JSON.parse(text) as Json;
  lists.forEach((list, index) => { if (list) ((value.agents as Json[])[index]).history = list.history; });
  if (checkpointSteps) (value.checkpoint as Json).steps = checkpointSteps;
  const shape = `${text}\n${checkpointSteps ? 1 : 0}${lists.map((list) => list ? 1 : 0).join("")}`;
  return { head: text, shape, value, ...(checkpointSteps ? { checkpointSteps } : {}), agents: lists };
}

/** What one save holds: private copies of the lists (pointers only), so later edits of the caller's arrays cannot reach it. */
interface Snapshot {
  turns: unknown[];
  steps: unknown[];
  runEvents?: unknown[];
  context?: ContextSnapshot;
}
function snapshot(parts: TranscriptParts): Snapshot {
  return {
    turns: parts.turns.slice(), steps: parts.steps.slice(),
    ...(Array.isArray(parts.runEvents) ? { runEvents: parts.runEvents.slice() } : {}),
    ...(parts.contextState !== undefined ? { context: snapshotContext(parts.contextState) } : {}),
  };
}

function setList(texts: Texts, at: Path, list: readonly unknown[]): string {
  return `{"p":${JSON.stringify(at)},"v":[${list.map((item) => texts.of(item)).join(",")}]}`;
}
/** The operations of one save: everything that differs between two snapshots. */
function diffSnapshots(before: Snapshot, after: Snapshot): string[] {
  const texts = new Texts();
  const ops: string[] = [];
  const add = (list: string[]): void => { for (const op of list) ops.push(op); };
  add(diffList(texts, ["turns"], before.turns, after.turns, pairTurn));
  add(diffList(texts, ["steps"], before.steps, after.steps, pairValue));
  const was = before.context, now = after.context;
  if (!now) { if (was) ops.push(`{"p":["contextState"],"del":true}`); }
  else {
    const keep: string[] = [], lists: string[] = [];
    if (now.checkpointSteps) {
      const at: Path = ["contextState", "checkpoint", "steps"];
      if (was?.checkpointSteps) { keep.push(`[["checkpoint","steps"],["checkpoint","steps"]]`); for (const op of diffList(texts, at, was.checkpointSteps, now.checkpointSteps, pairValue)) lists.push(op); }
      else lists.push(setList(texts, at, now.checkpointSteps));
    }
    now.agents.forEach((agent, index) => {
      if (!agent) return;
      const at: Path = ["contextState", "agents", index, "history"];
      const source = was ? was.agents.findIndex((other) => other?.id === agent.id) : -1;
      if (source >= 0) { keep.push(`[["agents",${index},"history"],["agents",${source},"history"]]`); for (const op of diffList(texts, at, was!.agents[source]!.history, agent.history, pairValue)) lists.push(op); }
      else lists.push(setList(texts, at, agent.history));
    });
    // The same shape means the same agents in the same order, each list in its old place: only the lists can differ.
    if (!was || was.shape !== now.shape) ops.push(`{"p":["contextState"],"v":${now.head},"keep":[${keep.join(",")}]}`);
    add(lists);
  }
  if (!after.runEvents) { if (before.runEvents) ops.push(`{"p":["runEvents"],"del":true}`); }
  else if (!before.runEvents) ops.push(setList(texts, ["runEvents"], after.runEvents));
  else add(diffList(texts, ["runEvents"], before.runEvents, after.runEvents, pairValue));
  return ops;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------------------------------------

/** The base file's text in pieces, so the whole transcript is never one string. */
function* baseText(id: string, gen: string, state: Snapshot): Generator<string> {
  yield `{"version":${BODY_VERSION},"id":${JSON.stringify(id)},"gen":${JSON.stringify(gen)},"turns":[`;
  for (let i = 0; i < state.turns.length; i++) {
    const turn = state.turns[i];
    if (i) yield ",";
    // One long run is one assistant turn holding every tool block: block by block.
    if (isObject(turn) && Array.isArray(turn.blocks)) {
      const { blocks, ...rest } = turn;
      const head = jsonText(rest);
      yield head === "{}" ? `{"blocks":[` : `${head.slice(0, -1)},"blocks":[`;
      for (let j = 0; j < blocks.length; j++) yield (j ? "," : "") + jsonText(blocks[j]);
      yield "]}";
    } else yield jsonText(turn);
  }
  yield `],"steps":[`;
  for (let i = 0; i < state.steps.length; i++) yield (i ? "," : "") + jsonText(state.steps[i]);
  yield "]";
  if (state.context) yield `,"contextState":${jsonText(state.context.value)}`;
  if (state.runEvents) {
    yield `,"runEvents":[`;
    for (let i = 0; i < state.runEvents.length; i++) yield (i ? "," : "") + jsonText(state.runEvents[i]);
    yield "]";
  }
  yield "}";
}

const BASE_CHUNK_CHARS = 1 << 20;
/** Replace the base file atomically and durably. Returns its size in bytes. */
async function writeBase(file: string, id: string, gen: string, state: Snapshot): Promise<number> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let bytes = 0;
  try {
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      const put = async (text: string): Promise<void> => {
        const data = Buffer.from(text, "utf8");
        for (let offset = 0; offset < data.length;) offset += (await handle.write(data, offset, data.length - offset)).bytesWritten;
        bytes += data.length;
      };
      let pending: string[] = [], size = 0;
      for (const piece of baseText(id, gen, state)) {
        pending.push(piece);
        size += piece.length;
        if (size >= BASE_CHUNK_CHARS) { await put(pending.join("")); pending = []; size = 0; }
      }
      if (pending.length) await put(pending.join(""));
      // The journal this base replaces is removed next: the base must be on the disk first.
      await handle.sync();
    } finally { await handle.close(); }
    await renameWithRetry(temporary, file);
    await syncDirectory(path.dirname(file));
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  return bytes;
}

async function markOf(file: string): Promise<FileMark | undefined> {
  try { return markFrom(await fs.stat(file)); } catch (error) { if (missing(error)) return undefined; throw error; }
}

/** Remove a transcript's files (a missing one is fine). */
export async function removeTranscript(file: string): Promise<void> {
  await withTransientFsRetry(() => fs.rm(journalFile(file), { force: true }));
  await withTransientFsRetry(() => fs.rm(file, { force: true }));
}

/**
 * Saves one conversation's transcript. Keep one per loaded conversation, and never run two saves of one writer at once.
 * It remembers which objects the files hold (pointers, no text), so a save costs what changed.
 */
export class TranscriptWriter {
  private disk: DiskState | undefined;
  private saved: Snapshot | undefined;
  constructor(private readonly file: string, private readonly id: string) {}

  /** Continue from a transcript that was just read: `parts` is exactly what the files hold. */
  adopt(parts: TranscriptParts, disk: DiskState | undefined): void {
    const usable = disk && Array.isArray(parts.turns) && Array.isArray(parts.steps) && (parts.runEvents === undefined || Array.isArray(parts.runEvents));
    this.disk = usable ? disk : undefined;
    this.saved = usable ? snapshot(parts) : undefined;
  }

  async save(parts: TranscriptParts): Promise<void> {
    const next = snapshot(parts);
    const disk = this.disk, saved = this.saved;
    // Unknown until this save has completed: a failed or interrupted save is followed by a full write.
    this.disk = undefined;
    if (disk && saved && await this.unchanged(disk)) {
      const ops = diffSnapshots(saved, next);
      if (!ops.length) { this.disk = disk; this.saved = next; return; }
      const side = journalFile(this.file);
      const header = disk.journalBytes ? undefined : frame(JSON.stringify({ journal: JOURNAL_VERSION, id: this.id, base: disk.gen }));
      const record = frame(`{"prev":"${header ? header.hash : disk.lastHash}","n":[${next.turns.length},${next.steps.length}],"ops":[${ops.join(",")}]}`);
      const bytes = record.line.length + (header ? header.line.length : 0);
      if (disk.journalBytes + bytes <= Math.max(journalLimits.minBytes, disk.base.size * journalLimits.baseFraction)) {
        // A new journal is only ever created, never written over: a file that appeared meanwhile belongs to another writer.
        let written = true;
        // (A retry after a write that failed halfway leaves a size this writer does not expect, which ends in a new base below.)
        if (header) await withTransientFsRetry(() => fs.writeFile(side, Buffer.concat([header.line, record.line]), { mode: 0o600, flag: "wx" })).catch((error) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; written = false; });
        else await withTransientFsRetry(() => fs.appendFile(side, record.line));
        const journal = written ? await markOf(side) : undefined;
        if (journal && journal.size === disk.journalBytes + bytes) {
          this.disk = { ...disk, journal, journalBytes: journal.size, lastHash: record.hash };
          this.saved = next;
          transcriptStats.appends++;
          transcriptStats.appendBytes += bytes;
          return;
        }
        // Not the size this writer left it at: someone else writes these files. Start over from a base of our own.
      }
    }
    const gen = randomUUID();
    const bytes = await writeBase(this.file, this.id, gen, next);
    // A journal that stays (the removal failed) names the old base and is ignored by every reader.
    await withTransientFsRetry(() => fs.rm(journalFile(this.file), { force: true })).catch(() => {});
    const base = await markOf(this.file);
    transcriptStats.rewrites++;
    transcriptStats.rewriteBytes += bytes;
    if (!base) return;
    this.disk = { gen, base, journalBytes: 0, lastHash: "" };
    this.saved = next;
  }

  /** Whether the files are still as this writer left (or read) them. */
  private async unchanged(disk: DiskState): Promise<boolean> {
    try {
      if (!sameMark(await markOf(this.file), disk.base)) return false;
      const journal = await markOf(journalFile(this.file));
      // No journal of this base yet: a file that is there anyway is an earlier base's (its removal failed, or the host stopped
      // right before it) or another writer's. Either way the next write is a new base, which removes it.
      return disk.journalBytes ? sameMark(journal, disk.journal) : !journal;
    } catch { return false; }
  }
}
