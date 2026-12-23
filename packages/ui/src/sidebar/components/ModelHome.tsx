/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The model picker's first view: the model in use and its settings, a few rows tall. Choosing another model is one row
// away ("Change model"), so changing the reasoning effort or the context size never means scrolling the model list.
import * as React from "react";
import { Icon, type IconName } from "../../shared/icons";
import { contextInRange, parseTypedContext, type CustomContextRange } from "@opencursor/core/shared/contextBudget";
import { readStored, writeStored } from "../desktop/storage";
import type { ModelDef, ModelOption } from "../types";

/** Friendly labels for option values (reasoning effort tiers etc.). */
export const VALUE_LABELS: Record<string, string> = {
  default: "Default",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  standard: "Standard",
  fast: "Fast",
};

/** "1m" → "1M", "128k" → "128K"; anything else through VALUE_LABELS. */
export function valueLabel(option: Pick<ModelOption, "key">, value: string): string {
  if (option.key === "max_context" && /^[\d.]+\s*[km]?$/i.test(value.trim())) {
    // A typed size is stored as a token count: round ones read like the presets ("350000" as 350K).
    const tokens = /^\d+$/.test(value.trim()) ? Number(value.trim()) : 0;
    if (tokens >= 1000 && tokens % 1000 === 0) return tokens % 1_000_000 === 0 ? `${tokens / 1_000_000}M` : `${tokens / 1000}K`;
    return value.trim().toUpperCase();
  }
  return VALUE_LABELS[value] ?? value;
}

/** Short summary of a model's options, e.g. "Low · Thinking". */
export function optionSummary(opts: ModelOption[]): string {
  const parts: string[] = [];
  for (const o of opts) {
    if (o.key === "thinking") {
      // Adaptive-only models: "adaptive" IS thinking, so label it "Thinking".
      const adaptiveOnly = !(o.values || []).includes("enabled");
      if (o.value && o.value !== "disabled") parts.push(o.value === "adaptive" && !adaptiveOnly ? "Adaptive" : "Thinking");
    } else if (o.key === "speed") {
      if (o.value === "fast") parts.push("Fast");
    } else if (o.type === "toggle") {
      if (o.value === "true") parts.push(o.label);
    } else if (o.value && o.value !== "default") {
      parts.push(valueLabel(o, o.value));
    }
  }
  return parts.join(" · ");
}

function activate(event: React.KeyboardEvent<HTMLElement>, run: () => void) {
  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  event.stopPropagation();
  run();
}

// ---- Recently used models ----

const RECENT_KEY = "recentModels";
const RECENT_MAX = 6;
const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

export function recentModelIds(): string[] {
  return readStored<string[]>(RECENT_KEY, [], isIdList).slice(0, RECENT_MAX);
}

/** Put a model first in the recent list (called when it is picked). */
export function rememberModel(id: string): void {
  if (!id || id === "auto") return;
  writeStored(RECENT_KEY, [id, ...recentModelIds().filter(item => item !== id)].slice(0, RECENT_MAX));
}

/** The models to offer for a one-click switch: recently used, still offered, not the current one. */
export function recentModels(list: ModelDef[], selected: string, limit = 3): ModelDef[] {
  const byId = new Map(list.map(model => [model.id, model]));
  return recentModelIds().filter(id => id !== selected).map(id => byId.get(id)).filter((model): model is ModelDef => !!model).slice(0, limit);
}

// ---- Search ----

/**
 * Every word of the query must appear in the model's name or provider ("opus gateway" finds Opus on a provider named
 * Gateway), or the query as typed must appear in its id.
 */
export function matchesModelQuery(model: ModelDef, query: string): boolean {
  const typed = query.trim().toLowerCase();
  if (!typed) return true;
  if (model.id.toLowerCase().includes(typed)) return true;
  const text = `${model.name} ${model.providerName ?? ""}`.toLowerCase();
  return typed.split(/\s+/).every(word => text.includes(word));
}

// ---- Rows ----

const OPTION_ICON: Record<string, IconName> = { reasoning_effort: "brain", effort: "brain", thinking: "brain", max_context: "ruler", speed: "play" };
const OPTION_LABEL: Record<string, string> = { max_context: "Context size" };
const optionLabel = (option: ModelOption) => OPTION_LABEL[option.key] ?? option.label;

