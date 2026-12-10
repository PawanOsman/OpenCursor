/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure helpers for the per-session composer state the host sends (`sessionState`), SPEC5 section 5/6.3.
import type { SessionSettingPatch, SessionStateView } from "@opencursor/core/shared/sessionSettings";
import type { ModelDef } from "./types";

/**
 * Optimistic application of a user edit so the composer reacts before the host confirms. The host's next `sessionState`
 * is authoritative and replaces this guess. Edits the host would reject (computer Full access without its confirmation,
 * enabling while the master switch is off without the master confirmation) are left out here.
 */
export function applySessionPatch(view: SessionStateView, patch: SessionSettingPatch): SessionStateView {
  const next: SessionStateView = { ...view, computer: { ...view.computer } };
  if (patch.model !== undefined) next.model = patch.model;
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.agentApproval !== undefined) next.agentApproval = patch.agentApproval;
  if (patch.personaId !== undefined) next.personaId = patch.personaId;
  if (patch.agentRules) {
    next.agentRules = patch.agentRules;
    next.agentRulesCustomised = true;
    next.agentApproval = "custom";
  }
  if (patch.teamIds !== undefined) next.teamIds = patch.teamIds;
  if (patch.ultracodeEnabled !== undefined) next.ultracode = patch.ultracodeEnabled;
  if (patch.modelOptions) {
    next.modelOptions = { ...view.modelOptions, [patch.modelOptions.modelId]: { ...view.modelOptions?.[patch.modelOptions.modelId], ...patch.modelOptions.values } };
  }
  const c = next.computer;
  if (patch.computerEnabled !== undefined) {
    if (patch.computerEnabled && !c.masterEnabled && !patch.computerMasterConfirmed) { /* rejected by the host */ }
    else {
      c.enabled = patch.computerEnabled;
      if (patch.computerEnabled && patch.computerMasterConfirmed) c.masterEnabled = true;
    }
  }
  if (patch.computerCustom) {
    c.custom = patch.computerCustom;
    c.customised = true;
    c.approval = "custom";
  }
  if (patch.computerApproval === "custom") c.approval = "custom";
  else if (patch.computerApproval !== undefined) {
    if (patch.computerApproval !== "full" || patch.computerFullConfirmed || c.fullConfirmed) {
      c.approval = patch.computerApproval;
      if (patch.computerApproval === "full") c.fullConfirmed = true;
    }
  }
  if (patch.mode !== undefined) { if (patch.mode === "agent" || patch.mode === "debug") delete c.modeBlocked; else c.modeBlocked = true; }
  c.effective = c.enabled && c.masterEnabled && c.available && !c.modeBlocked;
  return next;
}

/** Global model list with this session's option values laid over it (values of known option keys only). */
export function overlayModelList(list: ModelDef[], overlay?: SessionStateView["modelOptions"]): ModelDef[] {
  if (!overlay) return list;
  return list.map((model) => {
    const values = overlay[model.id];
    if (!values) return model;
    return { ...model, options: model.options.map((option) => (option.key in values ? { ...option, value: values[option.key] } : option)) };
  });
}

/** Tooltip/reason text for a computer-use chip that cannot run. */
export function computerBlockedReason(computer: SessionStateView["computer"]): string | undefined {
  if (!computer.available) {
    switch (computer.reason) {
      case "container": return "Not available in container mode";
      case "elevated": return "Not available while OpenCursor runs as administrator";
      case "platform": return "Not supported on this operating system";
      case "host-unavailable": return "The desktop control helper is not available";
      default: return "Computer use is not available here";
    }
  }
  if (!computer.masterEnabled) return "Turned off in Settings > Computer use";
  if (computer.modeBlocked) return "Computer use only works in Agent mode";
  return undefined;
}
