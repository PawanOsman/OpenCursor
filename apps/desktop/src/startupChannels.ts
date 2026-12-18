/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Shared by the main process and the window's preload (no imports: the preload is sandboxed).

/** Answered by the main process once its services are up and the chat host listens. */
export const READY_CHANNEL = "desktop:ready";

/**
 * Channels the window may use before that: each is registered before the page starts loading and reads only what the
 * main process has by then (the working folder, which view is in use, the saved layout).
 */
export const EARLY_CHANNELS: readonly string[] = ["desktop:state", "desktop:view:state", "desktop:prefs:all", "desktop:prefs:set"];
