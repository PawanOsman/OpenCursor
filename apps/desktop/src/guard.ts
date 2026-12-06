/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure (Electron-free) argument coercion and folder confinement shared by every
// desktop IPC module, so it can be unit tested under plain Node.
import { execFile } from "node:child_process";
import { trustedExe } from "./trustedExe";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { DesktopErrorCode } from "@opencursor/ui/shared/desktopApi";

export function fail(code: DesktopErrorCode, message: string): never {
  throw new Error(`[${code}] ${message}`);
}

/** Keeps "[CODE] message" errors and hides everything else (stack traces, absolute paths) behind INTERNAL. */
export function normalizeError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/^\[[A-Z_]+\] /.test(message)) return new Error(message.split("\n")[0].slice(0, 300));
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  return new Error(`[INTERNAL] Unexpected error${typeof errno === "string" && /^[A-Z0-9_]{2,40}$/.test(errno) ? ` (${errno})` : ""}`);
}

// ---------------------------------------------------------------- coercers

export function str(value: unknown, name: string, max = 4096): string {
  if (typeof value !== "string") fail("BAD_ARGUMENT", `${name} must be a string`);
  if (value.length > max) fail("BAD_ARGUMENT", `${name} is too long`);
  if (value.includes("\0")) fail("BAD_ARGUMENT", `${name} contains a NUL character`);
  return value;
}
export function optStr(value: unknown, name: string, max = 4096): string | undefined {
  return value === undefined || value === null ? undefined : str(value, name, max);
}
export function int(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) fail("BAD_ARGUMENT", `${name} must be an integer from ${min} to ${max}`);
  return value;
}
export function bool(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") fail("BAD_ARGUMENT", `${name} must be a boolean`);
  return value;
}
export function oneOf<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) fail("BAD_ARGUMENT", `${name} must be one of ${allowed.join(", ")}`);
  return value as T;
}
/** An options bag: undefined/null become `{}`; arrays and primitives are rejected. */
export function opts(value: unknown, name = "options"): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) fail("BAD_ARGUMENT", `${name} must be an object`);
  return value as Record<string, unknown>;
}
export const VIEW_ID = /^[A-Za-z0-9_-]{1,40}$/;
export function viewId(value: unknown): string {
  if (typeof value !== "string" || !VIEW_ID.test(value)) fail("BAD_ARGUMENT", "viewId is invalid");
  return value;
}

// ---------------------------------------------------------------- paths

