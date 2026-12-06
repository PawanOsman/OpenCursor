/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import type { SessionSettingPatch, SessionStateView } from "@opencursor/core/shared/sessionSettings";
import { Icon } from "../../shared/icons";
import { computerBlockedReason } from "../sessionView";
import { ComputerEnableDialog } from "./ComputerDialogs";

/**
 * Composer chip beside the approval chip: turns Computer use on or off for THIS session. Not rendered in VS Code
 * (`reason: "not-desktop"`). The Settings master switch stays the hard gate: enabling while it is off asks first.
 */
export function ComputerToggle({ computer, running = false, onSessionSetting }: {
  computer: SessionStateView["computer"];
  running?: boolean;
  onSessionSetting: (patch: SessionSettingPatch) => void;
}) {
  const [confirming, setConfirming] = React.useState(false);
  if (computer.reason === "not-desktop") return null;
  const unavailable = !computer.available;
  const blocked = computer.enabled && (!computer.effective || unavailable);
  const reason = computerBlockedReason(computer);
  const title = unavailable ? (computer.enabled ? `${reason}. Click to turn it off.` : reason)
    : blocked ? (computer.modeBlocked && computer.masterEnabled ? `${reason}. Click to turn it off.` : `${reason ?? "Computer use is blocked"}. Click to turn it on again.`)
    : computer.enabled ? `Computer use is on for this session${running ? ". Turning it on applies to your next message" : ""}. Click to turn it off.`
    : "Let the agent use your computer (screen, mouse and keyboard) in this session";
  const click = () => {
    // Unavailable (for example container mode) but still on: the click clears the stored intent.
    if (unavailable) { if (computer.enabled) onSessionSetting({ computerEnabled: false }); return; }
    // Intent already on but blocked by the master switch: the click re-opens the confirmation instead of turning it off.
    if (computer.enabled && !computer.masterEnabled) { setConfirming(true); return; }
    if (computer.enabled) { onSessionSetting({ computerEnabled: false }); return; }
    if (!computer.masterEnabled) { setConfirming(true); return; }
    onSessionSetting({ computerEnabled: true });
  };
  return <>
    <button type="button" className={`composer-computer-trigger${computer.enabled ? " is-on" : ""}${blocked ? " is-blocked" : ""}`}
      aria-pressed={computer.enabled} aria-label={`Computer use: ${computer.enabled ? (blocked ? "on, blocked" : "on") : "off"}`}
      title={title} disabled={unavailable && !computer.enabled} onClick={click}>
      <Icon name="laptop" size={14} /><span>Computer</span>
    </button>
    {confirming && <ComputerEnableDialog onCancel={() => setConfirming(false)}
      onConfirm={() => { setConfirming(false); onSessionSetting({ computerEnabled: true, computerMasterConfirmed: true }); }} />}
  </>;
}
