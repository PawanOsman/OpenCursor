/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Choices the main process needs before the renderer (and the settings store it talks to) exist. Electron only accepts the
// hardware acceleration choice before the app is ready, and the update check should honour its setting from the first
// moment. The Settings page mirrors both into this tiny file in the app data folder, read synchronously at startup.
import * as fs from "node:fs";
import * as path from "node:path";

const FILE = "startup-prefs.json";

export interface StartupPrefs { hardwareAcceleration: boolean; checkForUpdates: boolean }
const DEFAULTS: StartupPrefs = { hardwareAcceleration: true, checkForUpdates: true };

/** Every choice is on unless the user turned it off in Settings. */
export function readStartupPrefs(dir: string): StartupPrefs {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")) as Partial<Record<keyof StartupPrefs, unknown>> | null;
    return {
      hardwareAcceleration: parsed?.hardwareAcceleration !== false,
      checkForUpdates: parsed?.checkForUpdates !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Remembers one choice for the next start; returns false when nothing needed to change. */
export function saveStartupPref(dir: string, key: keyof StartupPrefs, enabled: boolean): boolean {
  const current = readStartupPrefs(dir);
  if (current[key] === enabled) return false;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...current, [key]: enabled }));
  fs.renameSync(tmp, file);
  return true;
}

/**
 * OPENCURSOR_GPU=0 (off) or =1 (on) overrides the saved hardware acceleration choice for one run, for example to recover
 * from a driver problem or to run on a machine without a GPU.
 */
export function hardwareAccelerationEnabled(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OPENCURSOR_GPU === "0") return false;
  if (env.OPENCURSOR_GPU === "1") return true;
  return readStartupPrefs(dir).hardwareAcceleration;
}

export const saveHardwareAcceleration = (dir: string, enabled: boolean): boolean => saveStartupPref(dir, "hardwareAcceleration", enabled);
export const saveUpdateChecks = (dir: string, enabled: boolean): boolean => saveStartupPref(dir, "checkForUpdates", enabled);
