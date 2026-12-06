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
import type { RecentFolder } from "@opencursor/ui/shared/desktopApi";
import { writeFileDurable } from "./diskMemento";
import { fail, isPlainLocalPath, sameFolder } from "./guard";

const MAX_FOLDERS = 12;
const MAX_TRUSTED = 500;
const READ_ATTEMPTS = 4;
const READ_RETRY_MS = 40;
interface Stored { path: string; lastOpenedAt: number }
/** Writes to one file are serialised across every FolderStore instance on it (the app and the desktop host each hold one). */
const chains = new Map<string, Promise<unknown>>();

/** Folders the user opened before (`recent-folders.json` in the app data folder), and the real paths of the ones they trusted. */
export class FolderStore {
  constructor(private readonly file: string) {}

  /** What was last read successfully (or written): used when a later read fails for a reason other than "there is no file". */
  private cache: { folders: Stored[]; trusted: string[] } | undefined;
  /** The file could not be read just now, so writes (which would replace it with what we guess) are refused. */
  private unreadable: Error | undefined;

  private parse(text: string): { folders: Stored[]; trusted: string[] } {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { folders?: unknown })?.folders;
    const trusted = (parsed as { trusted?: unknown })?.trusted;
    return {
      folders: Array.isArray(list) ? list.filter((item): item is Stored => !!item && typeof item.path === "string" && item.path.length > 0 && item.path.length <= 4096 && typeof item.lastOpenedAt === "number").slice(0, MAX_FOLDERS) : [],
      trusted: Array.isArray(trusted) ? trusted.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 4096).slice(0, MAX_TRUSTED) : [],
    };
  }
  private async readAll(): Promise<{ folders: Stored[]; trusted: string[] }> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      let text: string;
      try { text = await fs.readFile(this.file, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.unreadable = undefined; return this.cache = { folders: [], trusted: [] }; }
        // EBUSY / EPERM / EACCES: something else holds the file for a moment (antivirus, an indexer). Try again before giving up.
        lastError = error as Error;
        await new Promise(resolve => setTimeout(resolve, READ_RETRY_MS * (attempt + 1)));
        continue;
      }
      try { const value = this.parse(text); this.unreadable = undefined; return this.cache = value; }
      catch {
        // Damaged JSON: set the file aside (never delete it) and start empty.
        await fs.rename(this.file, `${this.file}.corrupt-${Date.now()}`).catch(() => undefined);
        this.unreadable = undefined;
        return this.cache = { folders: [], trusted: [] };
      }
    }
    // Still unreadable: keep what we knew. It is NOT the same as an empty list, and nothing is written until a read works again.
    this.unreadable = lastError;
    return this.cache ?? { folders: [], trusted: [] };
  }
  private async read(): Promise<Stored[]> { return (await this.readAll()).folders; }
  private async write(list: Stored[], trusted?: string[]): Promise<void> {
    if (this.unreadable) throw new Error(`The recent folders file could not be read (${this.unreadable.message}); it was left as it is.`);
    const keep = trusted ?? (await this.readAll()).trusted;
    if (this.unreadable) throw new Error(`The recent folders file could not be read (${(this.unreadable as Error).message}); it was left as it is.`);
    await writeFileDurable(this.file, JSON.stringify({ folders: list, trusted: keep }));
    this.cache = { folders: list, trusted: keep };
  }
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = (chains.get(this.file) ?? Promise.resolve()).then(task, task);
    chains.set(this.file, run.catch(() => undefined));
    return run;
  }

  /** Has the user confirmed they trust this folder? `folder` must be a real path (fs.realpath). */
  isTrusted(folder: string): Promise<boolean> {
    return this.serial(async () => (await this.readAll()).trusted.some(item => sameFolder(item, folder)));
  }
  /** Remembers the user's "Trust this folder?" answer for a real path. */
  trust(folder: string): Promise<void> {
    return this.serial(async () => {
      const { folders, trusted } = await this.readAll();
      if (trusted.some(item => sameFolder(item, folder))) return;
      await this.write(folders, [...trusted, folder].slice(-MAX_TRUSTED));
    });
  }

  /** Remembers a folder as the most recent one. */
  record(folder: string): Promise<void> {
    return this.serial(async () => {
      const list = (await this.read()).filter(item => !sameFolder(item.path, folder));
      list.unshift({ path: folder, lastOpenedAt: Date.now() });
      await this.write(list.slice(0, MAX_FOLDERS));
    });
  }
  async recent(): Promise<RecentFolder[]> {
    const list = await this.serial(() => this.read());
    return Promise.all(list.map(async item => ({
      path: item.path, name: path.basename(item.path) || item.path, lastOpenedAt: item.lastOpenedAt,
      exists: !!(await fs.stat(item.path).catch(() => undefined))?.isDirectory(),
    })));
  }
  async forget(folder: string): Promise<RecentFolder[]> {
    await this.serial(async () => {
      const { folders: list, trusted } = await this.readAll();
      const next = list.filter(item => !sameFolder(item.path, folder));
      // Forgetting a folder also takes back the trust given to it.
      const kept = trusted.filter(item => !sameFolder(item, folder));
      if (next.length !== list.length || kept.length !== trusted.length) await this.write(next, kept);
    });
    return this.recent();
  }
  /** The stored folder that `requested` names (real paths compared); only remembered folders can be selected. */
  async resolve(requested: unknown): Promise<string> {
    if (typeof requested !== "string" || !requested || requested.length > 4096 || requested.includes("\0")) fail("BAD_ARGUMENT", "Invalid folder");
    const stored = await this.serial(() => this.read());
    // A remembered folder is one the user chose, so it may be resolved as written. Anything else must
    // be a plain local path before any file system call (UNC paths would reach the network).
    if (!stored.some(item => sameFolder(item.path, requested)) && !isPlainLocalPath(requested)) fail("BAD_ARGUMENT", "Choose a folder from the recent list or use Open folder");
    const real = await fs.realpath(requested).catch(() => fail("NOT_FOUND", "That folder is no longer available"));
    if (!(await fs.stat(real).catch(() => undefined))?.isDirectory()) fail("NOT_A_DIRECTORY", "That folder is no longer available");
    for (const item of stored) {
      const known = await fs.realpath(item.path).catch(() => undefined);
      if (known && sameFolder(known, real)) return real;
    }
    return fail("BAD_ARGUMENT", "Choose a folder from the recent list or use Open folder");
  }
}
