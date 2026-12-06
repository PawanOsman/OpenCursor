/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { COMPUTER_ACTIONS, COMPUTER_LIMITS, type ComputerAuditEntry } from "@opencursor/core/agent/computer/types";

const clip = (value: unknown, max: number): string | undefined => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, max) : undefined;

/**
 * Last line of defence for the audit log: entries are bounded, control characters stripped, and typed text or
 * clipboard text is replaced by its length unless logTypedText allows the typed text (never clipboard text).
 */
export function sanitizeEntry(entry: ComputerAuditEntry, logTypedText: boolean): ComputerAuditEntry {
  const action = COMPUTER_ACTIONS.includes(entry.action) ? entry.action : "wait";
  let summary = clip(entry.summary, 300) ?? action;
  if (action === "write_clipboard" && !/^write_clipboard \[\d+ chars\]$/.test(summary)) summary = "write_clipboard [text]";
  if (action === "type" && !logTypedText && !/^type \[\d+ chars\]$/.test(summary)) {
    const quoted = /^type\s+["'“](.*)["'”]$/s.exec(summary);
    summary = quoted ? `type [${quoted[1].length} chars]` : "type [text]";
  }
  const result = entry.result === "denied" || entry.result === "error" || entry.result === "stopped" ? entry.result : "ok";
  return {
    at: Number.isFinite(entry.at) ? Math.round(entry.at) : Date.now(),
    ...(entry.convId ? { convId: clip(entry.convId, 100) } : {}),
    action,
    summary,
    ...(entry.app ? { app: clip(entry.app, 200) } : {}),
    ...(entry.title ? { title: clip(entry.title, 200) } : {}),
    result,
    ...(entry.detail ? { detail: clip(entry.detail, 400) } : {}),
    durationMs: Number.isFinite(entry.durationMs) ? Math.max(0, Math.round(entry.durationMs)) : 0,
    ...(entry.approval ? { approval: entry.approval } : {}),
  };
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface AuditChainResult {
  /** False when a line was changed, removed or inserted after the chain began. */
  ok: boolean;
  /** Lines that carry a link to the line before them. */
  chained: number;
  /** Lines written before the chain existed (old versions); they cannot be checked. */
  legacy: number;
  /** 1-based number of the first line that does not match its predecessor. */
  brokenAt?: number;
}

/**
 * Each line carries `prev`, the sha256 of the line before it (the raw text, without its newline). Editing or deleting a line in the
 * middle breaks every later link. Rotation (which drops the oldest lines whole) leaves the rest valid, so the first line's link is
 * not required to match anything.
 *
 * Limits, on purpose: the chain is unkeyed. It shows accidental damage and edits in the middle of the log, but anyone who can write
 * the file can rewrite the whole chain, drop the newest lines, or strip every `prev` (that reads as an old log). Nothing in the app
 * may describe it as protection against someone with access to this user's files; a log that must resist that has to be copied to
 * a place the agent and this Windows user cannot write.
 */
export function verifyAuditChain(text: string): AuditChainResult {
  const lines = text.split("\n").filter(line => line.trim());
  let previous: string | undefined;
  let chained = 0, legacy = 0;
  for (let i = 0; i < lines.length; i++) {
    let prev: unknown;
    try { prev = (JSON.parse(lines[i]) as { prev?: unknown }).prev; } catch { return { ok: false, chained, legacy, brokenAt: i + 1 }; }
    if (typeof prev !== "string") {
      if (chained > 0) return { ok: false, chained, legacy, brokenAt: i + 1 };
      legacy++;
    } else {
      if (previous !== undefined && chained > 0 && prev !== previous) return { ok: false, chained, legacy, brokenAt: i + 1 };
      chained++;
    }
    previous = sha256(lines[i]);
  }
  return { ok: true, chained, legacy };
}

export interface AuditOptions {
  file: string;
  maxEntries?: number;
  maxBytes?: number;
  logTypedText?: () => boolean;
}

/** Append-only JSONL, serialised writes, newest N entries kept (rewritten on rotation). */
export class AuditLog {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private queue: Promise<unknown> = Promise.resolve();
  private lines = -1;
  private bytes = 0;
  /** sha256 of the newest line on disk ("" for an empty log): the next line's link. */
  private lastHash = "";

  constructor(private readonly options: AuditOptions) {
    this.maxEntries = options.maxEntries ?? COMPUTER_LIMITS.auditEntries;
    this.maxBytes = options.maxBytes ?? COMPUTER_LIMITS.auditFileBytes;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Fire-and-forget; never throws. */
  append(entry: ComputerAuditEntry): void {
    const clean = sanitizeEntry(entry, this.options.logTypedText?.() ?? false);
    void this.enqueue(async () => {
      await fs.mkdir(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
      if (this.lines < 0) await this.measure();
      const body = JSON.stringify({ ...clean, prev: this.lastHash });
      const line = body + "\n";
      await fs.appendFile(this.options.file, line, { mode: 0o600 });
      this.lastHash = sha256(body);
      this.lines++;
      this.bytes += Buffer.byteLength(line);
      // The file may run a little past the entry limit (list() still returns only the newest maxEntries): trimming to exactly the limit
      // would rewrite the whole file on every append once it is full.
      if (this.lines > this.maxEntries + Math.max(1, Math.floor(this.maxEntries / 10)) || this.bytes > this.maxBytes) await this.rotate();
    }).catch(() => undefined);
  }

  /** Valid lines with their raw text (the chain hashes the raw text, so rotation keeps it untouched). */
  private async readRaw(): Promise<Array<{ raw: string; entry: ComputerAuditEntry }>> {
    let text: string;
    try { text = await fs.readFile(this.options.file, "utf8"); } catch { return []; }
    const out: Array<{ raw: string; entry: ComputerAuditEntry }> = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as ComputerAuditEntry & { prev?: unknown };
        if (parsed && typeof parsed === "object" && typeof parsed.at === "number" && typeof parsed.summary === "string") {
          const { prev: _prev, ...entry } = parsed;
          out.push({ raw: line, entry });
        }
      } catch { /* corrupt line: skipped */ }
    }
    return out;
  }
  private async read(): Promise<ComputerAuditEntry[]> { return (await this.readRaw()).map(item => item.entry); }

  /** Checks the hash chain of the log file on disk. */
  verify(): Promise<AuditChainResult> {
    return this.enqueue(async () => verifyAuditChain(await fs.readFile(this.options.file, "utf8").catch(() => "")));
  }

  private async measure(): Promise<void> {
    const raw = await this.readRaw();
    this.lastHash = raw.length ? sha256(raw[raw.length - 1].raw) : "";
    this.lines = raw.length;
    this.bytes = await fs.stat(this.options.file).then(s => s.size).catch(() => 0);
  }

  private async rotate(): Promise<void> {
    let lines = (await this.readRaw()).slice(-this.maxEntries).map(item => item.raw);
    // Size rotation trims to three quarters of the ceiling so the file is not rewritten on every append.
    let total = lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);
    while (total > this.maxBytes * 0.75 && lines.length > 1) { total -= Buffer.byteLength(lines[0]) + 1; lines = lines.slice(1); }
    const keep = lines;
    const text = lines.join("\n") + (lines.length ? "\n" : "");
    const tmp = `${this.options.file}.tmp`;
    await fs.writeFile(tmp, text, { mode: 0o600 });
    await fs.rename(tmp, this.options.file);
    this.lines = keep.length;
    this.bytes = Buffer.byteLength(text);
  }

  /** Newest first. */
  list(limit = 200): Promise<ComputerAuditEntry[]> {
    const n = Math.max(1, Math.min(this.maxEntries, Math.round(limit) || 200));
    return this.enqueue(async () => (await this.read()).slice(-n).reverse());
  }

  clear(): Promise<void> {
    return this.enqueue(async () => {
      await fs.mkdir(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
      await fs.writeFile(this.options.file, "", { mode: 0o600 });
      this.lines = 0;
      this.bytes = 0;
      this.lastHash = "";
    });
  }

  /** Resolves when every queued write is on disk (tests, shutdown). */
  flush(): Promise<void> { return this.queue.then(() => undefined); }
}
