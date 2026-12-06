/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { DesktopApi } from "@opencursor/ui/shared/desktopApi";
// The renderer <-> main contract lives next to the UI that consumes it.
export type {
  DesktopApi, DesktopState, DesktopErrorCode, Unsubscribe, RecentFolder, DesktopFoldersApi,
  FsEntry, FsListResult, FsReadResult, FsStat, FsFindHit, FsFindResult, DesktopFsApi,
  GitFileStatus, GitFile, GitStatus, GitDiff, GitCommit, GitLog, DesktopGitApi,
  TerminalProfileInfo, TerminalInfo, TerminalDataEvent, TerminalExitEvent, DesktopTerminalApi,
  BrowserRect, BrowserViewState, BrowserPick, BrowserServer, BrowserEvent, DesktopBrowserApi, DesktopSystemApi,
  SettingsModalEvent, DesktopSettingsApi, DesktopPromptApi, ComputerRuntimeState, DesktopComputerApi,
} from "@opencursor/ui/shared/desktopApi";
export interface WebviewApi {
  postMessage(message: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): void;
}
declare global {
  interface Window {
    desktop: DesktopApi;
    acquireVsCodeApi(): WebviewApi;
  }
}
