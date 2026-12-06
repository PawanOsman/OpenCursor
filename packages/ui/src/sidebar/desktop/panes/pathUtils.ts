/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure path helpers for the Files, Changes and Tasks panes. Folder-relative paths
// use "/" and "" means the folder itself (the desktopApi convention).

const WINDOWS_ROOT = /^[a-zA-Z]:[\\/]|^\\\\/;

const slashes = (value: string) => value.replace(/\\/g, "/");

/** `C:\x`, `\\server\share`, `/usr`: anything that is not folder-relative. */
import { HOST_HOME_PATH, parseRemoteRef } from "@opencursor/core/remote/ref";

export function isAbsolutePath(value: string): boolean {
  return /^(?:[a-zA-Z]:[\\/]|[\\/])/.test(value);
}

/**
 * Converts a path from the agent (usually absolute) into a path relative to `root`.
 * Returns null when it points outside the folder or cannot be made relative.
 * Comparison is case-insensitive when `root` is a Windows path.
 */
export function toRootRelative(root: string | undefined, value: string): string | null {
  if (!value) return null;
  const path = slashes(value).replace(/\/+$/, "");
  if (!isAbsolutePath(value)) {
    const parts = path.replace(/^(?:\.\/)+/, "").split("/").filter(part => part && part !== ".");
    return parts.includes("..") ? null : parts.join("/");
  }
  if (!root) return null;
  const base = slashes(root).replace(/\/+$/, "");
  const fold = WINDOWS_ROOT.test(root);
  const a = fold ? path.toLowerCase() : path, b = fold ? base.toLowerCase() : base;
  if (a === b) return "";
  if (!a.startsWith(b + "/")) return null;
  const rest = path.slice(base.length + 1);
  return rest.split("/").includes("..") ? null : rest;
}

/** Absolute path of a folder-relative path, using the separator style of `root`. */
export function joinRoot(root: string, rel: string): string {
  // A remote (SSH) workspace: the path on the host, which is what the agent and the clipboard need.
  if (root.startsWith("ssh://")) {
    const parsed = parseRemoteRef(root);
    // "No folder" host chat: the ref path is a marker, so relative paths are relative to the host's home.
    if (parsed?.path === HOST_HOME_PATH) return rel ? `~/${rel}` : "~";
    if (parsed) return rel ? `${parsed.path === "/" ? "" : parsed.path}/${rel}` : parsed.path;
  }
  if (!rel) return root;
  const sep = WINDOWS_ROOT.test(root) ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return base + sep + rel.split("/").join(sep);
}

export function baseName(path: string): string {
  const parts = slashes(path).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

export function parentPath(rel: string): string {
  const index = rel.lastIndexOf("/");
  return index < 0 ? "" : rel.slice(0, index);
}

export interface Crumb { name: string; path: string }
/** "src/a/b.ts" -> [src, src/a, src/a/b.ts]. */
export function breadcrumbs(rel: string): Crumb[] {
  const parts = rel.split("/").filter(Boolean);
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }));
}

/** Lower-case extension without the dot ("" when none; dot-files like ".env" have none). */
export function fileExtension(name: string): string {
  const base = baseName(name);
  const index = base.lastIndexOf(".");
  return index > 0 ? base.slice(index + 1).toLowerCase() : "";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
