/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Per-session view of the Computer-use settings (SPEC5.md section 4). The agent loop, the Computer tool, the policy resolver and the
// prompt all read ONE ComputerUseConfig through ComputerRunOptions.getSettings(); the sidebar provider builds that function from
// effectiveComputerUse(), so nothing below the provider needs to know about sessions.
import type { SessionComputerState } from "../../shared/sessionSettings";
import { applyComputerCustom, customFromGlobal } from "./custom";
import type { ComputerApprovalMode, ComputerUseConfig } from "./types";

/**
 * The settings one session runs with.
 *  - `global.enabled` (Settings master switch) is a hard gate: off => disabled whatever the session says.
 *  - A session with no stored `enabled` (legacy) follows the master switch, exactly like before this feature.
 *  - Approval: the session's own mode, else the global one. "full" is honoured only with `fullConfirmed` (session) and is never
 *    inherited from the global config alone when the session has a different value.
 * Pure; never mutates its arguments.
 */
export function effectiveComputerUse(global: ComputerUseConfig, session: SessionComputerState | undefined): ComputerUseConfig {
  const enabled = global.enabled && (session?.enabled ?? true);
  if (session?.approval === "custom") {
    // The session's own rules (or, never saved, a copy of the global ones) replace the policy fields. Full access is not part of Custom.
    const rules = session.custom ?? customFromGlobal(global);
    return { ...applyComputerCustom(global, rules), enabled };
  }
  const requested: ComputerApprovalMode = session?.approval ?? global.approval;
  const fullAllowed = session?.approval === undefined ? global.fullAccessAcknowledged : session.fullConfirmed === true;
  const approval: ComputerApprovalMode = requested === "full" && !fullAllowed ? "ask" : requested;
  return { ...global, enabled, approval, fullAccessAcknowledged: approval === "full" };
}
