/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { syncDirectory } from "./durableFiles";
import { logError } from "../logging";

const writers = new Map<string, Promise<void>>();
function serialize(file: string, work: () => Promise<void>): Promise<void> {
  const previous = writers.get(file) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  writers.set(file, next);
  void next.finally(() => { if (writers.get(file) === next) writers.delete(file); }).catch(() => {});
  return next;
}

export interface RunJournalEvent { type: string; at: number; data?: unknown }

/** Group-commit window: batched events reach the disk (and are fsynced) at most this often. */
export const JOURNAL_FLUSH_MS = 250;
/** A new run starts a fresh file once the old one is this large; the previous one is kept as `.prev`. */
export const JOURNAL_ROTATE_BYTES = 256 * 1024;
/** Events that are evidence of a decision or a boundary: they are on disk (fsynced) before the caller continues. */
const DURABLE_TYPES = new Set(["run-start", "run-end", "approval", "steering"]);

/**
 * Append-only per-conversation evidence.
 *
 * append() is durable on return and a failed write rejects (the caller stops the action it guards).
 * appendBatched() is the cheap path for the many events of a run (a tool call produces several): the line is
 * kept in memory and written together with its neighbours, with one fsync, within JOURNAL_FLUSH_MS, at a durable
 * boundary (run start/end, approvals, steering) and on flush(). A crash can therefore lose the last
 * ~JOURNAL_FLUSH_MS of non-boundary events, never a decision or a run boundary. A failed batched write is
 * reported by the next appendBatched() call.
 */
export class RunJournal {
  readonly file: string;
  private queue: Promise<void> = Promise.resolve();
  private prepared = false;
  private buffer: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private failure?: unknown;
  /** The directory entry of the file is fsynced once, when the file is created. */
  private directorySynced = false;
  /** Writes performed (diagnostics and tests). */
  stats = { writes: 0, syncs: 0 };
  constructor(private directory: string, conversationId: string) {
    this.file = path.join(directory, `${createHash("sha256").update(conversationId).digest("hex")}.jsonl`);
  }
  private line(event: RunJournalEvent): string { return JSON.stringify({ version: 1, ...event }) + String.fromCharCode(10); }

