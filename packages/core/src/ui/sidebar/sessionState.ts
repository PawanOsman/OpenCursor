/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure rules of the per-session composer state (SPEC5.md sections 1, 2, 5): which values a session shows and runs with,
// and where a composer edit is written (the Settings values that are the defaults for new chats, or the session's own record). No I/O, no vscode.
import type { Conversation } from "../../stores/conversationStore";
import type { ModelOption } from "../../stores/featureStore";
import { SESSION_MODES, type NewChatWrite } from "../../stores/newChatDefaults";
import { acceptsSelectValue } from "../../shared/contextBudget";
import type { Mode } from "../../shared/turns";
import {
  AGENT_APPROVAL_PRESETS, AGENT_RULE_TYPES, SESSION_COMPUTER_APPROVALS, agentRulesOf, normalizeAgentRules,
  type AgentApprovalPreset, type AgentRules, type ComputerUnavailableReason, type SessionComposerState, type SessionComputerApproval, type SessionComputerState,
  type SessionSettingPatch, type SessionStateView,
} from "../../shared/sessionSettings";
import { customFromGlobal, normalizeComputerCustom, sameComputerCustom, type ComputerCustomRules } from "../../agent/computer/custom";
import { effectiveComputerUse } from "../../agent/computer/session";
import type { ApprovalPolicy, ApprovalActionType } from "../../agent/approvalPolicy";
import type { ComputerApprovalMode, ComputerUseConfig } from "../../agent/computer/types";

export { SESSION_MODES };
const NON_COMPUTER: readonly ApprovalActionType[] = ["shell", "edits", "delete", "mcp", "web", "outside"];

/** Global values the session settings fall back to. */
export interface SessionGlobals {
  model: string;
  /** FeatureConfig.approvalPolicy merged over DEFAULT_APPROVAL. */
  approvalPolicy: ApprovalPolicy;
  computerUse: ComputerUseConfig;
  activeTeamIds: string[];
  /** Settings > Personas default persona. */
  activePersonaId: string;
  /** Defaults for new chats > mode. */
  defaultMode: Mode;
  /** Defaults for new chats > Computer use on/off (undefined = follow the master switch). */
  newChatComputerEnabled?: boolean;
}

/** In-memory override of an unsent session for values that must not become defaults (Full access under "reconfirm"). */
export interface SessionTransient {
  agentApproval?: AgentApprovalPreset;
  computerApproval?: "full";
  /** Ultracode switch of the unsent session; carried into the composer by the first message, never a new-chat default. */
  ultracode?: boolean;
}

type ConvLike = Pick<Conversation, "steps"> & Partial<Pick<Conversation, "composer" | "turns" | "queue" | "goal" | "workspaceRoot" | "archivedAt" | "personaId">>;

/** The record of a chat that nobody has written to yet: `_newConversation` reuses exactly such a record. */
export function isEmptyUnstarted(conv: ConvLike | undefined, live = false): boolean {
  if (!conv) return true;
  return !live && !conv.composer?.startedAt && !conv.workspaceRoot && !conv.archivedAt && !conv.goal && !conv.queue?.length && conv.steps.length === 0;
}

/** The first message has not been submitted yet: no stored start, no steps, no turns. Goal, review and worktree starts count (unlike isEmptyUnstarted). */
export function isUnsnapshotted(conv: ConvLike | undefined): boolean {
  return !!conv && !conv.composer?.startedAt && conv.steps.length === 0 && !conv.turns?.length;
}

/** True once the first message was submitted (or the record has content): the session no longer feeds the defaults. */
export function isStarted(conv: ConvLike | undefined, live = false): boolean {
  return !!conv && !isEmptyUnstarted(conv, live);
}

