/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { WorkspaceSwitchOptions } from "@opencursor/core/shared/sessionFolders";

/**
 * What choosing "No folder" asks of the switcher: always a fresh empty chat. Without `newChat` the no-folder store reopens its
 * last active chat, which is an old started one (and an already-unbound click would do nothing at all).
 */
export const CLOSE_FOLDER_SWITCH: WorkspaceSwitchOptions = { newChat: true };

/** Neutral, empty directory used as the working directory when no folder is open. */
export function noFolderDir(storageDir: string): string {
  return path.join(storageDir, "no-folder");
}

/** Where a spawned terminal command runs: the folder, else the neutral directory, else home as a last resort. */
export function terminalCwd(workspace: string | undefined, fallbackDir: string | undefined): string {
  return workspace ?? fallbackDir ?? os.homedir();
}

/**
 * The saved `workspace.json` value. `{ "workspace": null }` (written by "No folder")
 * and every non-string value mean "no folder".
 */
export function savedWorkspacePath(saved: unknown): string | undefined {
  if (!saved || typeof saved !== "object") return undefined;
  const value = (saved as { workspace?: unknown }).workspace;
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Records the working folder for the next start: `{ "workspace": "<path>" }`, or `{ "workspace": null }` for "No folder".
 * Atomic (temp file + rename).
 */
export async function persistWorkspace(folderFile: string, folder: string | null): Promise<void> {
  await fs.writeFile(folderFile + ".tmp", JSON.stringify({ workspace: folder }), { mode: 0o600 });
  await fs.rename(folderFile + ".tmp", folderFile);
}
