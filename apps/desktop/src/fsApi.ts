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
import { DESKTOP_LIMITS, type FsEntry, type FsFindHit, type FsFindResult, type FsListResult, type FsReadResult, type FsStat } from "@opencursor/ui/shared/desktopApi";
import { fail, handle, isInside, opts, optStr, resolveInside, resolveRoot, str, type IpcHost } from "./ipcCommon";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { assertKnownRemoteRef } from "./ssh/remoteRoots";
import { cancelRemoteSearches, findRemote, listRemote, readRemote, statRemote } from "./ssh/remoteFsApi";

const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".bmp": "image/bmp" };
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".cache", "target"]);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const yieldToLoop = () => new Promise<void>(resolve => setImmediate(resolve));

export function hasNul(buffer: Uint8Array, length = 8192): boolean {
  const end = Math.min(buffer.length, length);
  for (let i = 0; i < end; i++) if (buffer[i] === 0) return true;
  return false;
}
export function joinRel(dir: string, name: string): string { return dir ? `${dir}/${name}` : name; }

async function readHead(file: string, bytes: number): Promise<{ buffer: Buffer; size: number }> {
  const handle = await fs.open(file, "r").catch(() => fail("UNREADABLE", "Cannot open the file"));
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, bytes));
    const { bytesRead } = buffer.length ? await handle.read(buffer, 0, buffer.length, 0) : { bytesRead: 0 };
    return { buffer: buffer.subarray(0, bytesRead), size };
  } finally { await handle.close().catch(() => undefined); }
}

export async function listDir(root: string, relPath: unknown): Promise<FsListResult> {
  const dir = await resolveInside(root, relPath);
  const info = await fs.stat(dir.abs).catch(() => fail("UNREADABLE", "Cannot read the folder"));
  if (!info.isDirectory()) fail("NOT_A_DIRECTORY", "Not a folder");
  const names = await fs.readdir(dir.abs, { withFileTypes: true }).catch(() => fail("UNREADABLE", "Cannot read the folder"));
  const realRoot = await fs.realpath(root);
  const entries: FsEntry[] = [];
  for (let i = 0; i < names.length; i += 64) {
    const batch = await Promise.all(names.slice(i, i + 64).map(async (dirent): Promise<FsEntry> => {
      const full = path.join(dir.abs, dirent.name);
      const entry: FsEntry = { name: dirent.name, path: joinRel(dir.rel, dirent.name), dir: dirent.isDirectory(), size: 0 };
      try {
        if (dirent.isSymbolicLink()) {
          entry.link = true;
          const real = await fs.realpath(full);
          if (!isInside(realRoot, real)) { entry.outside = true; return entry; }
          const target = await fs.stat(real);
          entry.dir = target.isDirectory(); entry.size = target.isFile() ? target.size : 0;
        } else if (dirent.isFile()) entry.size = (await fs.stat(full)).size;
      } catch { /* broken link or racing delete: show it with defaults */ if (entry.link) entry.outside = true; }
      return entry;
    }));
    entries.push(...batch);
  }
  entries.sort((a, b) => a.dir === b.dir ? collator.compare(a.name, b.name) : a.dir ? -1 : 1);
  const truncated = entries.length > DESKTOP_LIMITS.fsListEntries;
  return { root, path: dir.rel, entries: truncated ? entries.slice(0, DESKTOP_LIMITS.fsListEntries) : entries, truncated };
}

export async function readFileInRoot(root: string, relPath: unknown): Promise<FsReadResult> {
  const file = await resolveInside(root, relPath);
  if (!file.rel) fail("NOT_A_FILE", "Not a file");
  const info = await fs.stat(file.abs).catch(() => fail("UNREADABLE", "Cannot read the file"));
  if (!info.isFile()) fail("NOT_A_FILE", "Not a file");
  const mime = IMAGE_MIME[path.extname(file.abs).toLowerCase()];
  if (mime && info.size <= DESKTOP_LIMITS.fsImageBytes) {
    const { buffer } = await readHead(file.abs, DESKTOP_LIMITS.fsImageBytes);
    return { path: file.rel, size: info.size, binary: true, text: "", truncated: false, preview: { mime, dataUrl: `data:${mime};base64,${buffer.toString("base64")}` } };
  }
  const { buffer, size } = await readHead(file.abs, DESKTOP_LIMITS.fsReadBytes);
  if (hasNul(buffer)) return { path: file.rel, size, binary: true, text: "", truncated: false };
  const truncated = size > buffer.length;
  let text = new TextDecoder("utf-8").decode(buffer);
  if (truncated && text.endsWith("�")) text = text.slice(0, -1);
  return { path: file.rel, size, binary: false, text, truncated };
}

export async function statInRoot(root: string, relPath: unknown): Promise<FsStat> {
  const target = await resolveInside(root, relPath);
  const info = await fs.stat(target.abs).catch(() => fail("UNREADABLE", "Cannot read the path"));
  return { path: target.rel, dir: info.isDirectory(), size: info.isFile() ? info.size : 0, mtimeMs: info.mtimeMs };
}