/** Preset a uniform policy corresponds to; patterns or mixed modes read as "custom". */
export function approvalPresetOf(policy: ApprovalPolicy): AgentApprovalPreset {
  const rules = NON_COMPUTER.map((key) => policy[key]);
  if (rules.some((rule) => !rule || rule.allowlist.length || rule.denylist.length)) return "custom";
  const mode = rules[0].mode;
  return (mode === "ask" || mode === "review" || mode === "allow") && rules.every((rule) => rule.mode === mode) ? mode : "custom";
}

/** Policy a session runs with. Allow/deny pattern lists stay as configured; the `computer` rule is derived from the computer approval only. */
export function buildApprovalPolicy(base: ApprovalPolicy, preset: AgentApprovalPreset | undefined, computerApproval: ComputerApprovalMode, agentRules?: AgentRules): ApprovalPolicy {
  const out = { ...base } as ApprovalPolicy;
  if (preset === "ask" || preset === "review" || preset === "allow") {
    for (const key of NON_COMPUTER) out[key] = { ...base[key], mode: preset };
  } else if (preset === "custom" && agentRules) {
    // The session's own rules replace the global per-action modes and allow/deny lists for this session only.
    for (const key of AGENT_RULE_TYPES) out[key] = { mode: agentRules[key].mode, allowlist: [...agentRules[key].allowlist], denylist: [...agentRules[key].denylist] };
  }
  out.computer = { mode: computerApproval === "ask" ? "ask" : "allow", allowlist: [], denylist: [] };
  return out;
}

export interface ResolvedSession {
  started: boolean;
  /** Started session with no stored state: follows the global settings until the user edits something. */
  legacy: boolean;
  fromDefaults: boolean;
  model: string;
  /** The stored model that is not offered right now (provider down, account signed out, model disabled); `model` is the stand-in. */
  modelUnavailable?: string;
  mode: Mode;
  personaId: string;
  agentApproval?: AgentApprovalPreset;
  /** The session's own agent rules for "custom" (undefined = follow the global Settings > Behavior rules). */
  agentRules?: AgentRules;
  /** undefined = legacy (follows master switch + global approval). */
  computer?: SessionComputerState;
  /** Ultracode switch (per session; false for legacy sessions). */
  ultracode: boolean;
  teamIds: string[];
  modelOptions: Record<string, Record<string, string>>;
}

export interface ResolveInput {
  conv?: ConvLike;
  live?: boolean;
  globals: SessionGlobals;
  transient?: SessionTransient;
  /** Model still selectable? Only consulted when given. */
  modelValid?: (id: string) => boolean;
  /** First selectable model, used when neither the stored model nor the default is offered. */
  fallbackModel?: () => string | undefined;
  /** Settings > Computer use "reconfirm Full access". */
  reconfirm?: boolean;
  /** Full access was confirmed in this app run for this session (only matters with `reconfirm`). */
  confirmedThisRun?: boolean;
  /** Resolve as the unsent session even though the record has content (the first-submit snapshot of goal/review/worktree starts). */
  forceUnstarted?: boolean;
}

function seedComputer(globals: SessionGlobals): SessionComputerState {
  const cu = globals.computerUse;
  const full = cu.approval === "full";
  const approval: ComputerApprovalMode = full && !cu.fullAccessAcknowledged ? "ask" : cu.approval;
  return { enabled: globals.newChatComputerEnabled ?? cu.enabled === true, approval, ...(approval === "full" ? { fullConfirmed: true } : {}) };
}

function mergeComputer(top: SessionComputerState | undefined, base: SessionComputerState): SessionComputerState {
  if (!top) return { ...base };
  const approval = top.approval ?? base.approval;
  const fullConfirmed = approval === "full" && (top.approval !== undefined ? top.fullConfirmed === true : base.fullConfirmed === true);
  const custom = top.custom ?? base.custom;
  return { enabled: top.enabled ?? base.enabled, approval, ...(fullConfirmed ? { fullConfirmed: true } : {}), ...(custom ? { custom } : {}) };
}

