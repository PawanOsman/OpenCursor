/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { WorkspaceSwitchOptions, WorkspaceSwitchResult } from "@opencursor/core/shared/sessionFolders";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { sameFolder } from "./guard";

/** Everything the live folder switch touches, injected so the ordering, serialization and rollback can be tested with fakes. */
export interface WorkspaceSwitchDeps {
  /** The folder the app is bound to now. */
  current(): string | undefined;
  /** Canonical real path of a folder, or throws (coded error, state unchanged). */
  resolve(target: string): Promise<string>;
  /** Drop work that belongs to the old folder (running searches). */
  cancelWork(): void;
  /** Point the main process, the host (watchers, index, terminals' cwd) and the window title at a folder. */
  bind(folder: string | undefined): void;
  /** Point the context's workspaceState/storage at the folder's namespace. */
  useFolder(folder: string | undefined): Promise<void>;
  /** Core: bind the conversation hub, send the new state to the webview. */
  activate(folder: string | undefined, options: WorkspaceSwitchOptions): Promise<void>;
  /** MCP servers and other per-folder services after the sidebar has switched. */
  rebind(folder: string | undefined): Promise<void>;
  detectBranch(folder: string | undefined): Promise<string | undefined>;
  setBranch(branch: string | undefined): void;
  /** recent-folders.json + workspace.json. Best effort: failures are logged, never thrown. */
  persist(folder: string | undefined): Promise<void>;
  /** Push `desktop:workspace:changed` to the renderer. */
  publish(): void;
  /** SSH workspaces (`ssh://host/path`): connect to the host first (prompts in-window); throws a coded error on failure. */
  connectRemote?(ref: string): Promise<void>;
  warn?(message: string, error: unknown): void;
}

interface Queued { target: string | null; options: WorkspaceSwitchOptions; waiters: { resolve(result: WorkspaceSwitchResult): void; reject(error: unknown): void }[] }

const sameWorkspace = (a: string | undefined, b: string | undefined) => a === b || (!!a && !!b && sameFolder(a, b));

/**
 * The ONE live folder switch routine. Calls are serialized: a request that arrives while one runs is queued
 * and a newer queued request replaces an older one (the last wins; both callers get the last one's result).
 */
export function createWorkspaceSwitcher(deps: WorkspaceSwitchDeps) {
  const warn = deps.warn ?? ((message, error) => console.warn(message, error));
  let running = false;
  let queued: Queued | undefined;
  /** Work that follows a switch without holding it up (MCP servers reconnecting, the git branch). Chained so a newer switch finishes last. */
  let background: Promise<void> = Promise.resolve();
  /** The sidebar is showing a remote workspace while the host stays bound to its last local folder. */
  let remoteActive = false;

  /**
   * A remote workspace never rebinds the host: local watchers, index, git and MCP stay on the last local folder (like "no folder").
   * Only the conversation store and the sidebar move to it; the tools run on the host through the run's remote scope.
   */
  async function performRemote(ref: string, options: WorkspaceSwitchOptions): Promise<WorkspaceSwitchResult> {
    await deps.connectRemote?.(ref);
    deps.cancelWork();
    await deps.useFolder(ref);
    await deps.activate(ref, options);
    remoteActive = true;
    deps.publish();
    return { workspace: deps.current(), changed: true };
  }

  async function perform(target: string | null, options: WorkspaceSwitchOptions): Promise<WorkspaceSwitchResult> {
    if (target && isRemoteRef(target)) return performRemote(target, options);
    const next = target === null ? undefined : await deps.resolve(target);
    const previous = deps.current();
    const same = next === previous || (!!next && !!previous && sameFolder(next, previous));
    if (same && remoteActive) {
      // The host is still bound to this folder but the sidebar shows a remote workspace: show it again.
      await deps.useFolder(previous);
      await deps.activate(previous, options);
      remoteActive = false;
      deps.publish();
      return { workspace: previous, changed: true };
    }
    if (same) {
      // Same folder: nothing to rebind, but a requested session / new chat is still honored.
      if (options.selectConversationId || options.newChat) await deps.activate(previous, options);
      return { workspace: previous, changed: false };
    }
    deps.cancelWork();
    try {
      deps.bind(next);
      await deps.useFolder(next);
      await deps.activate(next, options);
    } catch (error) {
      // Put everything back so the UI, the host and the stores agree on the old folder again.
      try { deps.bind(previous); await deps.useFolder(previous); await deps.activate(previous, {}); }
      catch (rollback) { warn("Could not roll back the folder switch", rollback); }
      deps.setBranch(await deps.detectBranch(previous).catch(() => undefined));
      throw error;
    }
    remoteActive = false;
    await deps.persist(next).catch(error => warn("Could not remember the working folder", error));
    deps.publish();
    // Reconnecting MCP servers can take seconds (each stdio server starts a process); the chat and the folder are usable before that.
    background = background.then(async () => {
      await deps.rebind(next).catch(error => warn("Could not rebind the folder's services", error));
      const branch = await deps.detectBranch(next).catch(() => undefined);
      // A newer switch has moved on: its own follow-up sets the branch.
      if (!sameWorkspace(deps.current(), next)) return;
      deps.setBranch(branch);
      deps.publish();
    }).catch(error => warn("Folder switch follow-up failed", error));
    return { workspace: next, changed: true };
  }

  async function drain(): Promise<void> {
    running = true;
    try {
      while (queued) {
        const job = queued; queued = undefined;
        try {
          const result = await perform(job.target, job.options);
          for (const waiter of job.waiters) waiter.resolve(result);
        } catch (error) { for (const waiter of job.waiters) waiter.reject(error); }
      }
    } finally { running = false; }
  }

  return {
    /** Resolves when the work that follows the last switch (services, branch) has finished. */
    settled(): Promise<void> { return background; },
    switchTo(target: string | null, options: WorkspaceSwitchOptions = {}): Promise<WorkspaceSwitchResult> {
      return new Promise((resolve, reject) => {
        const waiters = [...(queued?.waiters ?? []), { resolve, reject }];
        queued = { target, options, waiters };
        if (!running) void drain();
      });
    },
  };
}
