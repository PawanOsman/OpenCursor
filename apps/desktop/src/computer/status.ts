/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ComputerHostStatus, ComputerPlatform, ComputerUacHelperState, ComputerUacMode } from "@opencursor/core/agent/computer/types";
import type { DriverState } from "./platform";

export interface StatusInputs {
  platform: ComputerPlatform;
  driverName: string;
  driver: DriverState;
  displays: number;
  permissions: ComputerHostStatus["permissions"];
  shortcutRegistered: boolean;
  shortcut: string;
  running: boolean;
  captureError?: string;
  /** UAC prompt handling (Windows only); absent elsewhere. */
  uac?: { mode: ComputerUacMode; active: boolean; helper: ComputerUacHelperState; detail?: string };
}

/** Pure assembly of the status shown in settings: availability, reasons and plain-language hints. */
export function buildStatus(input: StatusInputs): ComputerHostStatus {
  const hints: string[] = [];
  let reason: string | undefined;
  const { driver, permissions, platform } = input;
  // SPEC8b §4: being elevated no longer refuses computer use. Driving other elevated windows stays blocked (refuseElevated), and the Windows
  // permission prompt is handled per the UAC prompts setting. Elevated only adds an informational hint; availability follows the checks below.
  if (driver.elevated) {
    hints.push("OpenCursor is running as administrator. Only non-elevated windows can be controlled; the Windows permission prompt is handled per the UAC prompts setting.");
  }
  if (!driver.ready) {
    reason ??= driver.detail || "The input driver is not ready.";
    if (platform === "darwin") hints.push("Grant OpenCursor the Accessibility permission in System Settings > Privacy & Security > Accessibility.");
    else if (platform === "linux") hints.push(driver.sessionType === "wayland" ? "Wayland is not supported. Log in to an X11 session." : "Needs X11, xdotool and wmctrl (sudo apt install xdotool wmctrl).");
    else hints.push("The PowerShell input helper did not start. Check that powershell.exe is allowed to run.");
  }
  if (platform === "darwin") {
    if (permissions.screen === "denied") { reason ??= "Screen Recording permission is missing."; hints.push("Allow OpenCursor in System Settings > Privacy & Security > Screen Recording, then restart it."); }
    if (permissions.accessibility === "denied") { reason ??= "Accessibility permission is missing."; hints.push("Allow OpenCursor in System Settings > Privacy & Security > Accessibility."); }
  }
  if (input.displays === 0) { reason ??= "No display was found."; hints.push("No screen is attached to this session."); }
  if (input.captureError) { reason ??= `Screen capture failed: ${input.captureError}`; }
  if (!input.shortcutRegistered && input.running) hints.push(`The emergency shortcut ${input.shortcut} could not be registered (another app owns it). Use the Stop button on the indicator or in the chat.`);
  if (platform === "win32" && driver.ready && driver.dpi === false) hints.push("Display scaling could not be matched; clicks may land off target on scaled displays.");
  const available = !reason;
  return {
    available,
    ...(reason ? { reason } : {}),
    platform,
    driver: { name: input.driverName, ready: driver.ready, ...(driver.detail ? { detail: driver.detail } : {}) },
    capture: { ready: input.displays > 0 && !input.captureError && permissions.screen !== "denied", ...(input.captureError ? { detail: input.captureError } : {}) },
    permissions,
    elevated: driver.elevated,
    ...(input.uac ? { uac: input.uac } : {}),
    sessionType: driver.sessionType,
    displays: input.displays,
    shortcutRegistered: input.shortcutRegistered,
    running: input.running,
    hints,
  };
}