const WIN = process.platform === "win32";
/** Comparable form of an absolute path (case-insensitive on Windows, no trailing separator). */
export function comparable(p: string, win = WIN): string {
  let value = path.resolve(p);
  const root = path.parse(value).root;
  if (value.length > root.length) value = value.replace(/[\\/]+$/, "");
  return win ? value.toLowerCase() : value;
}
export function isInside(root: string, target: string, win = WIN): boolean {
  const a = comparable(root, win), b = comparable(target, win);
  if (a === b) return true;
  const rel = path.relative(a, b);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
export function sameFolder(a: string, b: string, win = WIN): boolean { return comparable(a, win) === comparable(b, win); }
/**
 * A plain absolute path on a local volume. On Windows that rules out UNC and device
 * forms (`\\host\share`, `\\?\C:\`, `//host/share`), which would make the main process
 * touch the network (SMB, NTLM) during `realpath` before any allowlist check.
 */
export function isPlainLocalPath(raw: string, win = WIN): boolean {
  if (!raw || raw.includes("\0")) return false;
  if (win) return /^[A-Za-z]:[\\/]/.test(raw);
  return path.posix.isAbsolute(raw);
}

/**
 * Resolves a folder-relative path ("/"-separated, "" = the folder) to a real
 * path that is provably inside `root`: no absolute/drive/UNC input, no ".."
 * segments, and the real path (symlinks followed) must stay inside the real root.
 * A path that does not exist yet is checked through its nearest existing parent.
 */
export async function resolveInside(root: string, rel: unknown, mustExist = true): Promise<{ abs: string; rel: string }> {
  const realRoot = await fs.realpath(root).catch(() => fail("BAD_ROOT", "The folder is not available"));
  if (rel === undefined || rel === null || rel === "") return { abs: realRoot, rel: "" };
  if (typeof rel !== "string" || rel.length > 4096 || rel.includes("\0")) fail("BAD_PATH", "Invalid path");
  if (/^[a-zA-Z]:/.test(rel) || /^[\\/]/.test(rel) || path.isAbsolute(rel) || path.win32.isAbsolute(rel)) fail("BAD_PATH", "Path must be relative to the folder");
  const segments = rel.replace(/\\/g, "/").split("/").filter(segment => segment !== "" && segment !== ".");
  for (const segment of segments) {
    if (segment === "..") fail("BAD_PATH", "Path leaves the folder");
    if (WIN && (/[<>:"|?*]/.test(segment) || /[. ]$/.test(segment))) fail("BAD_PATH", "Invalid path");
  }
  if (!segments.length) return { abs: realRoot, rel: "" };
  const target = path.join(realRoot, ...segments);
  let real: string;
  if (mustExist) {
    real = await fs.realpath(target).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR" ? fail("NOT_FOUND", "No such file or folder") : fail("UNREADABLE", "Cannot access the path"));
  } else {
    let existing = target;
    const tail: string[] = [];
    for (;;) {
      try { real = await fs.realpath(existing); break; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") fail("UNREADABLE", "Cannot access the path");
        const parent = path.dirname(existing);
        if (parent === existing) fail("BAD_PATH", "Invalid path");
        tail.unshift(path.basename(existing)); existing = parent;
      }
    }
    real = path.join(real, ...tail);
  }
  if (!isInside(realRoot, real)) fail("BAD_PATH", "Path leaves the folder");
  return { abs: real, rel: path.relative(realRoot, real).split(path.sep).join("/") };
}

// ---------------------------------------------------------------- roots

export function parseWorktrees(output: string): string[] {
  return output.split("\0").filter(field => field.startsWith("worktree ")).map(field => field.slice("worktree ".length)).filter(Boolean);
}
const WORKTREE_TTL_MS = 5000;
const worktreeCache = new Map<string, { at: number; list: string[] }>();
/** `git worktree list` of the working folder (cached 5 s); a failure means "only the working folder". */
export async function listWorktrees(workspace: string): Promise<string[]> {
  const key = comparable(workspace);
  const hit = worktreeCache.get(key);
  if (hit && Date.now() - hit.at < WORKTREE_TTL_MS) return hit.list;
  const list = await new Promise<string[]>(resolve => {
    execFile(trustedExe("git"), ["-C", workspace, "worktree", "list", "--porcelain", "-z"], { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024, shell: false,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" } },
      (error, stdout) => resolve(error ? [] : parseWorktrees(String(stdout))));
  });
  worktreeCache.set(key, { at: Date.now(), list });
  return list;
}

/**
 * The folder an IPC call may act on: the working folder, or (when `raw` is given)
 * one of its git worktrees. Returns the real path.
 */
export async function resolveRootFor(workspace: string | undefined, raw: unknown, worktrees: (workspace: string) => Promise<string[]> = listWorktrees): Promise<string> {
  if (!workspace) fail("BAD_ROOT", "Choose a working folder first");
  const realWorkspace = await fs.realpath(workspace).catch(() => fail("BAD_ROOT", "The working folder is not available"));
  if (raw === undefined || raw === null) return realWorkspace;
  if (typeof raw !== "string" || !raw || raw.length > 4096 || raw.includes("\0") || !path.isAbsolute(raw)) fail("BAD_ROOT", "Invalid folder");
  // Spelled like the working folder: answer without touching the file system for the renderer-supplied value.
  if (sameFolder(raw, workspace) || sameFolder(raw, realWorkspace)) return realWorkspace;
  if (!isPlainLocalPath(raw)) fail("BAD_ROOT", "Folder not allowed");
  const real = await fs.realpath(raw).catch(() => fail("BAD_ROOT", "Folder not allowed"));
  if (!(await fs.stat(real).catch(() => undefined))?.isDirectory()) fail("BAD_ROOT", "Folder not allowed");
  if (sameFolder(real, realWorkspace)) return realWorkspace;
  for (const candidate of await worktrees(realWorkspace)) {
    const resolved = await fs.realpath(candidate).catch(() => undefined);
    if (resolved && sameFolder(resolved, real)) return real;
  }
  return fail("BAD_ROOT", "Folder not allowed");
}
