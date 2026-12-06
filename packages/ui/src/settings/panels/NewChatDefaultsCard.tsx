/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "Defaults for new chats": the Settings values a new, unsent chat shows. A change made in the composer of an unsent chat is
// written here by the host, and a change made here shows in the next new chat (and in the open unsent composer). There is no
// separate hidden copy. A chat keeps its own choices once its first message is sent.
import * as React from "react";
import { Select } from "../../shared/Select";
import { ModelSelect } from "../../shared/ModelSelect";
import { ControlLabelContext, Toggle } from "./Toggle";
import type { ApprovalMode, ApprovalPolicy, FeatureConfig, ModelDef, Persona } from "../features";

const NON_COMPUTER = ["shell", "edits", "delete", "mcp", "web", "outside"] as const;
const MODES: { id: string; label: string }[] = [
  { id: "agent", label: "Agent" }, { id: "ask", label: "Ask" }, { id: "plan", label: "Plan" },
  { id: "multitask", label: "Multitask" }, { id: "project", label: "Project" }, { id: "debug", label: "Debug" },
];

type Preset = "ask" | "review" | "allow" | "custom";

/** Preset the six agent action rules correspond to: one mode for all and no allow/deny patterns; anything else is Custom. */
export function approvalPresetOf(policy: ApprovalPolicy | undefined): Preset {
  const rules = NON_COMPUTER.map((type) => policy?.[type]);
  if (rules.some((rule) => !rule || rule.allowlist.length || rule.denylist.length)) return "custom";
  const mode = rules[0]!.mode;
  return (mode === "ask" || mode === "review" || mode === "allow") && rules.every((rule) => rule!.mode === mode) ? mode : "custom";
}

/** The Settings write of picking Ask / Approve for me: every agent action gets the mode, patterns stay; a mixed policy is remembered for Custom. */
export function approvalPresetPatch(features: FeatureConfig, preset: "ask" | "review"): Partial<FeatureConfig> {
  const policy = features.approvalPolicy;
  const modes = NON_COMPUTER.map((type) => policy[type].mode);
  const next = { ...policy } as ApprovalPolicy;
  for (const type of NON_COMPUTER) next[type] = { ...policy[type], mode: preset };
  const patch: Partial<FeatureConfig> = { approvalPolicy: next };
  if (!modes.every((mode) => mode === modes[0])) {
    patch.newChat = { mode: "agent", ...(features.newChat ?? {}), customModes: Object.fromEntries(NON_COMPUTER.map((type) => [type, policy[type].mode as ApprovalMode])) };
  }
  return patch;
}

export interface NewChatDefaultsCardProps {
  features: FeatureConfig;
  setFeatures(patch: Partial<FeatureConfig>): void;
  /** The default model (settings.model) and the model list the picker offers. */
  model: string;
  models: ModelDef[];
  onModel(id: string): void;
  builtinPersonas: Persona[];
  /** Desktop only: the Computer use row. */
  computer: boolean;
  onOpenSection(section: "behavior" | "computer" | "subagents" | "models" | "personas"): void;
}

function Row({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <div className="row-text"><div className="row-title">{title}</div><div className="row-desc">{desc}</div></div>
      <ControlLabelContext.Provider value={title}><div className="row-control">{children}</div></ControlLabelContext.Provider>
    </div>
  );
}

export function NewChatDefaultsCard({ features, setFeatures, model, models, onModel, builtinPersonas, computer, onOpenSection }: NewChatDefaultsCardProps) {
  const newChat = features.newChat ?? { mode: "agent" };
  const preset = approvalPresetOf(features.approvalPolicy);
  const hidden = new Set(features.hiddenPersonaIds ?? []);
  const personas = [...builtinPersonas, ...features.customPersonas].filter((persona) => !hidden.has(persona.id) || persona.id === features.activePersonaId);
  const cu = features.computerUse;
  const computerOn = newChat.computerEnabled ?? cu.enabled === true;
  const teams = features.activeTeamIds?.length ?? 0;
  return (
    <section className="new-chat-defaults" aria-labelledby="new-chat-defaults-title">
      <div className="section-label" id="new-chat-defaults-title">Defaults for new chats</div>
      <p className="panel-hint">Changes you make in the composer of a new chat are saved here. A chat keeps its own choices once you send its first message.</p>
      <div className="settings-group">
        <Row title="Default model" desc="The model a new chat starts with.">
          <ModelSelect models={models} value={model} onChange={onModel} style={{ maxWidth: 260 }} />
        </Row>
        <Row title="Default mode" desc="The mode a new chat starts in.">
          <Select aria-label="Default mode" value={newChat.mode} onChange={(event) => setFeatures({ newChat: { ...newChat, mode: event.target.value } })}>
            {MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
          </Select>
        </Row>
        <Row title="Default persona" desc="The persona (system prompt preset) of a new chat. Manage personas on their own page.">
          <Select aria-label="Default persona" value={features.activePersonaId} onChange={(event) => setFeatures({ activePersonaId: event.target.value })}>
            {personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}
          </Select>
          <button className="btn-secondary" onClick={() => onOpenSection("personas")}>Personas</button>
        </Row>
        <Row title="Default approval" desc="How a new chat treats shell commands, edits, deletes, MCP, web and outside-workspace access. Full access is only set deliberately on the Behavior page.">
          <Select aria-label="Default approval" value={preset} onChange={(event) => {
            const next = event.target.value as Preset;
            if (next === "ask" || next === "review") setFeatures(approvalPresetPatch(features, next));
            else if (next === "custom") onOpenSection("behavior");
          }}>
            <option value="ask">Ask for approval</option>
            <option value="review">Approve for me</option>
            {preset === "allow" && <option value="allow" disabled>Full access (set on the Behavior page)</option>}
            <option value="custom" disabled={preset === "custom"}>{preset === "custom" ? "Custom (edit on the Behavior page)" : "Custom rules…"}</option>
          </Select>
          <button className="btn-secondary" onClick={() => onOpenSection("behavior")}>Edit rules</button>
        </Row>
        {computer && (
          <Row title="Computer use for new chats" desc={cu.enabled ? "New chats start with the Computer tool on. Each chat can still switch it off from the composer." : "Computer use is switched off in Settings, so it cannot be turned on for new chats yet."}>
            <Toggle checked={computerOn && cu.enabled === true} disabled={cu.enabled !== true} onChange={(value) => setFeatures({ newChat: { ...newChat, computerEnabled: value } })} />
            <button className="btn-secondary" onClick={() => onOpenSection("computer")}>Computer use settings</button>
          </Row>
        )}
        <Row title="Project teams" desc={teams ? `${teams} team${teams === 1 ? "" : "s"} selected for Project mode in new chats.` : "No team selected for Project mode in new chats."}>
          <button className="btn-secondary" onClick={() => onOpenSection("subagents")}>Subagents &amp; Teams</button>
        </Row>
        <Row title="Model options" desc="Reasoning effort, thinking, context and speed come from the model options of the Models page.">
          <button className="btn-secondary" onClick={() => onOpenSection("models")}>Models</button>
        </Row>
      </div>
    </section>
  );
}