  private async writeLines(text: string, rotate: boolean): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!this.prepared) { await this.recoverTail(); this.prepared = true; }
    if (rotate) await this.rotate();
    const created = !this.directorySynced;
    const file = await fs.open(this.file, "a", 0o600);
    try { await file.writeFile(text); await file.sync(); this.stats.writes++; this.stats.syncs++; }
    finally { await file.close(); }
    if (created) { await syncDirectory(this.directory); this.directorySynced = true; }
  }

  /** Keep the current run and the one before it: an oversized file moves aside (replacing an older generation). */
  private async rotate(): Promise<void> {
    let size = 0;
    try { size = (await fs.stat(this.file)).size; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (size <= JOURNAL_ROTATE_BYTES) return;
    await fs.rm(`${this.file}.prev`, { force: true });
    await fs.rename(this.file, `${this.file}.prev`);
    this.directorySynced = false;
  }

  private takeBuffer(): string { const text = this.buffer.join(""); this.buffer = []; return text; }

  append(event: RunJournalEvent): Promise<void> {
    const line = this.line(event);
    const next = this.queue.then(() => serialize(this.file, async () => {
      // Earlier batched events stay ahead of this one.
      await this.writeLines(this.takeBuffer() + line, event.type === "run-start" && !(event.data as { subagent?: boolean } | undefined)?.subagent); // a child run must not rotate its parent's journal
    }));
    // The caller sees this append's failure (and stops the action it guards),
    // but a later append must not inherit a stale rejection forever.
    this.queue = next.catch(() => {});
    return next;
  }

  /** See the class comment. Resolves once the event is queued, or once it is durable for a boundary event. */
  appendBatched(event: RunJournalEvent): Promise<void> {
    // A boundary event (run-end, approval) is still written after an earlier flush failed: it is the evidence that matters most.
    if (DURABLE_TYPES.has(event.type)) { this.failure = undefined; return this.append(event); }
    if (this.failure !== undefined) { const failure = this.failure; this.failure = undefined; return Promise.reject(failure); }
    this.buffer.push(this.line(event));
    this.timer ??= setTimeout(() => { this.timer = undefined; void this.drain(); }, JOURNAL_FLUSH_MS);
    this.timer.unref?.();
    return Promise.resolve();
  }

  private drain(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (!this.buffer.length) return this.queue;
    const next = this.queue.then(() => serialize(this.file, async () => {
      const text = this.takeBuffer();
      if (text) await this.writeLines(text, false);
    }));
    this.queue = next.catch((error) => { this.failure ??= error; logError("runJournal.flush", error); });
    return this.queue;
  }

  private async recoverTail(): Promise<void> {
    // Only the unfinished final record can need repair, so read from the end instead of the whole journal.
    let boundary: number;
    let tail: Buffer;
    let handle: fs.FileHandle;
    try { handle = await fs.open(this.file, "r"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    try {
      const { size } = await handle.stat();
      if (!size) return;
      let start = size;
      let window = Buffer.alloc(0);
      let newline = -1;
      for (let step = 8192; start > 0 && newline < 0; step *= 2) {
        const next = Math.max(0, start - step);
        const chunk = Buffer.alloc(start - next);
        await handle.read(chunk, 0, chunk.length, next);
        window = Buffer.concat([chunk, window]);
        start = next;
        newline = window.lastIndexOf(10);
      }
      if (window[window.length - 1] === 10) return;
      boundary = newline < 0 ? 0 : start + newline + 1;
      tail = window.subarray(newline < 0 ? 0 : newline + 1);
    } finally { await handle.close(); }
    let complete = false;
    try { JSON.parse(tail.toString("utf8")); complete = true; } catch { /* interrupted write */ }
    if (complete) {
      const journal = await fs.open(this.file, "a");
      try { await journal.writeFile("\n"); await journal.sync(); } finally { await journal.close(); }
      return;
    }
    // Preserve interrupted bytes before removing only the incomplete final record.
    const saved = await fs.open(`${this.file}.torn-${randomUUID()}`, "wx", 0o600);
    try { await saved.writeFile(tail); await saved.sync(); } finally { await saved.close(); }
    await syncDirectory(this.directory);
    const journal = await fs.open(this.file, "r+");
    try { await journal.truncate(boundary); await journal.sync(); } finally { await journal.close(); }
  }
  async read(): Promise<RunJournalEvent[]> {
    let raw: string;
    try { raw = await fs.readFile(this.file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const rows = raw.split("\n");
    return rows.flatMap((line, index) => {
      if (!line.trim()) return [];
      let value: RunJournalEvent;
      try { value = JSON.parse(line); }
      catch { if (index === rows.length - 1) return []; throw new Error("Run journal contains a corrupt record; preserve it for recovery."); }
      if (!value || typeof value.type !== "string" || !Number.isFinite(value.at)) throw new Error("Run journal contains a corrupt record; preserve it for recovery.");
      return [value];
    });
  }
  /** Writes everything batched so far. Never rejects: a failed batch is reported by the next appendBatched(). */
  flush(): Promise<void> { return this.drain(); }
  /** Remove this conversation's evidence (and preserved torn tails) once the conversation is deleted. */
  async delete(): Promise<void> {
    this.buffer = [];
    await this.drain();
    await serialize(this.file, async () => {
      const base = path.basename(this.file);
      let names: string[] = [];
      try { names = await fs.readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await Promise.all(names.filter(name => name === base || name.startsWith(`${base}.torn-`) || name === `${base}.prev`).map(name => fs.rm(path.join(this.directory, name), { force: true })));
      this.prepared = false;
      this.directorySynced = false;
    });
  }
}
