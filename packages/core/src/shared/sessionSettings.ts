/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract of per-session composer settings (SPEC5.md). Pure types and tiny pure helpers: imported by
// packages/core (stores, sidebar provider, agent), packages/ui (composer, approval popover) and apps/desktop,
// so it must stay free of Node, Electron, React and vscode imports.
import type { Mode } from "./turns";
import type { ComputerApprovalMode } from "../agent/computer/types";
import type { ApprovalPolicy, ApprovalRule } from "../agent/approvalPolicy";
import { normalizeComputerCustom, type ComputerCustomRules } from "../agent/computer/custom";

/** Agent action approval as chosen in the composer. "custom" = follow the per-action modes of Settings > Behavior. */
export type AgentApprovalPreset = "ask" | "review" | "allow" | "custom";

export const AGENT_APPROVAL_PRESETS: readonly AgentApprovalPreset[] = ["ask", "review", "allow", "custom"];
export const COMPUTER_APPROVAL_MODES: readonly ComputerApprovalMode[] = ["ask", "new-apps", "auto", "full"];

/** Computer approval as chosen in the composer: a global mode, or "custom" = the session's own per-action rules and app lists. */
export type SessionComputerApproval = ComputerApprovalMode | "custom";
export const SESSION_COMPUTER_APPROVALS: readonly SessionComputerApproval[] = [...COMPUTER_APPROVAL_MODES, "custom"];

/**
 * Agent action types a per-session Custom rule set (and the composer presets) covers. Two rules of the policy stay out of
 * it: "computer" follows the Computer use approval only, and "conversation" (messaging another conversation) is a global
 * rule of Settings > Behavior that asks unless the session is on Full access. The rules editor shows a card only for the
 * types of the rule set it is given, so the session dialog lists exactly these.
 */
export const AGENT_RULE_TYPES = ["shell", "edits", "delete", "mcp", "web", "outside"] as const;
export type AgentRuleType = typeof AGENT_RULE_TYPES[number];
/** Per-session agent approval rules: a mode plus allow/deny pattern lists for each of AGENT_RULE_TYPES. Always complete. */
export type AgentRules = Record<AgentRuleType, ApprovalRule>;

/** Computer-use part of a session. Every field optional: absent = "follow the global setting" (legacy sessions). */
export interface SessionComputerState {
  /** The user turned Computer use on for this session (intent). The effective value also needs the Settings master switch. */
  enabled?: boolean;
  /** Per-session approval mode. Overrides FeatureConfig.computerUse.approval for this session only. */
  approval?: SessionComputerApproval;
  /** Per-session rules used while approval is "custom" (absent = seeded from the global Settings when first needed). */
  custom?: ComputerCustomRules;
  /** The Full access warning dialog was confirmed for this session (required for approval "full"; never inherited blindly). */
  fullConfirmed?: boolean;
}

/**
 * Everything the composer lets the user choose for ONE session. Stored on the conversation record (Conversation.composer),
 * so it follows the session across folders, restarts and the portable data folder, and is copied by a fork.
 * Absent fields mean "not chosen": the consumer falls back to the new-session defaults / global settings.
 */
export interface SessionComposerState {
  model?: string;
  mode?: Mode;
  /** Persona (system prompt preset) of the session. */
  personaId?: string;
  agentApproval?: AgentApprovalPreset;
  /** Per-session rules used while agentApproval is "custom" (absent = follow the global Settings > Behavior rules). */
  agentRules?: AgentRules;
  computer?: SessionComputerState;
  /** Ultracode switch: the agent plans and runs multi-agent workflows (slower, many more tokens). Per session, never a default. */
  ultracode?: boolean;
  /** Project-mode team selection (replaces the global activeTeamIds for this session). */
  teamIds?: string[];
  /** Selected model option values (reasoning effort, thinking, speed...) keyed by model id; overlays FeatureConfig.modelOptions. */
  modelOptions?: Record<string, Record<string, string>>;
  /** Set when the first message of the session was submitted. From then on the session no longer feeds the defaults. */
  startedAt?: number;
}

/** Global template for NEW sessions (SessionDefaultsStore, its own globalState key). Same shape, never has `startedAt`. */
export type SessionDefaults = Omit<SessionComposerState, "startedAt">;

