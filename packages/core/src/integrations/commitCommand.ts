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
import * as vscode from "@opencursor/host";
import type { SettingsManager } from "../stores/settingsManager";
import type { FeatureStore } from "../stores/featureStore";
import { logError } from "../logging";
import { generateCommitMessage } from "./commitMessage";

export const GENERATE_COMMIT_MESSAGE = "ocursor.generateCommitMessage";

/** Picks the repository the button was pressed in: the SCM provider's root when VS Code passes one, else the only/first repository. */
export function pickRepository(repos: readonly any[], arg: unknown): any | undefined {
  const root = (arg as { rootUri?: { fsPath?: string } } | undefined)?.rootUri?.fsPath
    ?? (arg as { fsPath?: string } | undefined)?.fsPath;
  if (root) {
    const normalize = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    const exact = repos.find((repo) => repo.rootUri?.fsPath && normalize(repo.rootUri.fsPath) === normalize(root));
    if (exact) return exact;
  }
  return repos[0];
}

const UNTRACKED = 7; // vscode.git Status.UNTRACKED
const MAX_UNTRACKED_FILES = 20;
const MAX_UNTRACKED_BYTES = 8_000;

/** Untracked files as "new file" diffs (git diff leaves them out). Binary or unreadable files are listed by name only. */
export async function untrackedDiff(repo: any): Promise<string> {
  const state = repo.state ?? {};
  // With the default git.untrackedChanges "mixed" setting, untrackedChanges is an empty array and the files sit in workingTreeChanges.
  const seen = new Set<string>();
  const changes: any[] = [...(state.untrackedChanges ?? []), ...(state.workingTreeChanges ?? []).filter((c: any) => c.status === UNTRACKED)]
    .filter((c: any) => { const key = c.uri?.fsPath; if (!key || seen.has(key)) return false; seen.add(key); return true; });
  const root: string = repo.rootUri?.fsPath ?? "";
  const parts: string[] = [];
  for (const change of changes.slice(0, MAX_UNTRACKED_FILES)) {
    const abs: string = change.uri?.fsPath;
    if (!abs) continue;
    const rel = (root ? path.relative(root, abs) : abs).split(path.sep).join("/");
    let body = "";
    try {
      const info = await fs.stat(abs);
      if (!info.isFile()) continue;
      const handle = await fs.open(abs, "r");
      try {
        const buffer = Buffer.alloc(Math.min(info.size, MAX_UNTRACKED_BYTES));
        await handle.read(buffer, 0, buffer.length, 0);
        if (buffer.includes(0)) body = "(binary file)";
        else body = buffer.toString("utf8").split("\n").map((line) => `+${line}`).join("\n") + (info.size > MAX_UNTRACKED_BYTES ? "\n+… (file truncated)" : "");
      } finally { await handle.close(); }
    } catch { body = "(unreadable)"; }
    parts.push(`diff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n${body}`);
  }
  if (changes.length > MAX_UNTRACKED_FILES) parts.push(`… and ${changes.length - MAX_UNTRACKED_FILES} more new files`);
  return parts.join("\n");
}

/**
 * Adds a "generate commit message" button to the Source Control title bar (the input-box menu is a proposed API). It only fills the message box with the default model's
 * suggestion; nothing is staged or committed.
 */
export function registerCommitMessage(context: vscode.ExtensionContext, settings: SettingsManager, store: FeatureStore): void {
  context.subscriptions.push(vscode.commands.registerCommand(GENERATE_COMMIT_MESSAGE, async (arg?: unknown) => {
    const ext = vscode.extensions.getExtension<any>("vscode.git");
    const api = (await ext?.activate())?.getAPI?.(1);
    const repo = api ? pickRepository(api.repositories, arg) : undefined;
    if (!repo) {
      void vscode.window.showWarningMessage("OpenCursor: no Git repository is open.");
      return;
    }
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl, title: "Generating commit message…", cancellable: false }, async () => {
        // Staged changes are what the commit will contain; with nothing staged, VS Code commits all changes, so describe those.
        const staged = (await repo.diff(true)) as string;
        // Only when nothing is staged: tracked changes plus untracked (new) files.
        const diff = staged.trim() ? staged : [(await repo.diff(false)) as string, await untrackedDiff(repo)].filter((part) => part.trim()).join("\n");
        if (!diff.trim()) {
          void vscode.window.showInformationMessage("OpenCursor: there are no changes to describe.");
          return;
        }
        const recent: string[] = await Promise.resolve(repo.log?.({ maxEntries: 10 }))
          .then((commits: Array<{ message?: string }> | undefined) => (commits ?? []).map((c) => (c.message ?? "").split("\n")[0]))
          .catch(() => []);
        repo.inputBox.value = await generateCommitMessage(settings, store, diff, recent);
      });
    } catch (error) {
      logError("commit-message.generate", error);
      void vscode.window.showErrorMessage(`OpenCursor: could not generate a commit message (${error instanceof Error ? error.message : String(error)}).`);
    }
  }));
}
