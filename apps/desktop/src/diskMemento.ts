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

/** Windows refuses to replace a file another process (an indexer, antivirus, a reader) briefly holds open. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(from, to); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 8 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

/** Writes `text` to a temp file, flushes it to disk, then replaces `file` with it, so a crash or power loss leaves the old or the new file, never half of one. */
export async function writeFileDurable(file: string, text: string): Promise<void> {
  const temp = file + ".tmp";
  const handle = await fs.open(temp, "w", 0o600);
  try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
  await renameWithRetry(temp, file);
}

/**
 * Desktop state in one JSON file. Reads see every update at once (the value is set in memory before anything is written).
 * Writes are coalesced: at most one is in progress and one waits behind it, and the waiting one saves everything known when it
 * starts, so a burst of updates costs one or two writes and loses nothing. The promise of an update settles with the write
 * that contains it. Nothing is delayed by a timer, so there is no extra window in which an exit could lose an update.
 */
export class DiskMemento {
  private values: Record<string, unknown> = {};
  /** Copies handed to readers, made on the first read of a key and dropped when that key is updated. */
  private readCopies = new Map<string, unknown>();
  /** Settles when the write in progress (if any) and the one waiting behind it are done; never rejects. */
  private tail: Promise<void> = Promise.resolve();
  /** The write that has not started yet; updates made until it starts share it. */
  private waiting?: Promise<void>;
  /** Writes started since start (diagnostics and tests). */
  writes = 0;
  /** Where a damaged state file was moved on the last start, when there was one. */
  quarantinedTo?: string;
  constructor(private readonly file: string) {}
  async initialize(): Promise<void> {
    let text: string;
    try { text = await fs.readFile(this.file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError("Invalid desktop state file");
      this.values = parsed as Record<string, unknown>;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // A damaged file must not keep the app from starting: keep it for inspection and begin empty.
      const moved = `${this.file}.corrupt-${Date.now()}`;
      try { await renameWithRetry(this.file, moved); this.quarantinedTo = moved; }
      catch { /* could not move it: the next successful write replaces it anyway */ }
      console.warn(`Desktop state file ${path.basename(this.file)} was damaged and has been set aside${this.quarantinedTo ? ` as ${path.basename(this.quarantinedTo)}` : ""}; starting empty.`);
      this.values = {};
    }
    this.readCopies.clear();
  }
  keys(): readonly string[] { return Object.keys(this.values); }
  /**
   * The stored value. Strings, numbers and booleans are returned as they are. An object or array is copied once and that copy
   * is returned to every reader until the key is updated (it used to be copied again for every call): a caller that changes
   * what it got changes what later readers of that key get, as with VS Code's own Memento, but never what is saved.
   */
  get<T>(key: string, fallback?: T): T | undefined {
    if (!Object.hasOwn(this.values, key)) return fallback;
    const value = this.values[key];
    if (value === null || typeof value !== "object") return value as T;
    let copy = this.readCopies.get(key);
    if (copy === undefined) { copy = structuredClone(value); this.readCopies.set(key, copy); }
    return copy as T;
  }
  update(key: string, value: unknown): Promise<void> {
    // Visible to get() right away; only the disk write is asynchronous.
    const next = { ...this.values };
    if (value === undefined) delete next[key]; else next[key] = structuredClone(value);
    this.values = next;
    this.readCopies.delete(key);
    if (!this.waiting) {
      const write = this.tail.then(async () => {
        // From here on a new update needs a write of its own: this one serializes what is known now.
        this.waiting = undefined;
        this.writes++;
        await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await writeFileDurable(this.file, JSON.stringify(this.values));
      });
      this.waiting = write;
      this.tail = write.catch(() => {});
    }
    return this.waiting;
  }
  /** Resolves once every update made so far has been written (or its write has failed). For shutdown paths. */
  async flush(): Promise<void> {
    for (let tail: Promise<void> | undefined; tail !== this.tail;) { tail = this.tail; await tail; }
  }
  setKeysForSync(_keys: readonly string[]): void { /* Desktop state is local-only. */ }
}
