/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type * as vscode from "@opencursor/host";
import * as path from "node:path";
import { findWorkspaceRoot } from "../../context/workspaceUtils";
import { folderKey } from "../../stores/folderBackend";

/** `storeDir`: the folder store owning the conversation (desktop); the run evidence follows its conversation, not whichever folder is open now. */
export function workspaceStorageDirectory(context: vscode.ExtensionContext, storeDir?: string): string | undefined {
  if (storeDir) return storeDir;
  if (context.storageUri?.fsPath) return context.storageUri.fsPath;
  if (!context.globalStorageUri?.fsPath) return undefined;
  return path.join(context.globalStorageUri.fsPath, "workspaces", folderKey(findWorkspaceRoot()));
}
