/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Test fixtures for the per-session composer state.
import type { SessionStateView } from "@opencursor/core/shared/sessionSettings";
import { agentRulesOf } from "@opencursor/core/shared/sessionSettings";
import { customFromGlobal } from "@opencursor/core/agent/computer/custom";
import { DEFAULT_COMPUTER_USE } from "@opencursor/core/agent/computer/types";
import type { ApprovalPolicy } from "./types";

const rule = () => ({ mode: "ask" as const, allowlist: [], denylist: [] });
export const policy: ApprovalPolicy = { shell: rule(), edits: rule(), delete: rule(), mcp: rule(), web: rule(), outside: rule(), computer: rule(), conversation: rule() };
export function view(over: Partial<SessionStateView> = {}, computer: Partial<SessionStateView["computer"]> = {}): SessionStateView {
  return {
    started: false, model: "m1", mode: "agent", personaId: "default", approvalPolicy: policy, agentRules: agentRulesOf(policy), agentGlobalRules: agentRulesOf(policy), agentRulesCustomised: false, teamIds: [], ultracode: false, fromDefaults: true, ...over,
    computer: { available: true, masterEnabled: true, enabled: false, effective: false, approval: "ask", custom: customFromGlobal(DEFAULT_COMPUTER_USE), globalCustom: customFromGlobal(DEFAULT_COMPUTER_USE), customised: false, fullConfirmed: false, reconfirmFullAccess: false, ...computer },
  };
}
