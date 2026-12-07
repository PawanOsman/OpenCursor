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
import { safeStorage } from "electron";
import { Disposable, EventEmitter, Uri } from "./host";
import { savedWorkspacePath } from "./noFolder";
import { DiskMemento } from "./diskMemento";
import { DesktopFolderBackend } from "./folderBackend";
import type { SecretCipher } from "./secretCipher";

export { DiskMemento };

class DesktopSecrets {
  private readonly changed = new EventEmitter<{ key: string }>();
  readonly onDidChange = this.changed.event;
  private readonly undecryptable = new Set<string>();
  /** `cipher`: server mode (no desktop session, so no OS credential store) keeps credentials encrypted with a key file instead. */
  constructor(private readonly storage: DiskMemento, private readonly cipher?: SecretCipher) {}
  async get(key: string): Promise<string | undefined> {
    const encrypted = this.storage.get<unknown>(key);
    if (encrypted === undefined) return undefined;
    if (typeof encrypted !== "string") throw new Error("Invalid encrypted credential record");
    if (!this.cipher && !safeStorage.isEncryptionAvailable()) throw new Error("OS credential encryption is unavailable");
    try { return this.cipher ? this.cipher.decrypt(encrypted) : safeStorage.decryptString(Buffer.from(encrypted, "base64")); }
    catch (error) {
      // Typical after moving a portable data folder to another PC or user: the OS key no longer matches.
      if (!this.undecryptable.has(key)) { this.undecryptable.add(key); console.warn(`Stored credential "${key}" cannot be decrypted on this device; treating it as not set. ${(error as Error).message}`); }
      return undefined;
    }
  }
  async store(key: string, value: string): Promise<void> {
    if (this.cipher) await this.storage.update(key, this.cipher.encrypt(value));
    else {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) throw new Error("Secure OS credential storage is unavailable");
      await this.storage.update(key, safeStorage.encryptString(value).toString("base64"));
    }
    this.changed.fire({ key });
  }
  async delete(key: string): Promise<void> { await this.storage.update(key, undefined); this.changed.fire({ key }); }
}
/**
 * `workspaceRoot`: the folder bound at boot; `null` = none, undefined = whatever workspace.json says.
 * `workspaceState`/`storageUri` follow the active folder (see `useFolder`) so one context serves every live folder switch.
 */
export async function createDesktopContext(storageDir: string, extensionPath: string, workspaceRoot?: string | null, secretCipher?: SecretCipher) {
  await fs.mkdir(storageDir, { recursive: true, mode: 0o700 });
  if (workspaceRoot === undefined) {
    try {
      const saved: unknown = JSON.parse(await fs.readFile(path.join(storageDir, "workspace.json"), "utf8"));
      // Same rule as the app's own startup: a saved folder that no longer exists (deleted, unplugged drive,
      // moved portable build) means "no folder", so chats stay in the no-folder namespace instead of a dead path's.
      const savedPath = savedWorkspacePath(saved);
      if (savedPath && (await fs.stat(savedPath)).isDirectory()) workspaceRoot = savedPath;
    } catch (error) { if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
  }
  const backend = new DesktopFolderBackend(storageDir);
  backend.remember(workspaceRoot ?? undefined);
  let active = await backend.open(backend.keyFor(workspaceRoot ?? undefined));
  const memento = () => active.workspaceState as unknown as DiskMemento;
  const workspaceState = {
    keys: () => memento().keys(),
    get: <T>(key: string, fallback?: T) => memento().get<T>(key, fallback),
    update: (key: string, value: unknown) => memento().update(key, value),
    setKeysForSync: (keys: readonly string[]) => memento().setKeysForSync(keys),
  };
  const globalState = new DiskMemento(path.join(storageDir, "global-state.json"));
  const secrets = new DiskMemento(path.join(storageDir, "secrets.json"));
  await Promise.all([globalState.initialize(), secrets.initialize()]);
  return {
    subscriptions: [] as Disposable[], globalState, workspaceState,
    secrets: new DesktopSecrets(secrets, secretCipher), extensionPath, extensionUri: Uri.file(extensionPath),
    globalStoragePath: storageDir, globalStorageUri: Uri.file(storageDir),
    get storagePath() { return active.storageDir; },
    get storageUri() { return Uri.file(active.storageDir); },
    logPath: path.join(storageDir, "logs"), logUri: Uri.file(path.join(storageDir, "logs")),
    extensionMode: 1, environmentVariableCollection: undefined,
    asAbsolutePath: (relative: string) => path.resolve(extensionPath, relative),
    /** Every folder's conversation store, opened on demand. */
    backend,
    /** Points `workspaceState`/`storageUri` at another folder (undefined = the no-folder bucket). Call before the sidebar activates it. */
    async useFolder(folder: string | undefined): Promise<void> {
      backend.remember(folder);
      active = await backend.open(backend.keyFor(folder));
    },
  };
}