const searches = new Map<string, AbortController>();

export async function findInRoot(root: string, query: string, content: boolean, scope: string): Promise<FsFindResult> {
  searches.get(scope)?.abort();
  const controller = new AbortController();
  searches.set(scope, controller);
  const { signal } = controller;
  const deadline = Date.now() + DESKTOP_LIMITS.fsFindTimeoutMs;
  const needle = query.toLowerCase();
  const results: FsFindHit[] = [];
  let truncated = false, visited = 0, ticks = 0;
  const stack: Array<{ abs: string; rel: string }> = [{ abs: await fs.realpath(root), rel: "" }];
  try {
    walk: while (stack.length) {
      const dir = stack.pop()!;
      const entries = await fs.readdir(dir.abs, { withFileTypes: true }).catch(() => []);
      // Visit in name order so results are stable; pushing reversed keeps folders depth-first alphabetical.
      entries.sort((a, b) => collator.compare(a.name, b.name));
      const folders: Array<{ abs: string; rel: string }> = [];
      for (const entry of entries) {
        if (signal.aborted) return { results: [], truncated: false };
        if (++ticks % 200 === 0) await yieldToLoop();
        if (Date.now() > deadline) { truncated = true; break walk; }
        if (entry.isSymbolicLink()) continue;
        const rel = joinRel(dir.rel, entry.name), abs = path.join(dir.abs, entry.name);
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) folders.push({ abs, rel }); continue; }
        if (!entry.isFile()) continue;
        if (++visited > DESKTOP_LIMITS.fsFindFiles) { truncated = true; break walk; }
        if (!content) {
          if (rel.toLowerCase().includes(needle)) {
            results.push({ path: rel });
            if (results.length >= DESKTOP_LIMITS.fsFindResults) { truncated = true; break walk; }
          }
          continue;
        }
        const head = await readHead(abs, DESKTOP_LIMITS.fsReadBytes).catch(() => undefined);
        if (!head || hasNul(head.buffer)) continue;
        const lines = head.buffer.toString("utf8").split(/\r?\n/);
        let perFile = 0;
        for (let n = 0; n < lines.length; n++) {
          if (!lines[n].toLowerCase().includes(needle)) continue;
          results.push({ path: rel, line: n + 1, text: lines[n].slice(0, 300) });
          if (results.length >= DESKTOP_LIMITS.fsFindResults) { truncated = true; break walk; }
          if (++perFile >= 50) break;
        }
      }
      for (let i = folders.length - 1; i >= 0; i--) stack.push(folders[i]);
    }
  } finally { if (searches.get(scope) === controller) searches.delete(scope); }
  if (signal.aborted) return { results: [], truncated: false };
  if (!content) results.sort((a, b) => a.path.length - b.path.length || collator.compare(a.path, b.path));
  return { results, truncated };
}

export function cancelSearches(): void { for (const controller of searches.values()) controller.abort(); searches.clear(); cancelRemoteSearches(); }

export function registerFsApi(host: IpcHost): void {
  handle(host, "desktop:fs:list", async (_event, raw) => {
    const o = opts(raw);
    if (isRemoteRef(o.root)) return listRemote(assertKnownRemoteRef(o.root), optStr(o.path, "path") ?? "");
    return listDir(await resolveRoot(host, o.root), optStr(o.path, "path") ?? "");
  });
  handle(host, "desktop:fs:read", async (_event, raw) => {
    const o = opts(raw);
    if (isRemoteRef(o.root)) return readRemote(assertKnownRemoteRef(o.root), str(o.path, "path"));
    return readFileInRoot(await resolveRoot(host, o.root), str(o.path, "path"));
  });
  handle(host, "desktop:fs:stat", async (_event, raw) => {
    const o = opts(raw);
    if (isRemoteRef(o.root)) return statRemote(assertKnownRemoteRef(o.root), str(o.path, "path"));
    return statInRoot(await resolveRoot(host, o.root), str(o.path, "path"));
  });
  handle(host, "desktop:fs:find", async (_event, raw) => {
    const o = opts(raw);
    const query = str(o.query, "query", 200).trim();
    if (!query) fail("BAD_ARGUMENT", "query is empty");
    const scope = optStr(o.scope, "scope", 40) ?? "default";
    if (!/^[A-Za-z0-9_.:-]{1,40}$/.test(scope)) fail("BAD_ARGUMENT", "scope is invalid");
    if (o.content !== undefined && typeof o.content !== "boolean") fail("BAD_ARGUMENT", "content must be a boolean");
    if (isRemoteRef(o.root)) return findRemote(assertKnownRemoteRef(o.root), query, o.content === true, scope);
    return findInRoot(await resolveRoot(host, o.root), query, o.content === true, scope);
  });
}
