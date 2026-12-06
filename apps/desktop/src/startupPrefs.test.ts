/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { hardwareAccelerationEnabled, readStartupPrefs, saveHardwareAcceleration, saveUpdateChecks } from "./startupPrefs";

let dir = "";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-gpu-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("start-up preferences", () => {
  it("is on by default, with no file, an unreadable file or a missing folder", () => {
    expect(hardwareAccelerationEnabled(dir, {})).toBe(true);
    fs.writeFileSync(path.join(dir, "startup-prefs.json"), "{ not json");
    expect(hardwareAccelerationEnabled(dir, {})).toBe(true);
    expect(hardwareAccelerationEnabled(path.join(dir, "missing"), {})).toBe(true);
  });

  it("remembers an explicit choice and reports whether anything changed", () => {
    expect(saveHardwareAcceleration(dir, true)).toBe(false);
    expect(saveHardwareAcceleration(dir, false)).toBe(true);
    expect(hardwareAccelerationEnabled(dir, {})).toBe(false);
    expect(saveHardwareAcceleration(dir, false)).toBe(false);
    expect(saveHardwareAcceleration(dir, true)).toBe(true);
    expect(hardwareAccelerationEnabled(dir, {})).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["startup-prefs.json"]);
  });

  it("creates the data folder when the first choice is saved", () => {
    const nested = path.join(dir, "a", "b");
    expect(saveHardwareAcceleration(nested, false)).toBe(true);
    expect(hardwareAccelerationEnabled(nested, {})).toBe(false);
  });

  it("lets OPENCURSOR_GPU override the saved choice for one run", () => {
    saveHardwareAcceleration(dir, false);
    expect(hardwareAccelerationEnabled(dir, { OPENCURSOR_GPU: "1" })).toBe(true);
    saveHardwareAcceleration(dir, true);
    expect(hardwareAccelerationEnabled(dir, { OPENCURSOR_GPU: "0" })).toBe(false);
  });

  it("keeps the other choice when one changes, and defaults both to on", () => {
    expect(readStartupPrefs(dir)).toEqual({ hardwareAcceleration: true, checkForUpdates: true });
    expect(saveUpdateChecks(dir, false)).toBe(true);
    expect(readStartupPrefs(dir)).toEqual({ hardwareAcceleration: true, checkForUpdates: false });
    expect(saveHardwareAcceleration(dir, false)).toBe(true);
    expect(readStartupPrefs(dir)).toEqual({ hardwareAcceleration: false, checkForUpdates: false });
    expect(saveUpdateChecks(dir, true)).toBe(true);
    expect(readStartupPrefs(dir)).toEqual({ hardwareAcceleration: false, checkForUpdates: true });
  });
});
