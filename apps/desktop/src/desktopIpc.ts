/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { IpcHost } from "./ipcCommon";
import { registerFsApi, cancelSearches } from "./fsApi";
import { registerGitApi } from "./gitApi";
import { disposeTerminals, registerTerminalApi } from "./terminalApi";
import { registerBrowserApi, type PagePrompts, reapplyBrowserBounds, disposeBrowsers } from "./browserApi";
import { registerSystemApi } from "./systemApi";
import { applyAppearance } from "./appearance";
import type { FolderStore } from "./folderStore";
import { disposeSsh, registerSshApi } from "./ssh/sshApi";

/**
 * Registers every renderer-facing desktop channel except state/settings/workspace (those stay in main.ts).
 * The returned function is the one owner of teardown: it cancels searches, closes browser views and
 * kills the terminals, resolving once the shells are gone. It is safe to call more than once.
 */
export function registerDesktopIpc(host: IpcHost, folders: FolderStore, prompts?: PagePrompts): () => Promise<void> {
  registerFsApi(host);
  registerGitApi(host);
  registerTerminalApi(host);
  registerBrowserApi(host, prompts);
  registerSystemApi(host, { folders, onZoom: reapplyBrowserBounds, onAppearance: value => applyAppearance(value, () => host.window()) });
  registerSshApi(host);
  return async () => {
    cancelSearches();
    disposeBrowsers();
    await disposeTerminals();
    await disposeSsh();
  };
}