/** The new-session template IS the Settings values ("Defaults for new chats"): there is no separate record behind it. */
export function newChatFromGlobals(globals: SessionGlobals): Omit<ResolvedSession, "started" | "legacy" | "fromDefaults"> {
  return {
    model: globals.model,
    mode: globals.defaultMode,
    personaId: globals.activePersonaId,
    agentApproval: approvalPresetOf(globals.approvalPolicy),
    // The global rules ARE the rules of a new chat; a started session snapshots its own when edited.
    agentRules: undefined,
    computer: seedComputer(globals),
    // Never a default: a new chat always starts with Ultracode off.
    ultracode: false,
    teamIds: globals.activeTeamIds,
    modelOptions: {},
  };
}

/** "full" survives only while its confirmation is honoured this run (Settings "reconfirm Full access"). */
function honourFull(computer: SessionComputerState | undefined, reconfirm: boolean, confirmedThisRun: boolean): SessionComputerState | undefined {
  if (!computer || computer.approval !== "full" || !reconfirm || confirmedThisRun) return computer;
  return { ...computer, approval: "ask", fullConfirmed: false };
}

export function resolveSession(input: ResolveInput): ResolvedSession {
  const { conv, live, globals } = input;
  const base = newChatFromGlobals(globals);
  const valid = (id: string) => !input.modelValid || input.modelValid(id);
  // The stored choice is kept (never rewritten here); the view runs a stand-in and names what is missing.
  const pick = (id: string | undefined): { model: string; modelUnavailable?: string } => {
    if (!id) return { model: valid(base.model) ? base.model : input.fallbackModel?.() || base.model };
    if (valid(id)) return { model: id };
    const model = valid(base.model) ? base.model : input.fallbackModel?.() || base.model;
    return model === id ? { model } : { model, modelUnavailable: id };
  };
  const reconfirm = input.reconfirm === true;
  if (input.forceUnstarted || !isStarted(conv, live)) {
    let computer = honourFull(base.computer, reconfirm, input.confirmedThisRun === true);
    let agentApproval = base.agentApproval;
    if (input.transient?.computerApproval === "full") computer = { ...computer, enabled: computer?.enabled, approval: "full", fullConfirmed: true };
    if (input.transient?.agentApproval) agentApproval = input.transient.agentApproval;
    return { ...base, started: false, legacy: false, fromDefaults: true, agentApproval, computer, ultracode: input.transient?.ultracode === true, ...pick(base.model) };
  }
  const composer = conv!.composer;
  if (composer) {
    return {
      started: true, legacy: false, fromDefaults: false, ...pick(composer.model), mode: composer.mode ?? base.mode,
      personaId: composer.personaId ?? conv!.personaId ?? base.personaId,
      agentApproval: composer.agentApproval ?? base.agentApproval,
      // A started session never adopts rules saved to the defaults later: its own rules, else the global ones.
      agentRules: composer.agentRules,
      computer: honourFull(mergeComputer(composer.computer, { ...(base.computer ?? seedComputer(globals)), custom: undefined }), reconfirm, input.confirmedThisRun === true),
      ultracode: composer.ultracode === true,
      teamIds: composer.teamIds ?? base.teamIds, modelOptions: composer.modelOptions ?? {},
    };
  }
  // Legacy: the last user turn tells what the chat was using; everything else follows the global settings.
  const lastUser = [...(conv!.turns ?? [])].reverse().find((turn) => turn.role === "user") as { model?: string; mode?: Mode } | undefined;
  const mode = lastUser?.mode && SESSION_MODES.includes(lastUser.mode) ? lastUser.mode : base.mode;
  return { started: true, legacy: true, fromDefaults: false, ...pick(lastUser?.model), mode, personaId: conv!.personaId ?? globals.activePersonaId, agentApproval: undefined, agentRules: undefined, computer: undefined, ultracode: false, teamIds: globals.activeTeamIds, modelOptions: {} };
}

