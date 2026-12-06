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
import { folderKey, type FolderBackend, type FolderStoreHandle } from "@opencursor/core/stores/folderBackend";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { DiskMemento } from "./diskMemento";
import { savedWorkspacePath } from "./noFolder";

const KEY = /^[0-9a-f]{24}$/;

export { folderKey };

/** Opens the per-folder conversation stores of the desktop app on demand (`<storageDir>/workspaces/<key>`). */
export class DesktopFolderBackend implements FolderBackend {
  readonly workspacesDir: string;
  private readonly handles = new Map<string, Promise<FolderStoreHandle>>();
  private readonly remembered = new Set<string>();
  constructor(private readonly storageDir: string) {
    this.workspacesDir = path.join(storageDir, "workspaces");
  }

  keyFor(folder: string | undefined): string { return folderKey(folder); }

  /** Remember a folder the app bound to (the boot folder, the folder just switched to) so legacy stores can be named by hash. */
  remember(folder: string | undefined): void { if (folder) this.remembered.add(isRemoteRef(folder) ? folder : path.resolve(folder)); }

  async listKeys(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.workspacesDir, { withFileTypes: true });
      return entries.filter(entry => entry.isDirectory() && KEY.test(entry.name)).map(entry => entry.name).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  open(key: string): Promise<FolderStoreHandle> {
    if (!KEY.test(key)) return Promise.reject(new Error(`Invalid folder store key: ${key}`));
    let handle = this.handles.get(key);
    if (!handle) {
      handle = (async () => {
        const storageDir = path.join(this.workspacesDir, key);
        await fs.mkdir(storageDir, { recursive: true, mode: 0o700 });
        const workspaceState = new DiskMemento(path.join(storageDir, "workspace-state.json"));
        await workspaceState.initialize();
        return { key, workspaceState: workspaceState as unknown as FolderStoreHandle["workspaceState"], storageDir };
      })();
      // A failed open must be retryable.
      handle.catch(() => this.handles.delete(key));
      this.handles.set(key, handle);
    }
    return handle;
  }

  async knownFolders(): Promise<string[]> {
    const found = new Set<string>(this.remembered);
    const read = async (file: string): Promise<unknown> => {
      try { return JSON.parse(await fs.readFile(path.join(this.storageDir, file), "utf8")); } catch { return undefined; }
    };
    const recent = await read("recent-folders.json");
    const list = Array.isArray(recent) ? recent : (recent as { folders?: unknown } | undefined)?.folders;
    if (Array.isArray(list)) for (const item of list) {
      const value = (item as { path?: unknown } | null)?.path;
      if (typeof value === "string" && value) found.add(path.resolve(value));
    }
    const saved = savedWorkspacePath(await read("workspace.json"));
    if (saved) found.add(path.resolve(saved));
    return [...found];
  }
}