/** One user edit from the composer. Only the keys present are applied. */
export interface SessionSettingPatch {
  model?: string;
  mode?: Mode;
  agentApproval?: AgentApprovalPreset;
  /** Sent with agentApproval "custom" when the Custom dialog was saved. */
  agentRules?: AgentRules;
  personaId?: string;
  /** Sent with agentApproval "custom" when the saved dialog equals the global rules: drop the session's own rules and follow Settings. */
  agentRulesFollowGlobal?: true;
  /** Same for the Computer use Custom rules. */
  computerCustomFollowGlobal?: true;
  computerEnabled?: boolean;
  /** Turn the session's Ultracode switch on or off (the UI warns about tokens and time before sending true). */
  ultracodeEnabled?: boolean;
  computerApproval?: SessionComputerApproval;
  /** Sent with computerApproval "custom" when the Custom dialog was saved. */
  computerCustom?: ComputerCustomRules;
  /** Sent together with computerApproval "full" after the in-window warning dialog was confirmed. */
  computerFullConfirmed?: true;
  /** Sent together with computerEnabled true when the Settings master switch is off and the user confirmed turning it on. */
  computerMasterConfirmed?: true;
  teamIds?: string[];
  modelOptions?: { modelId: string; values: Record<string, string> };
}

/** Why Computer use cannot run here (shown as the chip tooltip). */
export type ComputerUnavailableReason = "not-desktop" | "host-unavailable" | "container" | "elevated" | "platform";

/** Host -> webview: the composer state of the session on screen (`convId` undefined = the new, unsent session). */
export interface SessionStateView {
  convId?: string;
  /** The first message was sent; false = this is the "new session" whose edits become the defaults. */
  started: boolean;
  model: string;
  /** The session's stored model when it is not offered right now; `model` is what runs instead. */
  modelUnavailable?: string;
  mode: Mode;
  personaId: string;
  /** Stored preset; undefined = legacy session following the global policy. */
  agentApproval?: AgentApprovalPreset;
  /** The agent rules in force for "custom": the session's own, else a copy of the global ones (what the Custom dialog starts from). */
  agentRules: AgentRules;
  /** Global Settings > Behavior rules (what "Reset to global defaults" restores). */
  agentGlobalRules: AgentRules;
  /** The session has saved its own agent rules. */
  agentRulesCustomised: boolean;
  /** The effective policy for this session (what ApprovalPicker derives its preset from). */
  approvalPolicy: ApprovalPolicy;
  teamIds: string[];
  /** The session's Ultracode switch. */
  ultracode: boolean;
  /** Selected model option values of this session (overlay on the global model options), keyed by model id. */
  modelOptions?: Record<string, Record<string, string>>;
  /** True when the values come from the new-session defaults (nothing stored for this session yet). */
  fromDefaults: boolean;
  computer: {
    /** The desktop host can control this computer (false in VS Code: the chip is not rendered). */
    available: boolean;
    reason?: ComputerUnavailableReason;
    /** Settings > Computer use master switch. */
    masterEnabled: boolean;
    /** The user's intent for this session. */
    enabled: boolean;
    /** The session mode cannot use the Computer tool (only Agent and Debug offer it): the chip says so instead of looking active. */
    modeBlocked?: boolean;
    /** enabled && masterEnabled && available && mode supports it: the Computer tool is offered on the next message. */
    effective: boolean;
    approval: SessionComputerApproval;
    /** Per-session Custom rules in force (the session's own, else a copy of the global configuration). */
    custom: ComputerCustomRules;
    /** The global Computer use configuration as a rule set (what "Reset to global defaults" restores). */
    globalCustom: ComputerCustomRules;
    /** The session has saved its own Custom rules. */
    customised: boolean;
    /** Full access is confirmed for this session (approval "full" is only honoured then). */
    fullConfirmed: boolean;
    /** Settings > Computer use asks to repeat the Full access warning every time (never becomes a default). */
    reconfirmFullAccess: boolean;
  };
}

/** Short chip label summarising both halves, e.g. "Full access · Computer: Ask". Computer part only when it is on. */
export function approvalChipLabel(agent: AgentApprovalPreset | undefined, computer?: { enabled: boolean; approval: SessionComputerApproval }): string {
  const agentLabel = agent === "ask" ? "Ask for approval" : agent === "review" ? "Approve for me" : agent === "allow" ? "Full access" : agent === "custom" ? "Custom" : "Permissions";
  if (!computer?.enabled) return agentLabel;
  const computerLabel = computer.approval === "ask" ? "Ask" : computer.approval === "new-apps" ? "New apps" : computer.approval === "auto" ? "Auto" : computer.approval === "custom" ? "Custom" : "Full";
  return `${agentLabel} · Computer: ${computerLabel}`;
}

