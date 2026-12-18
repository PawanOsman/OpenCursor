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
import { createHash } from "node:crypto";
import { atomicWrite } from "./durableFiles";
import { logError } from "../logging";
import { readTranscript } from "./transcriptFile";
import { folderDisplayName } from "../shared/sessionFolders";
import { FOLDER_META_KEY, SESSION_SIDECAR_FILE, type FolderBackend, type FolderMeta, type SessionSidecar, type SessionSidecarEntry } from "./folderBackend";

/** One namespace of `<data>/workspaces`, as the cross-folder session list sees it. */
export interface IndexedFolder {
  key: string;
  /** null: the folder could not be recovered (shown as "Unknown folder"). */
  folder: FolderMeta | null;
  sessions: SessionSidecarEntry[];
}

const SIDECAR_WRITE_DELAY_MS = 400;
const SCAN_CONCURRENCY = 8;
const LEGACY_STATE_FILE = "workspace-state.json";
const CONVERSATIONS_KEY = "ocursor.conversations";
/** Transcript recovery of an unknown folder: at most this many newest transcripts, each at most this big. */
const RECOVERY_TRANSCRIPTS = 3;
const RECOVERY_MAX_BYTES = 2 * 1024 * 1024;

const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function entryFrom(value: unknown): SessionSidecarEntry | undefined {
  const raw = value as Partial<SessionSidecarEntry> | null;
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) return undefined;
  const updatedAt = finiteNumber(raw.updatedAt) ? raw.updatedAt : 0;
  return {
    id: raw.id, title: typeof raw.title === "string" ? raw.title : "New Chat",
    createdAt: finiteNumber(raw.createdAt) ? raw.createdAt : updatedAt, updatedAt,
    ...(finiteNumber(raw.archivedAt) ? { archivedAt: raw.archivedAt } : {}),
    ...(typeof raw.forkedFrom === "string" ? { forkedFrom: raw.forkedFrom } : {}),
    ...(finiteNumber(raw.pinnedAt) && raw.pinnedAt > 0 ? { pinnedAt: raw.pinnedAt } : {}),
    ...(finiteNumber(raw.pinOrder) ? { pinOrder: raw.pinOrder } : {}),
  };
}
function metaFrom(value: unknown): FolderMeta | null {
  const raw = value as Partial<FolderMeta> | null;
  if (!raw || typeof raw !== "object") return null;
  if (raw.path !== null && typeof raw.path !== "string") return null;
  return { path: raw.path, name: typeof raw.name === "string" ? raw.name : folderDisplayName(raw.path ?? undefined), lastOpenedAt: finiteNumber(raw.lastOpenedAt) ? raw.lastOpenedAt : 0 };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  }));
  return results;
}

/** Transcript file of a conversation (same name the ConversationStore uses). */
export function transcriptFileName(id: string): string {
  return `${createHash("sha256").update(id).digest("hex").slice(0, 32)}.json`;
}

/**
 * Lists every folder's sessions without reading a transcript: a ~100 byte/session sidecar per namespace,
 * or (once, for legacy namespaces) the metadata inside `workspace-state.json`.
 */
