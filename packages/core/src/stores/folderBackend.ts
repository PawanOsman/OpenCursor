/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "node:path";
import { createHash } from "node:crypto";
import type * as vscode from "@opencursor/host";
import type { WorkspaceController } from "../shared/sessionFolders";
import { isRemoteRef } from "../remote/ref";

/**
 * Namespace of a folder under `<data>/workspaces/`: sha256(path.resolve(folder) | "no-workspace")[:24].
 * The one hash implementation (desktop backend, VS Code storage directory and the test backend use it);
 * existing data is named by it and must never be renamed.
 */
export function folderKey(folder: string | undefined): string {
  // A remote workspace reference (ssh://host/path) is hashed as written: path.resolve would mangle it on Windows.
  return createHash("sha256").update(folder ? (isRemoteRef(folder) ? folder : path.resolve(folder)) : "no-workspace").digest("hex").slice(0, 24);
}

// CONTRACT (SPEC4.md): what the desktop app gives the core so it can open the per-folder
// conversation stores under `<data>/workspaces/<key>/`. The VS Code extension passes none of this
// and keeps its single workspace-scoped store.

/** Opened store of one folder (or of the no-folder bucket). */
export interface FolderStoreHandle {
  /** On-disk namespace: sha256(path.resolve(folder) | "no-workspace") first 24 hex. Never changes for existing data. */
  key: string;
  /** Persistent key/value state of that folder (`workspace-state.json`). */
  workspaceState: vscode.Memento;
  /** `<data>/workspaces/<key>`: holds `conversations/`, `runs/` and the sidecar. */
  storageDir: string;
}

export interface FolderBackend {
  /** `<data>/workspaces`. */
  readonly workspacesDir: string;
  /** Namespace of a folder; undefined = the no-folder bucket. Single source of truth (replaces the two inline hashes in context.ts and ui/sidebar/storage.ts). */
  keyFor(folder: string | undefined): string;
  /** Namespaces present on disk. */
  listKeys(): Promise<string[]>;
  /** Opens (creating when absent) one folder's state. Repeated calls return the same handle. */
  open(key: string): Promise<FolderStoreHandle>;
  /** Folders this install remembers (recent-folders.json plus workspace.json), used to name legacy stores. */
  knownFolders(): Promise<string[]>;
}

/** Everything the desktop hands the SidebarProvider to enable cross-folder sessions. */
export interface SidebarFolderOptions {
  backend: FolderBackend;
  /** Folder bound at boot; undefined = none. */
  initialFolder?: string;
  controller?: WorkspaceController;
}

/** Key in a folder's workspace state naming its folder. Written whenever the folder is opened. */
export const FOLDER_META_KEY = "ocursor.workspaceFolder";
export interface FolderMeta {
  /** null = the no-folder bucket. */
  path: string | null;
  name: string;
  lastOpenedAt: number;
}

/** Small per-folder file the session index reads instead of the (possibly large) workspace-state.json. */
export const SESSION_SIDECAR_FILE = "sessions.json";
export interface SessionSidecarEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  forkedFrom?: string;
  pinnedAt?: number;
  /** Position among the pinned sessions (lower first). */
  pinOrder?: number;
}
export interface SessionSidecar {
  version: 1;
  folder: FolderMeta | null;
  sessions: SessionSidecarEntry[];
  savedAt: number;
}
