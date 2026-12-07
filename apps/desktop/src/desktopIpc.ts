/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { app, clipboard, type IpcMainInvokeEvent } from "electron";
import { getRemoteAccessHost } from "@opencursor/core/shared/remoteAccessHost";
import { copySignInLink, remoteState, setRemote } from "./remoteSwitch";
import { handle, type IpcHost } from "./ipcCommon";
import { fail } from "./guard";
import { registerFsApi, cancelSearches } from "./fsApi";
import { registerGitApi } from "./gitApi";
import { disposeTerminals, registerTerminalApi } from "./terminalApi";
import { registerBrowserApi, type PagePrompts, reapplyBrowserBounds, disposeBrowsers } from "./browserApi";
import { registerSystemApi } from "./systemApi";
import { applyAppearance } from "./appearance";
import { readStartupPrefs, saveHardwareAcceleration, saveUpdateChecks } from "./startupPrefs";
import { UPDATE_METADATA_URL, UpdateChecker } from "./updateCheck";
import { currentDataRoot } from "./dataRoot";
import { smokeEnabled } from "./smokeMode";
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
  const userData = app.getPath("userData");
  let updatesEnabled = readStartupPrefs(userData).checkForUpdates;
  // Unpackaged runs may point the check at a local file server (tests); a smoke run never reaches the network unless it does.
  const override = !app.isPackaged ? process.env.OPENCURSOR_UPDATE_URL : undefined;
  const updates = new UpdateChecker({
    url: override ?? UPDATE_METADATA_URL,
    enabled: () => updatesEnabled && (!smokeEnabled() || !!override),
    context: () => ({ current: app.getVersion(), platform: process.platform, arch: process.arch, portable: currentDataRoot()?.mode === "portable" }),
  });
  registerSystemApi(host, {
    folders,
    onZoom: reapplyBrowserBounds,
    onAppearance: value => applyAppearance(value, () => host.window()),
    onHardwareAcceleration: enabled => { try { saveHardwareAcceleration(userData, enabled); } catch (error) { console.warn("Could not save the hardware acceleration setting", error); } },
    onUpdateChecks: enabled => { updatesEnabled = enabled; try { saveUpdateChecks(userData, enabled); } catch (error) { console.warn("Could not save the update check setting", error); } },
    checkForUpdate: () => updates.check(),
  });
  registerSshApi(host);
  // The title bar's web access switch. What is exposed on this PC is the desktop window's call, never a browser's.
  const desktopOnly = (event: IpcMainInvokeEvent) => {
    if (host.fromRemote?.(event)) fail("BAD_ARGUMENT", "Web access can only be changed from the OpenCursor Desktop window, not from a browser.");
    const remote = getRemoteAccessHost();
    if (!remote) fail("INTERNAL", "Web access is not available.");
    return remote;
  };
  handle(host, "desktop:remote:state", event => remoteState(desktopOnly(event)));
  handle(host, "desktop:remote:set", (event, on) => setRemote(desktopOnly(event), on === true));
  handle(host, "desktop:remote:copyLink", event => copySignInLink(desktopOnly(event), text => clipboard.writeText(text)));
  return async () => {
    cancelSearches();
    disposeBrowsers();
    await disposeTerminals();
    await disposeSsh();
  };
}