export class SessionIndex {
  private readonly pendingSidecars = new Map<string, { folder: FolderMeta | null; sessions: SessionSidecarEntry[] }>();
  private readonly lastWritten = new Map<string, string>();
  private readonly recoveryTried = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private dueAt = 0;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly backend: FolderBackend) {}

  private dir(key: string): string { return path.join(this.backend.workspacesDir, key); }

  /** Every namespace on disk. Corrupt files skip that namespace; this never throws. */
  async scan(): Promise<IndexedFolder[]> {
    let keys: string[] = [];
    try { keys = await this.backend.listKeys(); } catch (error) { logError("sessionIndex.listKeys", error); return []; }
    let known: string[] = [];
    try { known = await this.backend.knownFolders(); } catch (error) { logError("sessionIndex.knownFolders", error); }
    const byKey = new Map<string, string>();
    for (const folder of known) { try { byKey.set(this.backend.keyFor(folder), folder); } catch { /* unusable path */ } }
    const results = await mapLimit(keys, SCAN_CONCURRENCY, async (key) => {
      try { return await this.scanOne(key, byKey); } catch (error) { logError("sessionIndex.scan", error, { key }); return undefined; }
    });
    return results.filter((entry): entry is IndexedFolder => !!entry);
  }

  private async scanOne(key: string, known: Map<string, string>): Promise<IndexedFolder | undefined> {
    let sessions: SessionSidecarEntry[] | undefined;
    let stored: FolderMeta | null | undefined;
    const sidecar = await this.readSidecar(key);
    // The state file is written at once, the sidecar 400 ms later: after a crash in that window the
    // state file is the newer truth, so a sidecar older than it is not trusted for the session list.
    const stale = !!sidecar && await this.stateIsNewer(key, sidecar.savedAt);
    if (sidecar && !stale) { sessions = sidecar.sessions; stored = sidecar.folder; }
    else {
      const legacy = await this.readLegacy(key);
      if (!legacy && !sidecar) return undefined;
      sessions = legacy ? legacy.sessions : sidecar!.sessions;
      stored = legacy?.folder ?? sidecar?.folder;
    }
    const folder = await this.resolveFolder(key, stored, sessions, known);
    // Persist what was recovered so the next scan is a single tiny read.
    if (stale) this.lastWritten.delete(key);
    if (!sidecar || stale || (folder && !stored)) this.scheduleSidecar(key, folder, sessions);
    return { key, folder, sessions };
  }

  private async stateIsNewer(key: string, savedAt: number): Promise<boolean> {
    try { return (await fs.stat(path.join(this.dir(key), LEGACY_STATE_FILE))).mtimeMs > savedAt; }
    catch { return false; }
  }

  private async readSidecar(key: string): Promise<{ folder: FolderMeta | null; sessions: SessionSidecarEntry[]; savedAt: number } | undefined> {
    let text: string;
    try { text = await fs.readFile(path.join(this.dir(key), SESSION_SIDECAR_FILE), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") logError("sessionIndex.sidecar", error, { key }); return undefined; }
    try {
      const parsed = JSON.parse(text) as Partial<SessionSidecar>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sessions)) return undefined;
      this.lastWritten.set(key, JSON.stringify({ folder: parsed.folder ?? null, sessions: parsed.sessions }));
      return { folder: parsed.folder ? metaFrom(parsed.folder) : null, sessions: parsed.sessions.map(entryFrom).filter((entry): entry is SessionSidecarEntry => !!entry), savedAt: finiteNumber(parsed.savedAt) ? parsed.savedAt : 0 };
    } catch (error) { logError("sessionIndex.sidecar", error, { key }); return undefined; }
  }

  /** Legacy namespace (no sidecar yet): metadata only; inline bodies of very old stores are ignored. */
  private async readLegacy(key: string): Promise<{ folder: FolderMeta | null; sessions: SessionSidecarEntry[] } | undefined> {
    let text: string;
    try { text = await fs.readFile(path.join(this.dir(key), LEGACY_STATE_FILE), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") logError("sessionIndex.legacy", error, { key }); return undefined; }
    try {
      const state = JSON.parse(text) as Record<string, unknown>;
      if (!state || typeof state !== "object" || Array.isArray(state)) return undefined;
      const list = Array.isArray(state[CONVERSATIONS_KEY]) ? state[CONVERSATIONS_KEY] as unknown[] : [];
      return { folder: state[FOLDER_META_KEY] ? metaFrom(state[FOLDER_META_KEY]) : null, sessions: list.map(entryFrom).filter((entry): entry is SessionSidecarEntry => !!entry) };
    } catch (error) { logError("sessionIndex.legacy", error, { key }); return undefined; }
  }

  /** Recovery order of SPEC4 1.1; the first hit wins. null = unknown. */
  async resolveFolder(key: string, stored: FolderMeta | null | undefined, sessions: SessionSidecarEntry[], known: Map<string, string>): Promise<FolderMeta | null> {
    if (stored) return stored;
    const lastOpenedAt = sessions.reduce((latest, session) => Math.max(latest, session.updatedAt), 0);
    if (key === this.backend.keyFor(undefined)) return { path: null, name: "No folder", lastOpenedAt };
    const hit = known.get(key);
    if (hit) return { path: hit, name: folderDisplayName(hit), lastOpenedAt };
    if (this.recoveryTried.has(key)) return null;
    this.recoveryTried.add(key);
    const recovered = await this.recoverFromTranscripts(key, sessions);
    return recovered ? { path: recovered, name: folderDisplayName(recovered), lastOpenedAt } : null;
  }

  /** Best effort: the folder a recent run recorded, accepted only when it hashes to this namespace. */
  private async recoverFromTranscripts(key: string, sessions: SessionSidecarEntry[]): Promise<string | undefined> {
    const newest = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECOVERY_TRANSCRIPTS);
    for (const session of newest) {
      try {
        const file = path.join(this.dir(key), "conversations", transcriptFileName(session.id));
        if ((await fs.stat(file)).size > RECOVERY_MAX_BYTES) continue;
        // The shared reader: a transcript is its base file plus a journal of later saves (transcriptFile.ts).
        const body = (await readTranscript(file)).body as { runEvents?: { type?: string; data?: { workspaceRoot?: unknown } }[] };
        for (const event of Array.isArray(body.runEvents) ? body.runEvents : []) {
          const candidate = event?.type === "run-start" ? event.data?.workspaceRoot : undefined;
          if (typeof candidate === "string" && candidate && this.backend.keyFor(candidate) === key) return candidate;
        }
      } catch { /* missing or unreadable transcript: try the next one */ }
    }
    return undefined;
  }

  /** Debounced, atomic rewrite of one namespace's sidecar; the latest data wins. */
  scheduleSidecar(key: string, folder: FolderMeta | null, sessions: SessionSidecarEntry[], delayMs = SIDECAR_WRITE_DELAY_MS): void {
    this.pendingSidecars.set(key, { folder, sessions });
    const due = Date.now() + delayMs;
    if (this.timer && this.dueAt <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => { void this.flush(); }, delayMs);
  }

  /** Writes every pending sidecar now; resolves when they are on disk. Never rejects. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const batch = [...this.pendingSidecars];
    this.pendingSidecars.clear();
    if (batch.length) {
      this.writes = this.writes.then(async () => {
        for (const [key, { folder, sessions }] of batch) {
          const signature = JSON.stringify({ folder, sessions });
          if (this.lastWritten.get(key) === signature) continue;
          try {
            await fs.mkdir(this.dir(key), { recursive: true, mode: 0o700 });
            const sidecar: SessionSidecar = { version: 1, folder, sessions, savedAt: Date.now() };
            await atomicWrite(path.join(this.dir(key), SESSION_SIDECAR_FILE), JSON.stringify(sidecar));
            this.lastWritten.set(key, signature);
          } catch (error) { logError("sessionIndex.write", error, { key }); }
        }
      });
    }
    return this.writes;
  }
}
