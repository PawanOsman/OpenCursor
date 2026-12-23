/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "Defaults for new chats" (SPEC6 item 1). There is no hidden defaults record any more: the values a new, unsent chat shows ARE
// the Settings values, and an edit in an unsent composer is written to them. This module is the pure mapping from one composer
// edit (NewChatWrite) to the Settings keys it changes, plus the one-time migration of the former hidden record. No I/O.
import { DEFAULT_APPROVAL, type ApprovalPolicy, type ApprovalRule } from "../agent/approvalPolicy";
import { applyComputerCustom, type ComputerCustomRules } from "../agent/computer/custom";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "../agent/computer/types";
import { AGENT_RULE_TYPES, normalizeSessionComposer, type AgentRules, type AgentRuleType, type SessionComputerApproval } from "../shared/sessionSettings";
import { acceptsSelectValue } from "../shared/contextBudget";
import type { Mode } from "../shared/turns";
import type { ModelOption } from "./featureStore";

export const SESSION_MODES: readonly Mode[] = ["agent", "ask", "plan", "multitask", "project", "debug"];

/** Defaults for new chats that have no other home in Settings (FeatureConfig.newChat). */
export interface NewChatConfig {
  mode: Mode;
  /** undefined = follow the Computer use master switch. */
  computerEnabled?: boolean;
  /** Per-type modes the user had before a composer preset (Ask / Approve for me) flattened the approval policy; "Custom" restores them. */
  customModes?: Partial<Record<AgentRuleType, ApprovalRule["mode"]>>;
}

export const DEFAULT_NEW_CHAT: NewChatConfig = { mode: "agent" };

const RULE_MODES: readonly string[] = ["allow", "ask", "review", "deny"];

/** Validated copy of stored/untrusted data; never throws. */
export function normalizeNewChat(raw: unknown): NewChatConfig {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const out: NewChatConfig = { mode: typeof v.mode === "string" && (SESSION_MODES as readonly string[]).includes(v.mode) ? v.mode as Mode : DEFAULT_NEW_CHAT.mode };
  if (typeof v.computerEnabled === "boolean") out.computerEnabled = v.computerEnabled;
  if (v.customModes && typeof v.customModes === "object" && !Array.isArray(v.customModes)) {
    const modes: Partial<Record<AgentRuleType, ApprovalRule["mode"]>> = {};
    for (const type of AGENT_RULE_TYPES) {
      const mode = (v.customModes as Record<string, unknown>)[type];
      if (typeof mode === "string" && RULE_MODES.includes(mode)) modes[type] = mode as ApprovalRule["mode"];
    }
    if (Object.keys(modes).length) out.customModes = modes;
  }
  return out;
}

/** What one edit of an unsent composer asks Settings to change. */
export interface NewChatWrite {
  model?: string;
  personaId?: string;
  mode?: Mode;
  teamIds?: string[];
  /** Uniform write on the six agent action types; allow/deny lists stay. ("allow" is never written: it lasts for the unsent chat only.) */
  approvalPreset?: "ask" | "review";
  /** The Custom dialog: per-type mode + lists. */
  agentRules?: AgentRules;
  /** Preset "custom" without rules: bring back the per-type modes the user had before a preset flattened them. */
  restoreCustomModes?: true;
  computer?: { enabled?: boolean; approval?: SessionComputerApproval; acknowledgeFull?: true; custom?: ComputerCustomRules };
  modelOptions?: { modelId: string; values: Record<string, string> }[];
}

export interface NewChatSource {
  approvalPolicy?: Partial<ApprovalPolicy>;
  computerUse?: ComputerUseConfig;
  newChat?: NewChatConfig;
  modelOptions?: Record<string, ModelOption[]>;
}

export interface NewChatHelpers {
  /** Current options of a picker model id (catalog defaults + Settings > Models). */
  optionsFor(modelId: string): ModelOption[];
  /** Key of FeatureConfig.modelOptions for a picker model id. */
  optionsKeyFor(modelId: string): string;
}

export interface NewChatSettingsWrite {
  features: {
    approvalPolicy?: ApprovalPolicy;
    computerUse?: ComputerUseConfig;
    newChat?: NewChatConfig;
    modelOptions?: Record<string, ModelOption[]>;
    activePersonaId?: string;
    activeTeamIds?: string[];
  };
  model?: string;
}

function setOptionValues(options: ModelOption[], values: Record<string, string>): ModelOption[] {
  return options.map((option) => {
    const value = values[option.key];
    if (typeof value !== "string") return option;
    if (option.type === "toggle") return value === "true" || value === "false" ? { ...option, value } : option;
    return acceptsSelectValue(option, value) ? { ...option, value } : option;
  });
}