/** All fields of a resolved session as a stored composer record (what the first edit / the first message writes). */
export function materialize(resolved: ResolvedSession, globals: SessionGlobals, startedAt?: number): SessionComposerState {
  const computer = resolved.computer ?? seedLegacyComputer(globals);
  const agentApproval = resolved.agentApproval ?? approvalPresetOf(globals.approvalPolicy);
  // A session that starts on Custom keeps the rules it started with (the Settings rules at that moment), like every other choice.
  const agentRules = resolved.agentRules ?? (agentApproval === "custom" ? agentRulesOf(globals.approvalPolicy) : undefined);
  return {
    // A choice that is only missing for now (provider down, account signed out) survives an unrelated edit.
    model: resolved.modelUnavailable ?? resolved.model, mode: resolved.mode, personaId: resolved.personaId,
    agentApproval,
    ...(agentRules ? { agentRules: structuredClone(agentRules) } : {}),
    computer: { enabled: computer.enabled === true, approval: computer.approval ?? "ask", ...(computer.approval === "full" && computer.fullConfirmed ? { fullConfirmed: true } : {}), ...(computer.custom ? { custom: structuredClone(computer.custom) } : {}) },
    ...(resolved.ultracode ? { ultracode: true } : {}),
    teamIds: [...resolved.teamIds],
    ...(Object.keys(resolved.modelOptions).length ? { modelOptions: structuredClone(resolved.modelOptions) } : {}),
    ...(startedAt ? { startedAt } : {}),
  };
}

function seedLegacyComputer(globals: SessionGlobals): SessionComputerState {
  return seedComputer(globals);
}

/** Computer settings of the session as `effectiveComputerUse` wants them (undefined = legacy, follow the globals). */
export function computerOf(resolved: ResolvedSession): SessionComputerState | undefined {
  return resolved.computer;
}

export interface PatchContext {
  resolved: ResolvedSession;
  globals: SessionGlobals;
  /** The desktop host exists (Computer use can ever run here). */
  hostAvailable: boolean;
  now: number;
  /** startedAt already stored on the session record, if any. */
  startedAt?: number;
  /** In-memory overrides currently applied to the unsent session. */
  transient?: SessionTransient;
  /** The session already has steps: its persona is locked. */
  personaLocked?: boolean;
  /** Persona ids that exist; a persona patch for another id is rejected. */
  knownPersona?: (id: string) => boolean;
}

export type PatchResult =
  | { ok: false; reason: string }
  | {
    ok: true;
    target: "settings";
    /** What the edit changes in Settings (the defaults for new chats). */
    write: NewChatWrite;
    transient?: SessionTransient;
    masterEnable?: boolean;
    /** Full access confirmed in this run for this unsent session (matters with "reconfirm"). */
    confirmedFull?: boolean;
  }
  | { ok: true; target: "session"; composer: SessionComposerState; masterEnable?: boolean; confirmedFull?: boolean };

