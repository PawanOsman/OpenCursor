/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export const vscode: VsCodeApi = acquireVsCodeApi();

/**
 * Ask the surrounding shell to close the settings view. The desktop app's settings iframe provides requestClose (the in-window
 * settings dialog closes); the VS Code panel does not, so this is a no-op there.
 */
export function requestHostClose(): void {
  (vscode as VsCodeApi & { requestClose?: () => void }).requestClose?.();
}