const RULE_MODES: readonly string[] = ["allow", "ask", "review", "deny"];

function patterns(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().slice(0, 500);
    if (text && !text.includes("\0") && !out.includes(text)) out.push(text);
    if (out.length >= 200) break;
  }
  return out;
}

/** Complete per-session agent rules from untrusted input; undefined when nothing usable is there. Missing types fall back to `fallback`. */
export function normalizeAgentRules(raw: unknown, fallback?: Partial<Record<string, ApprovalRule>>): AgentRules | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  const out = {} as AgentRules;
  let any = false;
  for (const type of AGENT_RULE_TYPES) {
    const entry = v[type] && typeof v[type] === "object" && !Array.isArray(v[type]) ? v[type] as Record<string, unknown> : undefined;
    const base = fallback?.[type];
    if (entry) any = true;
    const mode = typeof entry?.mode === "string" && RULE_MODES.includes(entry.mode) ? entry.mode as ApprovalRule["mode"] : base?.mode ?? "ask";
    out[type] = {
      mode,
      allowlist: entry && Array.isArray(entry.allowlist) ? patterns(entry.allowlist) : [...(base?.allowlist ?? [])],
      denylist: entry && Array.isArray(entry.denylist) ? patterns(entry.denylist) : [...(base?.denylist ?? [])],
    };
  }
  return any ? out : undefined;
}

/** The six AGENT_RULE_TYPES rules of a policy as a standalone rule set (a deep copy). */
export function agentRulesOf(policy: Partial<Record<string, ApprovalRule>>): AgentRules {
  const out = {} as AgentRules;
  for (const type of AGENT_RULE_TYPES) {
    const rule = policy[type];
    out[type] = { mode: rule?.mode ?? "ask", allowlist: [...(rule?.allowlist ?? [])], denylist: [...(rule?.denylist ?? [])] };
  }
  return out;
}

/** Drops unknown or invalid fields from a stored/untrusted composer state; never throws. */
export function normalizeSessionComposer(raw: unknown): SessionComposerState {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const c = v.computer && typeof v.computer === "object" && !Array.isArray(v.computer) ? v.computer as Record<string, unknown> : undefined;
  const out: SessionComposerState = {};
  if (typeof v.model === "string" && v.model.length <= 512) out.model = v.model;
  if (typeof v.mode === "string" && ["agent", "ask", "plan", "multitask", "project", "debug"].includes(v.mode)) out.mode = v.mode as Mode;
  if (typeof v.personaId === "string" && v.personaId.length > 0 && v.personaId.length <= 128) out.personaId = v.personaId;
  const rules = normalizeAgentRules(v.agentRules);
  if (rules) out.agentRules = rules;
  if (typeof v.agentApproval === "string" && (AGENT_APPROVAL_PRESETS as readonly string[]).includes(v.agentApproval)) out.agentApproval = v.agentApproval as AgentApprovalPreset;
  if (c) {
    out.computer = {
      ...(typeof c.enabled === "boolean" ? { enabled: c.enabled } : {}),
      ...(typeof c.approval === "string" && (SESSION_COMPUTER_APPROVALS as readonly string[]).includes(c.approval) ? { approval: c.approval as SessionComputerApproval } : {}),
      ...(c.custom && typeof c.custom === "object" && !Array.isArray(c.custom) ? { custom: normalizeComputerCustom(c.custom) } : {}),
      ...(c.fullConfirmed === true ? { fullConfirmed: true } : {}),
    };
    // Stored "full" without its confirmation can never be honoured.
    if (out.computer.approval === "full" && !out.computer.fullConfirmed) delete out.computer.approval;
  }
  if (v.ultracode === true) out.ultracode = true;
  if (Array.isArray(v.teamIds)) out.teamIds = v.teamIds.filter((id): id is string => typeof id === "string").slice(0, 64);
  if (v.modelOptions && typeof v.modelOptions === "object" && !Array.isArray(v.modelOptions)) {
    const options: Record<string, Record<string, string>> = {};
    for (const [modelId, values] of Object.entries(v.modelOptions as Record<string, unknown>)) {
      if (!values || typeof values !== "object" || Array.isArray(values)) continue;
      const entries = Object.entries(values as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string");
      if (entries.length) options[modelId] = Object.fromEntries(entries);
    }
    if (Object.keys(options).length) out.modelOptions = options;
  }
  if (typeof v.startedAt === "number" && Number.isFinite(v.startedAt) && v.startedAt > 0) out.startedAt = v.startedAt;
  return out;
}