/** Validates untrusted webview input into a patch. Unknown or invalid keys are dropped. */
export function sanitizePatch(raw: unknown): SessionSettingPatch {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const out: SessionSettingPatch = {};
  if (typeof v.model === "string" && v.model.length > 0 && v.model.length <= 512) out.model = v.model;
  if (typeof v.mode === "string" && (SESSION_MODES as readonly string[]).includes(v.mode)) out.mode = v.mode as Mode;
  if (typeof v.agentApproval === "string" && (AGENT_APPROVAL_PRESETS as readonly string[]).includes(v.agentApproval)) out.agentApproval = v.agentApproval as AgentApprovalPreset;
  if (typeof v.personaId === "string" && v.personaId.length > 0 && v.personaId.length <= 128) out.personaId = v.personaId;
  const rules = normalizeAgentRules(v.agentRules);
  if (rules) out.agentRules = rules;
  if (v.computerCustom && typeof v.computerCustom === "object" && !Array.isArray(v.computerCustom)) out.computerCustom = normalizeComputerCustom(v.computerCustom);
  if (v.agentRulesFollowGlobal === true && !rules) out.agentRulesFollowGlobal = true;
  if (v.computerCustomFollowGlobal === true && !out.computerCustom) out.computerCustomFollowGlobal = true;
  if (typeof v.computerEnabled === "boolean") out.computerEnabled = v.computerEnabled;
  if (typeof v.computerApproval === "string" && (SESSION_COMPUTER_APPROVALS as readonly string[]).includes(v.computerApproval)) out.computerApproval = v.computerApproval as SessionComputerApproval;
  if (typeof v.ultracodeEnabled === "boolean") out.ultracodeEnabled = v.ultracodeEnabled;
  if (v.computerFullConfirmed === true) out.computerFullConfirmed = true;
  if (v.computerMasterConfirmed === true) out.computerMasterConfirmed = true;
  if (Array.isArray(v.teamIds)) out.teamIds = v.teamIds.filter((id): id is string => typeof id === "string" && id.length <= 256).slice(0, 64);
  const mo = v.modelOptions as Record<string, unknown> | undefined;
  if (mo && typeof mo === "object" && typeof mo.modelId === "string" && mo.modelId.length <= 512 && mo.values && typeof mo.values === "object" && !Array.isArray(mo.values)) {
    const values = Object.fromEntries(Object.entries(mo.values as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= 128 && e[0].length <= 64).slice(0, 32));
    out.modelOptions = { modelId: mo.modelId, values };
  }
  return out;
}

/**
 * Decides where a composer edit goes and whether it is allowed (SPEC5.md 2 and 3). Pure: the caller performs the writes.
 *  - unstarted session: touched keys go to Settings (the defaults for new chats; Full access only with its confirmation, never with "reconfirm");
 *  - started session: the full resolved state plus the edit becomes the session's own record, Settings untouched.
 */
