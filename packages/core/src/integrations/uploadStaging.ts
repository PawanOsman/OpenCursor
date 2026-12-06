/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Assembles chunked uploads from the Settings page (a message is capped at 4 MiB, so a skill archive is sent in
 * small base64 chunks) into temporary files below `<contentDir>/.staging`. Files are removed on install, cancel,
 * error, dispose and (after one hour) by a start-up sweep.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { SKILL_LIMITS } from "./skillArchive";

export const UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_CHUNK_BASE64 = 900 * 1024;
export const MAX_CONCURRENT_UPLOADS = 2;
export const MAX_STAGED_BYTES = 100 * 1024 * 1024;
const STALE_MS = 60 * 60 * 1000;
const IDLE_MS = 3 * 60 * 1000;

interface Upload { id: string; name: string; total: number; next: number; bytes: number; file: string; done: boolean; owned: boolean; last: number; }

export class UploadStaging {
  private readonly uploads = new Map<string, Upload>();

  constructor(private readonly dir: string) {}

  /** Remove staged files older than an hour (from crashed sessions). */
  async sweep(now = Date.now()): Promise<void> {
    let names: string[] = [];
    try { names = await fs.readdir(this.dir); } catch { return; }
    for (const name of names) {
      const file = path.join(this.dir, name);
      try { if (now - (await fs.stat(file)).mtimeMs > STALE_MS) await fs.rm(file, { force: true, recursive: true }); } catch { /* ignore */ }
    }
  }

  /** Drop abandoned in-progress uploads (dialog closed or page reloaded mid-upload). */
  private async expireIdle(now = Date.now()): Promise<void> {
    for (const upload of [...this.uploads.values()]) if (!upload.done && now - upload.last > IDLE_MS) await this.cancel(upload.id);
  }

  private stagedBytes(): number {
    let sum = 0;
    for (const upload of this.uploads.values()) if (upload.owned) sum += upload.bytes;
    return sum;
  }

  /** Append one chunk. Chunks must arrive in order. Returns the staged file path once the last chunk landed. */
  async addChunk(chunk: { uploadId: unknown; index: unknown; total: unknown; name: unknown; dataBase64: unknown }): Promise<{ done: boolean; file?: string; name: string; bytes: number }> {
    const id = typeof chunk.uploadId === "string" ? chunk.uploadId : "";
    if (!UPLOAD_ID.test(id)) throw new Error("Invalid upload id.");
    const index = Number(chunk.index), total = Number(chunk.total);
    if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 2000 || index < 0 || index >= total) throw new Error("Invalid chunk position.");
    if (typeof chunk.dataBase64 !== "string" || chunk.dataBase64.length > MAX_CHUNK_BASE64) throw new Error("Chunk is too large.");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(chunk.dataBase64)) throw new Error("Chunk is not valid base64.");
    const name = (typeof chunk.name === "string" ? chunk.name : "upload").replace(/[\\/\0]/g, "_").slice(0, 120) || "upload";
    await this.expireIdle();
    let upload = this.uploads.get(id);
    if (!upload) {
      if (index !== 0) throw new Error("Upload did not start with the first chunk.");
      if ([...this.uploads.values()].filter((u) => !u.done).length >= MAX_CONCURRENT_UPLOADS) throw new Error("Too many uploads in progress.");
      await fs.mkdir(this.dir, { recursive: true });
      upload = { id, name, total, next: 0, bytes: 0, file: path.join(this.dir, `${id}.upload`), done: false, owned: true, last: Date.now() };
      await fs.writeFile(upload.file, Buffer.alloc(0), { mode: 0o600 });
      this.uploads.set(id, upload);
    }
    if (upload.done) throw new Error("Upload already completed.");
    if (index !== upload.next || total !== upload.total) { await this.cancel(id); throw new Error("Chunks arrived out of order."); }
    const data = Buffer.from(chunk.dataBase64, "base64");
    if (upload.bytes + data.length > SKILL_LIMITS.archiveBytes) { await this.cancel(id); throw new Error(`The file is larger than ${SKILL_LIMITS.archiveBytes / 1024 / 1024} MiB.`); }
    if (this.stagedBytes() + data.length > MAX_STAGED_BYTES) { await this.cancel(id); throw new Error("Too much staged data."); }
    try { await fs.appendFile(upload.file, data); } catch (error) { await this.cancel(id); throw error; }
    upload.bytes += data.length;
    upload.next++;
    upload.last = Date.now();
    if (upload.next === upload.total) { upload.done = true; return { done: true, file: upload.file, name: upload.name, bytes: upload.bytes }; }
    return { done: false, name: upload.name, bytes: upload.bytes };
  }

  /** Register a file the user picked (not staged: never deleted by this class). */
  registerExternal(id: string, file: string): void {
    this.uploads.set(id, { id, name: path.basename(file), total: 1, next: 1, bytes: 0, file, done: true, owned: false, last: Date.now() });
  }

  fileFor(id: unknown): string | undefined {
    if (typeof id !== "string") return undefined;
    const upload = this.uploads.get(id);
    return upload?.done ? upload.file : undefined;
  }

  nameFor(id: string): string | undefined { return this.uploads.get(id)?.name; }

  async cancel(id: unknown): Promise<void> {
    if (typeof id !== "string") return;
    const upload = this.uploads.get(id);
    if (!upload) return;
    this.uploads.delete(id);
    if (upload.owned) await fs.rm(upload.file, { force: true }).catch(() => undefined);
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.uploads.keys()].map((id) => this.cancel(id)));
  }

  get size(): number { return this.uploads.size; }
}
