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
 * Desktop state in one JSON file. Reads see every update at once (the value is set in memory before anything is written), and the
 * writes are queued one after another, each saving everything known at that moment, so quick consecutive updates lose nothing.
 */
export class DiskMemento {
  private values: Record<string, unknown> = {};
  private tail: Promise<void> = Promise.resolve();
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
  }
  keys(): readonly string[] { return Object.keys(this.values); }
  get<T>(key: string, fallback?: T): T | undefined { return Object.hasOwn(this.values, key) ? structuredClone(this.values[key]) as T : fallback; }
  update(key: string, value: unknown): Promise<void> {
    // Visible to get() right away; only the disk write is asynchronous.
    const next = { ...this.values };
    if (value === undefined) delete next[key]; else next[key] = structuredClone(value);
    this.values = next;
    const operation = this.tail.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await writeFileDurable(this.file, JSON.stringify(this.values));
    });
    this.tail = operation.catch(() => {});
    return operation;
  }
  setKeysForSync(_keys: readonly string[]): void { /* Desktop state is local-only. */ }
}
