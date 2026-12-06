/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Test double for the desktop's FolderBackend: real directories, a disk-backed Memento with the same
// `workspace-state.json` layout, and the same namespace hash as apps/desktop (single source of truth in production).

import * as fs from "node:fs";
import * as path from "node:path";
import type { FolderBackend, FolderStoreHandle } from "./folderBackend";
import { SESSION_SIDECAR_FILE, folderKey } from "./folderBackend";
import { ConversationStore } from "./conversationStore";

export class FileMemento {
  private values: Record<string, unknown> = {};
  constructor(private readonly file: string) {
    try { this.values = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* new namespace */ }
  }
  keys(): readonly string[] { return Object.keys(this.values); }
  get<T>(key: string, fallback?: T): T | undefined { return Object.hasOwn(this.values, key) ? structuredClone(this.values[key]) as T : fallback; }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) delete this.values[key]; else this.values[key] = structuredClone(value);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.values));
  }
}

export const namespaceKey = folderKey;

export function createFakeBackend(root: string, known: string[] = []) {
  const workspacesDir = path.join(root, "workspaces");
  const handles = new Map<string, FolderStoreHandle>();
  const backend: FolderBackend & { known: string[]; opens: string[] } = {
    workspacesDir, known, opens: [],
    keyFor: namespaceKey,
    async listKeys() { try { return fs.readdirSync(workspacesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } },
    async open(key) {
      backend.opens.push(key);
      let handle = handles.get(key);
      if (!handle) {
        const storageDir = path.join(workspacesDir, key);
        fs.mkdirSync(storageDir, { recursive: true });
        handle = { key, storageDir, workspaceState: new FileMemento(path.join(storageDir, "workspace-state.json")) as never };
        handles.set(key, handle);
      }
      return handle;
    },
    async knownFolders() { return backend.known; },
  };
  return backend;
}

/** Seeds one namespace through the real store; `meta` mimics a store written by this version. */
export async function seedFolder(backend: ReturnType<typeof createFakeBackend>, folder: string | undefined, titles: string[], options: { meta?: boolean; sidecar?: boolean } = {}) {
  const key = backend.keyFor(folder);
  const handle = await backend.open(key);
  const store = new ConversationStore({ globalState: { get: (_k: string, f?: unknown) => f, update: async () => {} }, workspaceState: handle.workspaceState, storageUri: { fsPath: handle.storageDir } } as never);
  const ids: string[] = [];
  for (const title of titles) {
    const conversation = await store.create();
    await store.update(conversation.id, { title, turns: [{ role: "user", text: `hello ${title}` } as never] });
    ids.push(conversation.id);
  }
  if (options.meta) await store.setFolderMeta({ path: folder ?? null, name: path.basename(folder ?? "No folder"), lastOpenedAt: 5 });
  await store.flush();
  if (!options.sidecar) fs.rmSync(path.join(handle.storageDir, SESSION_SIDECAR_FILE), { force: true });
  return { key, ids, storageDir: handle.storageDir };
}