/**
 * A context size typed by hand ("350k", "1.5m", "262,144"), as the value to save: the preset of that size when there is
 * one, else the token count. Undefined when it is not a size or falls outside the range the model accepts.
 */
export function customContextValue(text: string, range: CustomContextRange, presets: string[] = []): string | undefined {
  const tokens = parseTypedContext(text);
  if (!contextInRange(tokens, range)) return undefined;
  return presets.find(value => parseTypedContext(value) === tokens) ?? String(tokens);
}

const contextRangeHint = ({ min, max }: CustomContextRange) => max === undefined ? `Enter at least ${min.toLocaleString("en-US")} tokens.` : `Enter ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")} tokens.`;

function Switch({ label, on, sub, onToggle }: { label: string; on: boolean; sub?: boolean; onToggle: () => void }) {
  return (
    <div className={"mh-row mh-switch-row" + (sub ? " sub" : "")} role="switch" tabIndex={0} aria-checked={on} aria-label={label} onKeyDown={event => activate(event, onToggle)} onClick={onToggle}>
      {!sub && <Icon name="brain" className="mh-row-icon" />}
      <span className="mh-row-label">{label}</span>
      <span className={"mo-switch" + (on ? " on" : "")}><span className="mo-knob" /></span>
    </div>
  );
}

function ThinkingRows({ option, onChange }: { option: ModelOption; onChange: (value: string) => void }) {
  const values = option.values || ["disabled", "adaptive", "enabled"];
  const hasAdaptive = values.includes("adaptive"), hasEnabled = values.includes("enabled");
  const on = !!option.value && option.value !== "disabled";
  // A model that always thinks has nothing to switch: say so instead of leaving the row out.
  if (!values.includes("disabled")) {
    return (
      <div className="mh-row mh-fixed" role="note" aria-label="Thinking: always on" title="This model always thinks; it cannot be turned off. Reasoning effort controls how much.">
        <Icon name="brain" className="mh-row-icon" />
        <span className="mh-row-label">Thinking</span>
        <span className="mh-row-value">Always on</span>
      </div>
    );
  }
  return (
    <>
      <Switch label="Thinking" on={on} onToggle={() => onChange(on ? "disabled" : hasAdaptive ? "adaptive" : "enabled")} />
      {on && hasAdaptive && hasEnabled && <Switch sub label="Adaptive" on={option.value === "adaptive"} onToggle={() => onChange(option.value === "adaptive" ? "enabled" : "adaptive")} />}
    </>
  );
}

function SelectRow({ option, expanded, onExpand, onChange }: { option: ModelOption; expanded: boolean; onExpand: (open: boolean) => void; onChange: (value: string) => void }) {
  const label = optionLabel(option);
  // A size typed earlier is not one of the presets: list it too, so the current value is always among the choices.
  const values = option.custom && option.value && !option.values?.includes(option.value) ? [...(option.values || []), option.value] : option.values || [];
  const panelId = React.useId();
  const hintId = React.useId();
  const [custom, setCustom] = React.useState("");
  const parsed = option.custom ? customContextValue(custom, option.custom, option.values) : undefined;
  const invalid = !!custom.trim() && !parsed;
  const choose = (value: string) => { onChange(value); };
  return (
    <div className={"mh-option" + (expanded ? " open" : "")}>
      <div className="mh-row" role="button" tabIndex={0} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} aria-label={`${label}: ${valueLabel(option, option.value)}`}
        onKeyDown={event => activate(event, () => onExpand(!expanded))} onClick={() => onExpand(!expanded)}>
        <Icon name={OPTION_ICON[option.key] ?? "settings"} className="mh-row-icon" />
        <span className="mh-row-label">{label}</span>
        <span className="mh-row-value">{valueLabel(option, option.value)}</span>
        <Icon name="chevD" className="mh-row-chev" />
      </div>
      {expanded && (
        <div id={panelId} className="mh-panel">
          {option.description && <p className="mh-description">{option.description}</p>}
          <div className="mh-chips" role="radiogroup" aria-label={label}>
            {values.map(value => (
              <button key={value} type="button" role="radio" aria-checked={value === option.value} className={"mh-chip" + (value === option.value ? " active" : "")} onClick={() => choose(value)}>
                {valueLabel(option, value)}
              </button>
            ))}
          </div>
          {option.custom && (
            <form className="mh-custom" noValidate onSubmit={event => { event.preventDefault(); event.stopPropagation(); if (parsed) { choose(parsed); setCustom(""); } }}>
              <input value={custom} placeholder="Custom, e.g. 350k" aria-label="Custom context size" autoComplete="off" spellCheck={false} aria-invalid={invalid || undefined} aria-describedby={invalid ? hintId : undefined} onChange={event => setCustom(event.target.value)} onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }} />
              <button type="submit" className="mh-custom-set" disabled={!parsed}>Set</button>
              {invalid && option.custom && <p id={hintId} className="mh-custom-error" role="alert">{contextRangeHint(option.custom)}</p>}
            </form>
          )}
        </div>
      )}
    </div>
  );
}

