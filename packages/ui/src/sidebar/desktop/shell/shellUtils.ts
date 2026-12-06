/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Small helpers shared by the title row, the app menu and the environment pills.
import { getDesktopApi } from "../../../shared/desktopApi";

export const folderName = (path?: string) => path?.split(/[\\/]/).filter(Boolean).pop();

export function platformName(platform?: string): string | undefined {
  return platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform;
}

export const ADMIN_TIP = "Child terminals inherit administrator privileges for this session.";
export const USER_TIP = "To use administrator privileges, close the app and choose Run as administrator.";

export function copyText(text: string): void {
  const api = getDesktopApi();
  if (api) { void api.system.copyText(text).catch(() => {}); return; }
  void navigator.clipboard?.writeText(text).catch(() => {});
}

export function openExternal(url: string): void {
  void getDesktopApi()?.system.openExternal(url).catch(() => {});
}

export const REPO_URL = "https://github.com/PawanOsman/OpenCursor";
