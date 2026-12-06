/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Disk store for picked page elements (<userData>/browser/elements/<id>.json). Electron-free; the directory is injected.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type { BrowserElementPayload } from "@opencursor/core/agent/browser/types";

export const ELEMENT_ID = /^el_[0-9a-f]{8}$/;
export const RETENTION = { days: 30, files: 300 } as const;
const MAX_FILE_BYTES = 400_000;

export const isElementId = (value: unknown): value is string => typeof value === "string" && ELEMENT_ID.test(value);
export const newElementId = (): string => `el_${crypto.randomBytes(4).toString("hex")}`;

export class ElementStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!isElementId(id)) throw new Error("invalid element id");
    return path.join(this.dir, `${id}.json`);
  }

  async save(payload: BrowserElementPayload): Promise<void> {
    const target = this.file(payload.id);
    await fs.mkdir(this.dir, { recursive: true });
    const text = JSON.stringify(payload);
    if (text.length > MAX_FILE_BYTES) throw new Error("element is too large to store");
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, target);
  }

  async read(id: string): Promise<BrowserElementPayload | undefined> {
    if (!isElementId(id)) return undefined;
    try {
      const raw = JSON.parse(await fs.readFile(this.file(id), "utf8")) as BrowserElementPayload;
      return raw && raw.id === id ? raw : undefined;
    } catch { return undefined; }
  }

  /** Drops files older than the retention window, then the oldest beyond the file cap. Returns how many were removed. */
  async prune(now = Date.now()): Promise<number> {
    let names: string[];
    try { names = (await fs.readdir(this.dir)).filter(n => n.endsWith(".json")); } catch { return 0; }
    const stats = (await Promise.all(names.map(async name => {
      try { return { name, mtime: (await fs.stat(path.join(this.dir, name))).mtimeMs }; } catch { return undefined; }
    }))).filter((x): x is { name: string; mtime: number } => !!x).sort((a, b) => b.mtime - a.mtime);
    const cutoff = now - RETENTION.days * 86_400_000;
    const doomed = stats.filter((s, i) => s.mtime < cutoff || i >= RETENTION.files);
    await Promise.all(doomed.map(s => fs.rm(path.join(this.dir, s.name), { force: true })));
    return doomed.length;
  }
}
