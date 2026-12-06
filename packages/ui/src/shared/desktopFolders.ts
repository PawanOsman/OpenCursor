/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { DesktopState, Unsubscribe } from "./desktopApi";

// CONTRACT (SPEC4.md): the renderer-facing part of live folder switching. `DesktopApi` will
// `extends DesktopWorkspaceEvents` (desktop builder), and selectWorkspace/closeWorkspace stop restarting the app.

/** Main -> renderer push after every successful switch (also for switches the renderer did not start). */
export const WORKSPACE_CHANGED_CHANNEL = "desktop:workspace:changed";

export interface DesktopWorkspaceEvents {
  /** Fires with the new state (workspace, branch, ...) after the app is bound to another folder or to none. */
  onWorkspaceChanged(listener: (state: DesktopState) => void): Unsubscribe;
}
