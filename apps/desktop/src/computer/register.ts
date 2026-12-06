/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { app, clipboard, dialog, globalShortcut, ipcMain, systemPreferences, type BrowserWindow } from "electron";
import { nativeDialogAllowed } from "../web/nativeDialogs";
import type { FeatureStore } from "@opencursor/core/stores/featureStore";
import { setComputerHost } from "@opencursor/core/agent/computer/registry";
import { setUacProvisioned } from "@opencursor/core/agent/computer/settings";
import type { ComputerHostStatus, ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import { handle, type IpcHost } from "../ipcCommon";
import { AuditLog } from "./audit";
import { electronScreen } from "./capture";
import { createComputerHost } from "./host";
import { NullUacService, WindowsUacService } from "./uac";
import { ElectronIndicator, NoopIndicator } from "./indicator";
import { LinuxDriver } from "./input/linux";
import { MacDriver } from "./input/mac";
import { WindowsDriver } from "./input/windows";
import { KillSwitch } from "./killSwitch";
import type { PlatformDriver } from "./platform";

export interface ComputerDeps {
  host: IpcHost;
  features: FeatureStore;
  /** App data folder (audit log, helper script). */
  storageDir: string;
  window(): BrowserWindow;
  isElevated(): boolean;
  /** Process arguments mark the smoke run: never register global shortcuts or windows then. */
  smoke: boolean;
}

function createDriver(dir: string): PlatformDriver {
  if (process.platform === "win32") return new WindowsDriver({ dir });
  if (process.platform === "darwin") return new MacDriver(undefined, () => systemPreferences.isTrustedAccessibilityClient(false));
  return new LinuxDriver();
}

/*
 * Operator provisioning for the unattended UAC fleet profile (SPEC8b). The feature store (global-state.json) is user-writable and reachable
 * from the settings webview, so it can never switch on "no human approves UAC prompts". The switch is read once at startup from an
 * administrator-only source instead:
 *   HKLM\SOFTWARE\Policies\OpenCursor  UacUnattended  (REG_DWORD)  1 = provisioned, anything else or missing = not provisioned
 * Set it with an elevated prompt:  reg add HKLM\SOFTWARE\Policies\OpenCursor /v UacUnattended /t REG_DWORD /d 1 /f
 * It only takes effect together with the stored UAC mode "allow" (Settings > Computer use). Windows only; elsewhere always false.
 */
function readUacProvisioned(): boolean {
  if (process.platform !== "win32") return false;
  try {
    const reg = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    const out = execFileSync(reg, ["query", "HKLM\\SOFTWARE\\Policies\\OpenCursor", "/v", "UacUnattended"], { encoding: "utf8", windowsHide: true, timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return /UacUnattended\s+REG_DWORD\s+0x0*1\b/i.test(out);
  } catch { return false; }
}

/** Settings a run must not change under its own feet: reverted while a run controls the computer (see registerComputer). */
const MID_RUN_GUARDED = ["uacPrompts", "uacAcknowledged", "allowSelf", "allowTerminals", "blockPasswordFields"] as const;
type MidRunGuarded = Pick<ComputerUseConfig, typeof MID_RUN_GUARDED[number]>;
const pickGuarded = (config: ComputerUseConfig): MidRunGuarded => ({
  uacPrompts: config.uacPrompts, uacAcknowledged: config.uacAcknowledged, allowSelf: config.allowSelf, allowTerminals: config.allowTerminals, blockPasswordFields: config.blockPasswordFields,
});

function permissions(): ComputerHostStatus["permissions"] {
  if (process.platform !== "darwin") return { screen: "n/a", accessibility: "n/a" };
  const screenStatus = systemPreferences.getMediaAccessStatus("screen");
  return {
    screen: screenStatus === "granted" ? "granted" : screenStatus === "unknown" ? "unknown" : "denied",
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
  };
}

/**
 * Entry point called once by main.ts after the services exist. Builds the ComputerHost for this platform,
 * registers it with the shared engine, keeps it in sync with FeatureStore changes, registers the
 * desktop:computer:* IPC and returns the teardown (called from shutdown()).
 *
 * Nothing starts eagerly: the input helper spawns on the first real action or the settings "Test" button (polling the
 * settings page never starts it), the indicator window and the global emergency shortcut exist only while an agent run
 * controls the computer, and smoke runs never create either.
 */
export function registerComputer(deps: ComputerDeps): () => Promise<void> {
  // Before anything reads or normalises the stored settings: the unattended UAC switch comes from the administrator-only policy key, never from the store.
  setUacProvisioned(readUacProvisioned());
  const host = buildHost(deps);
  // "Confirm Full access again": a new app session starts back at the safe mode and the warning dialog shows again.
  const initial = deps.features.get().computerUse;
  // The downgraded config reaches the host synchronously (the store write below is async), so no run can start in Full access first.
  const startup = initial.approval === "full" && initial.reconfirmFullAccess ? { ...initial, approval: "ask" as const, fullAccessAcknowledged: false } : initial;
  if (startup !== initial) void deps.features.set({ computerUse: startup }).catch(() => undefined);
  host.applySettings(startup);
  let lastApproval = startup.approval;
  let lastGuarded = pickGuarded(startup);
  const subscription = deps.features.onDidChange(() => {
    const current = deps.features.get().computerUse;
    // The agent must not switch itself to Full access (for example by driving OpenCursor's own window with "allow OpenCursor itself"):
    // while a run controls the computer, a change into Full access is reverted. Turn it on while no run is active.
    // The same holds for the settings that fence the run in (UAC prompt handling, driving OpenCursor itself or terminals, the password-field guard).
    const controlling = host.runtimeState().controlling;
    const intoFull = current.approval === "full" && lastApproval !== "full";
    const guardedChanged = MID_RUN_GUARDED.some(key => current[key] !== lastGuarded[key]);
    if (controlling && (intoFull || guardedChanged)) {
      const reverted = { ...current, ...lastGuarded, ...(intoFull ? { approval: lastApproval, fullAccessAcknowledged: false } : {}) };
      void deps.features.set({ computerUse: reverted }).catch(() => undefined);
      host.applySettings(reverted);
      return;
    }
    lastApproval = current.approval;
    lastGuarded = pickGuarded(current);
    host.applySettings(current);
  });
  setComputerHost(host);

  handle(deps.host, "desktop:computer:state", () => host.runtimeState());
  handle(deps.host, "desktop:computer:stop", async () => { await host.emergencyStop("window"); });
  handle(deps.host, "desktop:computer:displays", () => host.displays());
  const displaysSub = host.onDisplaysChanged?.((): void => { void host.displays().then(list => deps.host.send("desktop:computer:displays", list)).catch(() => undefined); });

  return async () => {
    subscription.dispose();
    displaysSub?.dispose();
    ipcMain.removeHandler("desktop:computer:displays");
    setComputerHost(undefined);
    ipcMain.removeHandler("desktop:computer:state");
    ipcMain.removeHandler("desktop:computer:stop");
    await host.dispose();
  };
}

/**
 * UAC prompt handling (SPEC8b-uac-service): Windows only, driven through the same WindowsDriver the host already uses for input. When a UAC
 * prompt shows, the elevated helper creates a TRANSIENT LocalSystem service (SCM) that spawns a SYSTEM worker onto the Winlogon desktop, then
 * stops and deletes it — nothing is installed. Only reachable when OpenCursor is elevated, not in a container, and on an interactive local
 * session (so CreateService + CreateProcessAsUser-into-the-console-session can work). Anywhere else a NullUacService reports "unreachable".
 */
function buildUacService(driver: PlatformDriver, deps: Pick<ComputerDeps, "features" | "isElevated">, computerDir: string) {
  if (process.platform !== "win32" || !isUacServiceDriver(driver)) return new NullUacService("UAC prompt handling is available on Windows only.");
  const sessionName = (process.env.SESSIONNAME ?? "").toUpperCase();
  const localSession = sessionName === "CONSOLE" || sessionName.startsWith("RDP-TCP");
  if (!localSession) return new NullUacService("UAC prompt handling needs an interactive local session (not a service or an unknown session).");
  return new WindowsUacService({
    driver,
    dir: computerDir,
    // The mode is advisory on Windows. What protects the SYSTEM worker is that the elevated helper verifies the source SHA-256, compiles into a fresh admin-only (SYSTEM+Administrators) directory — never this (possibly portable/USB) data root — and holds an exclusive-read handle on the compiled exe until the service is deleted (windowsHelper.ts, uacServiceStart). Only the worker's C# source is written here.
    writeFile: (file, content) => fs.writeFile(file, content, { mode: 0o600 }),
    enabled: () => deps.features.get().computerUse.uacPrompts !== "off",
    applicable: () => deps.isElevated() === true,
  });
}

function isUacServiceDriver(driver: PlatformDriver): driver is PlatformDriver & import("./uac").UacServiceDriver {
  return typeof (driver as Partial<import("./uac").UacServiceDriver>).uacServiceStart === "function";
}

/** The Electron-backed host (also used by the live verification script). Nothing is registered or started yet. */
export function buildHost(deps: Pick<ComputerDeps, "host" | "features" | "storageDir" | "window" | "smoke"> & Partial<Pick<ComputerDeps, "isElevated">>): ReturnType<typeof createComputerHost> {
  const computerDir = path.join(deps.storageDir, "computer");
  let computerHost: ReturnType<typeof createComputerHost> | undefined;
  const stop = (reason: string) => { void computerHost?.emergencyStop(reason); };
  const driver = createDriver(computerDir);
  const host = createComputerHost({
    platform: process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux",
    driver,
    screen: electronScreen(),
    clipboard: { read: () => clipboard.readText(), write: text => clipboard.writeText(text) },
    audit: new AuditLog({ file: path.join(computerDir, "audit.jsonl"), logTypedText: () => deps.features.get().computerUse.logTypedText }),
    indicator: deps.smoke ? new NoopIndicator() : new ElectronIndicator(() => stop("indicator")),
    killSwitch: new KillSwitch({
      register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
      unregister: accelerator => globalShortcut.unregister(accelerator),
    }),
    selfPids: () => { try { return [process.pid, ...app.getAppMetrics().map(metric => metric.pid)]; } catch { return [process.pid]; } },
    permissions,
    uac: deps.isElevated ? buildUacService(driver, deps as Pick<ComputerDeps, "features" | "isElevated">, computerDir) : undefined,
    pickFolder: async () => {
      if (!nativeDialogAllowed("Choosing a screenshot folder")) return undefined;
      const window = deps.window();
      const result = await dialog.showOpenDialog(window, { title: "Folder for computer-use screenshots", properties: ["openDirectory", "createDirectory"] });
      return result.canceled ? undefined : result.filePaths[0];
    },
    onState: state => { try { deps.host.send("desktop:computer:state", state); } catch { /* window closing */ } },
    smoke: deps.smoke,
    elevated: () => deps.isElevated?.() === true,
  });
  computerHost = host;
  return host;
}
