/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Preload of the portable unlock window: two calls, nothing else.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("ocUnlock", {
  submit: (passphrase: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("portable:unlock", String(passphrase)),
  skip: (): Promise<void> => ipcRenderer.invoke("portable:skip"),
});