export function applyPatch(ctx: PatchContext, patchIn: SessionSettingPatch, opts: { reconfirm: boolean; master: boolean }): PatchResult {
  const patch = sanitizePatch(patchIn);
  const { resolved, globals } = ctx;
  const touched: Partial<SessionComposerState> = {};
  let transient: SessionTransient = { ...ctx.transient };
  let masterEnable = false;
  let confirmedFull = false;

  if (patch.personaId !== undefined) {
    if (ctx.knownPersona && !ctx.knownPersona(patch.personaId)) return { ok: false, reason: "Unknown persona." };
    // The persona is part of the conversation from its first step on; changing it later would contradict the earlier answers.
    if (ctx.personaLocked && patch.personaId !== resolved.personaId) return { ok: false, reason: "The persona is locked once the chat has started." };
    touched.personaId = patch.personaId;
  }
  if (patch.model !== undefined) touched.model = patch.model;
  if (patch.mode !== undefined) touched.mode = patch.mode;
  if (patch.teamIds !== undefined) touched.teamIds = patch.teamIds;
  // Saving agent rules from the Custom dialog implies the Custom preset.
  if (patch.agentRules) {
    touched.agentRules = normalizeAgentRules(patch.agentRules, resolved.agentRules ?? agentRulesOf(globals.approvalPolicy));
    touched.agentApproval = "custom";
  }
  const clearAgentRules = patch.agentRulesFollowGlobal === true;
  if (clearAgentRules) touched.agentApproval = "custom";
  if (patch.agentApproval !== undefined && !(patch.agentRules && patch.agentApproval !== "custom")) touched.agentApproval = patch.agentApproval;
  if (patch.modelOptions) touched.modelOptions = { [patch.modelOptions.modelId]: { ...(resolved.modelOptions[patch.modelOptions.modelId] ?? {}), ...patch.modelOptions.values } };

  const computerTouched: SessionComputerState = {};
  const currentComputer = resolved.computer ?? seedComputer(globals);
  if (patch.computerEnabled !== undefined) {
    if (patch.computerEnabled) {
      if (!ctx.hostAvailable) return { ok: false, reason: "Computer use is not available here." };
      if (!opts.master) {
        if (!patch.computerMasterConfirmed) return { ok: false, reason: "Turn on Computer use in Settings first." };
        masterEnable = true;
      }
    }
    computerTouched.enabled = patch.computerEnabled;
  }
  if (patch.computerCustom) {
    if (!ctx.hostAvailable) return { ok: false, reason: "Computer use is not available here." };
    computerTouched.custom = normalizeComputerCustom(patch.computerCustom, currentComputer.custom ?? customFromGlobal(globals.computerUse));
    computerTouched.approval = "custom";
  }
  const clearComputerCustom = patch.computerCustomFollowGlobal === true;
  if (clearComputerCustom) {
    if (!ctx.hostAvailable) return { ok: false, reason: "Computer use is not available here." };
    computerTouched.approval = "custom";
  }
  if (patch.computerApproval !== undefined && !(patch.computerCustom && patch.computerApproval !== "custom") && !clearComputerCustom) {
    if (patch.computerApproval === "full") {
      const alreadyConfirmed = currentComputer.approval === "full" ? currentComputer.fullConfirmed === true : currentComputer.fullConfirmed === true && !opts.reconfirm;
      if (!patch.computerFullConfirmed && !alreadyConfirmed) return { ok: false, reason: "Full access needs confirmation." };
      computerTouched.approval = "full";
      computerTouched.fullConfirmed = true;
      confirmedFull = true;
    } else {
      computerTouched.approval = patch.computerApproval;
    }
  }

  if (!resolved.started) {
    const write: NewChatWrite = {};
    if (touched.personaId !== undefined) write.personaId = touched.personaId;
    if (touched.model !== undefined) write.model = touched.model;
    if (touched.mode !== undefined) write.mode = touched.mode;
    if (touched.teamIds !== undefined) write.teamIds = touched.teamIds;
    if (touched.agentRules) write.agentRules = touched.agentRules;
    if (touched.modelOptions) write.modelOptions = Object.entries(touched.modelOptions).map(([modelId, values]) => ({ modelId, values }));
    if (patch.computerApproval !== undefined) delete transient.computerApproval;
    // Ultracode lasts for this unsent session only: it is carried into the composer by the first message, never written to the defaults.
    if (patch.ultracodeEnabled !== undefined) { if (patch.ultracodeEnabled) transient = { ...transient, ultracode: true }; else delete transient.ultracode; }
    if (touched.agentApproval !== undefined) {
      delete transient.agentApproval;
      // Agent Full access has no confirmation dialog, so it never becomes a default: it lasts for this unsent session only.
      if (touched.agentApproval === "allow") transient = { ...transient, agentApproval: "allow" };
      else if (touched.agentApproval === "custom") { if (!touched.agentRules) write.restoreCustomModes = true; }
      else write.approvalPreset = touched.agentApproval;
    }
    if (Object.keys(computerTouched).length) {
      const computer: NonNullable<NewChatWrite["computer"]> = {};
      if (computerTouched.enabled !== undefined) computer.enabled = computerTouched.enabled;
      if (computerTouched.custom) computer.custom = computerTouched.custom;
      else if (computerTouched.approval && computerTouched.approval !== "custom") {
        if (computerTouched.approval === "full" && opts.reconfirm) transient = { ...transient, computerApproval: "full" };
        else { computer.approval = computerTouched.approval; if (computerTouched.approval === "full") computer.acknowledgeFull = true; }
      }
      if (Object.keys(computer).length) write.computer = computer;
    }
    return { ok: true, target: "settings", write, transient, ...(masterEnable ? { masterEnable } : {}), ...(confirmedFull ? { confirmedFull } : {}) };
  }

  const composer = materialize(resolved, globals, ctx.startedAt ?? ctx.now);
  const next: SessionComposerState = { ...composer };
  if (touched.personaId !== undefined) next.personaId = touched.personaId;
  if (touched.agentRules) next.agentRules = touched.agentRules;
  else if (clearAgentRules) delete next.agentRules;
  if (touched.model !== undefined) next.model = touched.model;
  if (touched.mode !== undefined) next.mode = touched.mode;
  if (touched.teamIds !== undefined) next.teamIds = touched.teamIds;
  if (touched.agentApproval !== undefined) next.agentApproval = touched.agentApproval;
  if (touched.modelOptions) next.modelOptions = { ...(next.modelOptions ?? {}), ...touched.modelOptions };
  if (patch.ultracodeEnabled === true) next.ultracode = true;
  else if (patch.ultracodeEnabled === false) delete next.ultracode;
  if (Object.keys(computerTouched).length) {
    const merged = { ...next.computer, ...computerTouched };
    if (clearComputerCustom) delete merged.custom;
    if (merged.approval !== "full") delete merged.fullConfirmed;
    next.computer = merged;
  }
  return { ok: true, target: "session", composer: next, ...(masterEnable ? { masterEnable } : {}), ...(confirmedFull ? { confirmedFull } : {}) };
}

