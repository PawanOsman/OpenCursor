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
import type { Mode } from "../types";
import { UltracodeEnableDialog } from "./UltracodeEnableDialog";

/**
 * Switch below the composer: Ultracode makes the agent plan and run a multi-agent workflow for each substantial request.
 * Per session (never a default). Turning it on asks first because it spends many more tokens and takes much more time;
 * turning it off applies at once. Works in every mode (read-only chats get read-only workflow agents).
 */
export function UltracodeToggle({ ultracode, mode, running = false, onSessionSetting }: {
  ultracode: SessionStateView["ultracode"];
  mode: Mode;
  running?: boolean;
  onSessionSetting: (patch: SessionSettingPatch) => void;
}) {
  const [confirming, setConfirming] = React.useState(false);
  const on = ultracode === true;
  const applies = running ? " The change applies from your next message." : "";
  const title = on ? `Ultracode is on for this chat: the agent plans and runs multi-agent workflows (more tokens, more time). Click to turn it off.${applies}`
    : `Ultracode: the agent plans and runs a multi-agent workflow for each substantial request. Uses many more tokens and takes much more time.${applies}`;
  const toggle = () => {
    if (on) { onSessionSetting({ ultracodeEnabled: false }); return; }
    setConfirming(true);
  };
  return <>
    <button type="button" role="switch" aria-checked={on} aria-label="Ultracode" title={title}
      className={`composer-ultracode${on ? " is-on" : ""}`} onClick={toggle}>
      <span className="composer-ultracode-track" aria-hidden="true"><span className="composer-ultracode-thumb" /></span>
      <span className="composer-ultracode-label">Ultracode</span>
    </button>
    {confirming && <UltracodeEnableDialog onCancel={() => setConfirming(false)}
      onConfirm={() => { setConfirming(false); onSessionSetting({ ultracodeEnabled: true }); }} />}
  </>;
}