export function ModelHome({ model, recents, onChangeModel, onPick, onSave, onReset, onManage }: {
  model: ModelDef;
  recents: ModelDef[];
  onChangeModel: () => void;
  onPick: (id: string) => void;
  onSave: (options: ModelOption[]) => void;
  onReset: () => void;
  onManage: () => void;
}) {
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<"reset" | "copy" | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const flash = (what: "reset" | "copy") => { setDone(what); clearTimeout(timer.current); timer.current = setTimeout(() => setDone(null), 1000); };
  const set = (index: number, value: string) => onSave(model.options.map((option, at) => (at === index ? { ...option, value } : option)));
  const realId = model.id.includes("::") ? model.id.slice(model.id.lastIndexOf("::") + 2) : model.id;
  const copyId = () => { void navigator.clipboard?.writeText(realId).then(() => flash("copy"), () => undefined); };
  return (
    <div className="model-picker-view model-home">
      <div className="mh-head">
        <div className="mh-title">
          <span className="mh-name" title={model.name}>{model.name}</span>
          <span className="mh-sub" title={realId}>{[model.providerName, realId !== model.name ? realId : ""].filter(Boolean).join(" · ")}</span>
        </div>
        <button type="button" className={"mp-reset" + (done === "copy" ? " ok" : "")} title="Copy model id" aria-label="Copy model id" onClick={copyId}><Icon name={done === "copy" ? "check" : "copy"} /></button>
        <button type="button" className={"mp-reset" + (done === "reset" ? " ok" : "")} title="Reset this model's options" aria-label={`Reset ${model.name} options`} onClick={() => { onReset(); flash("reset"); }}><Icon name={done === "reset" ? "check" : "reset"} /></button>
      </div>
      <div className="mp-body mh-body">
        {model.options.map((option, index) =>
          option.key === "thinking" ? <ThinkingRows key={option.key} option={option} onChange={value => set(index, value)} />
            : option.type === "toggle" ? <Switch key={option.key} label={option.label} on={option.value === "true"} onToggle={() => set(index, option.value === "true" ? "false" : "true")} />
              : <SelectRow key={option.key} option={option} expanded={expanded === option.key} onExpand={open => setExpanded(open ? option.key : null)} onChange={value => set(index, value)} />
        )}
        <div className="mh-sep" role="separator" />
        <div className="mh-row mp-change" role="button" tabIndex={0} aria-label="Change model" onKeyDown={event => activate(event, onChangeModel)} onClick={onChangeModel}>
          <Icon name="model" className="mh-row-icon" />
          <span className="mh-row-label">Change model</span>
          <Icon name="chevR" className="mh-row-chev" />
        </div>
        {recents.length > 0 && (
          <div className="mh-recents" role="group" aria-label="Recent models">
            <Icon name="history" className="mh-row-icon" />
            {recents.map(recent => (
              <button key={recent.id} type="button" className="mh-chip" title={`Switch to ${recent.name}${recent.providerName ? ` (${recent.providerName})` : ""}`} onClick={() => onPick(recent.id)}>{recent.name}</button>
            ))}
          </div>
        )}
        <div className="mh-row mh-manage" role="button" tabIndex={0} onKeyDown={event => activate(event, onManage)} onClick={onManage}>
          <Icon name="settings" className="mh-row-icon" />
          <span className="mh-row-label">Manage models</span>
        </div>
      </div>
    </div>
  );
}