export interface ViewHost {
  available: boolean;
  reason?: ComputerUnavailableReason;
}

/** What the webview shows for a session. */
export function viewFor(resolved: ResolvedSession, globals: SessionGlobals, host: ViewHost, convId: string | undefined): SessionStateView {
  const session = resolved.computer;
  const eff = effectiveComputerUse(globals.computerUse, session);
  const masterEnabled = globals.computerUse.enabled === true;
  const enabled = session ? session.enabled === true : masterEnabled;
  const approval = eff.approval;
  const globalRules = agentRulesOf(globals.approvalPolicy);
  const globalCustom = customFromGlobal(globals.computerUse);
  return {
    convId,
    started: resolved.started,
    model: resolved.model,
    ...(resolved.modelUnavailable ? { modelUnavailable: resolved.modelUnavailable } : {}),
    mode: resolved.mode,
    personaId: resolved.personaId,
    agentApproval: resolved.agentApproval,
    agentRules: resolved.agentRules ?? globalRules,
    agentGlobalRules: globalRules,
    agentRulesCustomised: !!resolved.agentRules,
    approvalPolicy: buildApprovalPolicy(globals.approvalPolicy, resolved.agentApproval, approval, resolved.agentRules),
    teamIds: resolved.teamIds,
    ultracode: resolved.ultracode === true,
    ...(Object.keys(resolved.modelOptions).length ? { modelOptions: resolved.modelOptions } : {}),
    fromDefaults: resolved.fromDefaults,
    computer: {
      available: host.available,
      ...(host.reason ? { reason: host.reason } : {}),
      masterEnabled,
      enabled,
      ...(resolved.mode === "agent" || resolved.mode === "debug" ? {} : { modeBlocked: true }),
      effective: enabled && masterEnabled && host.available && (resolved.mode === "agent" || resolved.mode === "debug"),
      approval: session?.approval === "custom" ? "custom" : approval,
      custom: session?.custom ?? globalCustom,
      globalCustom,
      customised: !!session?.custom,
      fullConfirmed: approval === "full",
      reconfirmFullAccess: globals.computerUse.reconfirmFullAccess === true,
    },
  };
}

/** Applies a session's chosen option values over the global options. Only known keys; select values must be listed or, for the context budget, within the custom range. */
export function overlayModelOptions(options: ModelOption[], overlay: Record<string, string> | undefined): ModelOption[] {
  if (!overlay) return options;
  return options.map((option) => {
    const value = overlay[option.key];
    if (typeof value !== "string") return option;
    if (option.type === "toggle") return value === "true" || value === "false" ? { ...option, value } : option;
    return acceptsSelectValue(option, value) ? { ...option, value } : option;
  });
}