/** Settings keys that change for one composer edit. Pure; `{ features: {} }` = nothing to write. */
export function toSettingsWrite(current: NewChatSource, write: NewChatWrite, helpers: NewChatHelpers): NewChatSettingsWrite {
  const features: NewChatSettingsWrite["features"] = {};
  const out: NewChatSettingsWrite = { features };
  if (write.model) out.model = write.model;
  if (write.personaId) features.activePersonaId = write.personaId;
  if (write.teamIds) features.activeTeamIds = [...write.teamIds];

  let newChat = normalizeNewChat(current.newChat);
  let newChatTouched = false;
  if (write.mode && write.mode !== newChat.mode) { newChat = { ...newChat, mode: write.mode }; newChatTouched = true; }

  const base: ApprovalPolicy = { ...DEFAULT_APPROVAL, ...(current.approvalPolicy ?? {}) } as ApprovalPolicy;
  let policy: ApprovalPolicy | undefined;
  if (write.agentRules) {
    policy = { ...base };
    for (const type of AGENT_RULE_TYPES) policy[type] = { mode: write.agentRules[type].mode, allowlist: [...write.agentRules[type].allowlist], denylist: [...write.agentRules[type].denylist] };
    if (newChat.customModes) { newChat = { mode: newChat.mode, ...(newChat.computerEnabled !== undefined ? { computerEnabled: newChat.computerEnabled } : {}) }; newChatTouched = true; }
  } else if (write.approvalPreset) {
    const modes = AGENT_RULE_TYPES.map((type) => base[type].mode);
    const uniform = modes.every((mode) => mode === modes[0]);
    // A mixed policy is remembered once, so the Custom chip can bring it back.
    if (!uniform) { newChat = { ...newChat, customModes: Object.fromEntries(AGENT_RULE_TYPES.map((type) => [type, base[type].mode])) }; newChatTouched = true; }
    policy = { ...base };
    for (const type of AGENT_RULE_TYPES) policy[type] = { ...base[type], mode: write.approvalPreset };
  } else if (write.restoreCustomModes && newChat.customModes) {
    policy = { ...base };
    for (const type of AGENT_RULE_TYPES) { const mode = newChat.customModes[type]; if (mode) policy[type] = { ...base[type], mode }; }
    newChat = { mode: newChat.mode, ...(newChat.computerEnabled !== undefined ? { computerEnabled: newChat.computerEnabled } : {}) };
    newChatTouched = true;
  }
  if (policy && JSON.stringify(policy) !== JSON.stringify(base)) features.approvalPolicy = policy;

  const c = write.computer;
  if (c) {
    if (c.enabled !== undefined && c.enabled !== newChat.computerEnabled) { newChat = { ...newChat, computerEnabled: c.enabled }; newChatTouched = true; }
    const global = current.computerUse ?? DEFAULT_COMPUTER_USE;
    let next = global;
    if (c.custom) next = applyComputerCustom(global, c.custom);
    else if (c.approval && c.approval !== "custom") {
      next = { ...global, approval: c.approval, fullAccessAcknowledged: c.approval === "full" ? (c.acknowledgeFull === true || global.fullAccessAcknowledged === true) : false };
    }
    if (next !== global && JSON.stringify(next) !== JSON.stringify(global)) features.computerUse = next;
  }

  if (newChatTouched) features.newChat = newChat;

  if (write.modelOptions?.length) {
    const stored = { ...(current.modelOptions ?? {}) };
    let changed = false;
    for (const { modelId, values } of write.modelOptions) {
      if (!modelId) continue;
      const key = helpers.optionsKeyFor(modelId);
      const next = setOptionValues(helpers.optionsFor(modelId), values);
      if (JSON.stringify(next) !== JSON.stringify(stored[key])) { stored[key] = next; changed = true; }
    }
    if (changed) features.modelOptions = stored;
  }
  return out;
}

/**
 * One-time migration of the former hidden defaults record (`ocursor.sessionDefaults.v1`). The stored value wins over the current
 * Settings value for the keys it holds (it was the last writer: the old code dropped it whenever Settings changed).
 * Agent Full access was never stored; computer Full access only migrates when its confirmation was stored.
 */
export function migrateLegacyDefaults(stored: unknown, current: NewChatSource, helpers: NewChatHelpers): NewChatSettingsWrite {
  const { startedAt: _ignored, ...legacy } = normalizeSessionComposer(stored);
  const write: NewChatWrite = {};
  if (legacy.model) write.model = legacy.model;
  if (legacy.personaId) write.personaId = legacy.personaId;
  if (legacy.mode) write.mode = legacy.mode;
  if (legacy.teamIds) write.teamIds = legacy.teamIds;
  if (legacy.agentRules && legacy.agentApproval === "custom") write.agentRules = legacy.agentRules;
  else if (legacy.agentApproval === "ask" || legacy.agentApproval === "review") write.approvalPreset = legacy.agentApproval;
  const c = legacy.computer;
  if (c) {
    const computer: NonNullable<NewChatWrite["computer"]> = {};
    if (c.enabled !== undefined) computer.enabled = c.enabled;
    if (c.custom && c.approval === "custom") computer.custom = c.custom;
    else if (c.approval && c.approval !== "custom") { computer.approval = c.approval; if (c.approval === "full" && c.fullConfirmed) computer.acknowledgeFull = true; }
    if (Object.keys(computer).length) write.computer = computer;
  }
  if (legacy.modelOptions) write.modelOptions = Object.entries(legacy.modelOptions).map(([modelId, values]) => ({ modelId, values }));
  return toSettingsWrite(current, write, helpers);
}
