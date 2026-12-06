/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { App, RelaunchOptions } from "electron";

/**
 * Single data root for OpenCursor Desktop. Everything the app persists (settings, providers,
 * conversations, sessions, indexes, Chromium profile) lives under one directory:
 *   appdata  - the default Electron userData directory (unchanged for existing users)
 *   portable - <exe folder>/data (electron-builder portable exe, unpacked build with portable.flag, --portable)
 *   custom   - OPENCURSOR_DATA_DIR
 *   smoke    - a throwaway temp directory for --smoke-test
 */
export type DataRootMode = "appdata" | "portable" | "custom" | "smoke";
export interface DataRootInput {
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
  execPath: string;
  appPath: string;
  isPackaged: boolean;
  defaultUserData: string;
  tempDir: string;
  pid: number;
  smoke: boolean;
  /** Marker lookup; defaults to the real file system. */
  exists?(target: string): boolean;
}
export interface DataRoot { mode: DataRootMode; root: string; source: string; }

export const PORTABLE_MARKER = "portable.flag";
export const PORTABLE_DATA_DIR = "data";

const validAbsolute = (value: string | undefined): value is string => !!value && !value.includes("\0") && path.isAbsolute(value);

export function resolveDataRoot(input: DataRootInput): DataRoot {
  const { env } = input;
  const custom = env.OPENCURSOR_DATA_DIR;
  if (custom !== undefined && custom !== "") {
    if (!validAbsolute(custom)) throw new Error(`OPENCURSOR_DATA_DIR must be an absolute path: ${custom}`);
    return { mode: "custom", root: path.normalize(custom), source: "OPENCURSOR_DATA_DIR" };
  }
  if (input.smoke) return { mode: "smoke", root: path.join(input.tempDir, `opencursor-desktop-smoke-${input.pid}`), source: "--smoke-test" };
  if (validAbsolute(env.PORTABLE_EXECUTABLE_DIR)) {
    return { mode: "portable", root: path.join(env.PORTABLE_EXECUTABLE_DIR, PORTABLE_DATA_DIR), source: "PORTABLE_EXECUTABLE_DIR" };
  }
  const exeDir = path.dirname(input.execPath);
  const flagged = env.OPENCURSOR_PORTABLE === "1" ? "OPENCURSOR_PORTABLE"
    : input.argv.includes("--portable") ? "--portable"
      // The marker only counts for a packaged build; unpackaged, execPath is node_modules/electron/dist.
      : input.isPackaged && (input.exists ?? fs.existsSync)(path.join(exeDir, PORTABLE_MARKER)) ? PORTABLE_MARKER : undefined;
  if (flagged) {
    // Unpackaged (development) runs keep their data next to the app, never next to the electron binary.
    const base = input.isPackaged ? exeDir : input.appPath;
    return { mode: "portable", root: path.join(base, PORTABLE_DATA_DIR), source: flagged };
  }
  return { mode: "appdata", root: input.defaultUserData, source: "default" };
}

let current: DataRoot | undefined;
export const currentDataRoot = (): DataRoot | undefined => current;

/** Create the root, prove it is writable, then point every Electron storage path at it. Throws when unusable. */
export function applyDataRoot(app: Pick<App, "setPath">, dataRoot: DataRoot, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  const { root, mode } = dataRoot;
  try {
    fs.mkdirSync(root, { recursive: true });
    const probe = path.join(root, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, "");
    fs.rmSync(probe, { force: true });
  } catch (error) {
    throw new Error(`The data folder ${root} is not writable (${(error as Error).message}). Move the app to a writable location or set OPENCURSOR_DATA_DIR.`);
  }
  // The default location is left exactly as Electron computed it, so existing installs never move.
  if (mode !== "appdata") {
    app.setPath("userData", root);
    app.setPath("sessionData", root);
    app.setPath("logs", path.join(root, "logs"));
    app.setPath("crashDumps", path.join(root, "crashDumps"));
    if (platform === "linux") app.setPath("cache", path.join(root, "cache"));
  }
  if (mode === "portable" || mode === "custom") {
    env.OPENCURSOR_HOME = path.join(root, "home");
  } else {
    // Installed (appdata) and smoke runs keep user skills and rules inside the data folder, not in ~/.opencursor.
    env.OPENCURSOR_CONTENT_DIR = path.join(root, "content");
  }
  current = dataRoot;
}

/** Relaunch options that keep a portable exe relaunching the real exe, not its temp extraction. */
export function relaunchOptions(env: NodeJS.ProcessEnv = process.env): RelaunchOptions | undefined {
  const file = env.PORTABLE_EXECUTABLE_FILE;
  return file && path.isAbsolute(file) ? { execPath: file, args: [] } : undefined;
}
