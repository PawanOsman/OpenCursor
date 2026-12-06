/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The Computer-use rules editor: every per-action Allow / Ask / Deny permission, the app lists, the safety toggles and the
// limits, laid out by the catalogue. Shared by Settings > Computer use (the global configuration) and the composer's per-session
// "Custom" dialog (the session's own rules), so both screens render the same rows from the same catalogue.
import * as React from "react";
import { Select } from "../Select";
import { Icon } from "../icons";
import { DisplayScopeRow } from "./DisplayScopeRow";
import { ControlLabelContext, Toggle } from "../../settings/panels/Toggle";
import {
  COMPUTER_AUTO_SCREENSHOT_SPEC,
  COMPUTER_FIXED_POLICIES,
  COMPUTER_LIST_SPECS,
  COMPUTER_NUMBER_SPECS,
  COMPUTER_POINTER_MOTION_SPEC,
  COMPUTER_SECTIONS,
  COMPUTER_TOGGLE_SPECS,
  type ComputerChoiceSpec,
  type ComputerListSpec,
  type ComputerNumberSpec,
  type ComputerPermissionSpec,
  type ComputerSectionId,
  type ComputerToggleSpec,
} from "@opencursor/core/agent/computer/catalog";
import { COMPUTER_LIMITS, DEFAULT_COMPUTER_USE, type ComputerAction, type ComputerDisplayInfo, type ComputerPermission, type ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import { addPatterns, clampNumeric, isDefaultBlockedList, numberSpec, numericRange, permissionGroups, PERMISSION_OPTIONS, unlimitedChange, type NumericKey } from "../../settings/panels/computerModel";

export function Group({ children, disabled, label }: { children: React.ReactNode; disabled?: boolean; label?: string }) {
  return <div className={"settings-group" + (disabled ? " computer-dim" : "")} role="group" aria-label={label} aria-disabled={disabled || undefined}>{children}</div>;
}

export function Row({ title, desc, stacked, bypassed, children }: { title: string; desc: React.ReactNode; stacked?: boolean; bypassed?: boolean; children: React.ReactNode }) {
  return (
    <div className={"row" + (stacked ? " stacked" : "") + (bypassed ? " computer-bypassed" : "")}>
      <div className="row-text">
        <div className="row-title">{title}{bypassed && <span className="computer-bypass-tag">Bypassed by Full access</span>}</div>
        <div className="row-desc">{desc}</div>
      </div>
      <ControlLabelContext.Provider value={title}>
        {stacked ? children : <div className="row-control">{children}</div>}
      </ControlLabelContext.Provider>
    </div>
  );
}

/**
 * Numeric input that commits (and clamps into the allowed range) on blur or Enter. A limit that can be switched off also shows an
 * "Unlimited" switch: on commits 0 (and disables the input), off restores the last finite value (else the default). Typing 0 never
 * means Unlimited by accident: it clamps to the minimum.
 */
export function NumberField({ field, label, value, disabled, onCommit }: {
  field: NumericKey; label: string; value: number; disabled?: boolean; onCommit: (value: number) => void;
}) {
  const spec = numberSpec(field);
  const unlimited = spec.unlimited;
  const isUnlimited = !!unlimited && value === 0;
  const [text, setText] = React.useState(isUnlimited ? "" : String(value));
  const lastFinite = React.useRef(value > 0 ? value : spec.default);
  React.useEffect(() => {
    if (value > 0) lastFinite.current = value;
    setText(unlimited && value === 0 ? "" : String(value));
  }, [value, unlimited]);
  const [min, max] = numericRange(field);
  const commit = () => {
    if (isUnlimited) return;
    const next = clampNumeric(field, text, value);
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <>
      <input
        type="number"
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={text}
        placeholder={isUnlimited ? "\u221e" : undefined}
        disabled={disabled || isUnlimited}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }}
      />
      {unlimited && (
        <label className="computer-unlimited" title={unlimited.hint}>
          <Toggle checked={isUnlimited} disabled={disabled} label={`${label} ${unlimited.label.toLowerCase()}`} onChange={(on) => onCommit(unlimitedChange(field, on, lastFinite.current))} />
          <span>{unlimited.label}</span>
        </label>
      )}
    </>
  );
}

/** A small fixed set of options (automatic screenshots, pointer motion). */
function ChoiceRow<K extends "autoScreenshot" | "pointerMotion">({ spec, value, disabled, onChange }: {
  spec: ComputerChoiceSpec<K>; value: ComputerUseConfig[K]; disabled?: boolean; onChange: (value: ComputerUseConfig[K]) => void;
}) {
  const current = spec.options.find((option) => option.value === value) ?? spec.options[0];
  return (
    <Row title={spec.label} desc={<>{spec.description} {current.description}</>}>
      <Select aria-label={spec.label} value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value as ComputerUseConfig[K])}>
        {spec.options.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
      </Select>
    </Row>
  );
}

/** Chip list editor for app patterns (comma or newline separated input). */
export function AppListEditor({ label, values, hint, disabled, onChange, action }: {
  label: string; values: string[]; hint: string; disabled?: boolean; onChange: (values: string[]) => void; action?: React.ReactNode;
}) {
  const [draft, setDraft] = React.useState("");
  const add = () => {
    if (draft.trim()) onChange(addPatterns(values, draft));
    setDraft("");
  };
  const full = values.length >= COMPUTER_LIMITS.listEntries;
  return (
    <div className="fc-field computer-list" role="group" aria-label={label}>
      {action && <div className="fc-field-head" style={{ justifyContent: "flex-end" }}>{action}</div>}
      {values.length > 0 ? (
        <div className="pattern-chips">
          {values.map((value) => (
            <span key={value} className="pattern-chip">
              <code>{value}</code>
              <button type="button" className="icon-btn" title={`Remove ${value}`} aria-label={`Remove ${value} from ${label}`} disabled={disabled} onClick={() => onChange(values.filter((item) => item !== value))}>
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <div className="fc-help">No entries.</div>
      )}
      <div className="fc-inline-row">
        <input
          type="text"
          aria-label={`Add to ${label}`}
          value={draft}
          placeholder={hint}
          disabled={disabled || full}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
        />
        <button type="button" className="btn-ghost sm" disabled={disabled || full || !draft.trim()} onClick={add}>Add</button>
      </div>
    </div>
  );
}

export interface ComputerRulesEditorProps {
  cfg: ComputerUseConfig;
  /** Merges a change into the configuration being edited. */
  patch: (change: Partial<ComputerUseConfig>) => void;
  /** Controls disabled (Settings master switch off). */
  off?: boolean;
  /** Full access is active: the rows it bypasses are marked. */
  full?: boolean;
  /** Show only these configuration keys (the per-session editor); default = everything. A section with no row left is skipped. */
  keys?: ReadonlySet<keyof ComputerUseConfig>;
  /** Rows that exist in one section only (screenshot folder, emergency shortcut in Settings). */
  extras?: (section: ComputerSectionId) => React.ReactNode;
  /** Detected displays for the display-scope row (empty until the host answers). */
  displays?: ComputerDisplayInfo[];
  /** Flash a display's number on screen (Settings only; absent: no Identify button). */
  onIdentify?: (id: string) => void;
  /** Render only these sections, in catalogue order (Settings shows them a tab at a time); default = every section. */
  sections?: readonly ComputerSectionId[];
}

export function ComputerRulesEditor({ cfg, patch, off = false, full = false, keys, extras, displays = [], onIdentify, sections }: ComputerRulesEditorProps) {
  const shown = (key: keyof ComputerUseConfig) => !keys || keys.has(key);
  const setPermission = (id: ComputerAction, value: ComputerPermission) => patch({ permissions: { ...cfg.permissions, [id]: value } });
  /** One decision for a whole sub-group ("Mouse", "Keyboard"), written as a single change. */
  const setGroup = (specs: readonly ComputerPermissionSpec[], value: ComputerPermission) =>
    patch({ permissions: { ...cfg.permissions, ...Object.fromEntries(specs.map((spec) => [spec.id, value])) } });

  const renderPermission = (spec: ComputerPermissionSpec) => {
    const value = cfg.permissions[spec.id] ?? spec.default;
    return (
      <Row key={spec.id} title={spec.label} bypassed={full} desc={<>{spec.description} <span className={"computer-risk-tag " + spec.risk}>{spec.risk} risk</span></>}>
        <span className={"computer-perm " + value}>
          <Select aria-label={`${spec.label} permission`} value={value} disabled={off} onChange={(event) => setPermission(spec.id, event.target.value as ComputerPermission)}>
            {PERMISSION_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </Select>
        </span>
      </Row>
    );
  };

  const renderToggle = (spec: ComputerToggleSpec) => {
    const value = cfg[spec.key] as boolean;
    const weak = value !== spec.safe && spec.key !== "reconfirmFullAccess";
    return (
      <Row key={spec.key} title={spec.label} bypassed={full && spec.bypassedByFull} desc={<>{spec.description}{weak && spec.section !== "capture" && <> <span className="computer-pill warn">not recommended</span></>}</>}>
        <Toggle checked={value} disabled={off || (spec.key === "saveScreenshots" && !cfg.screenshotFolder)} onChange={(next) => patch({ [spec.key]: next } as Partial<ComputerUseConfig>)} />
      </Row>
    );
  };

  const renderNumber = (spec: ComputerNumberSpec) => {
    const value = cfg[spec.key] as number;
    const unlimited = spec.unlimited && value === 0;
    return (
      <Row key={spec.key} title={spec.label} bypassed={full && spec.bypassedByFull}
        desc={<>{`${spec.description} (${spec.min} to ${spec.max} ${spec.unit}${spec.unlimited ? `, or ${spec.unlimited.label}` : ""})`}{unlimited && <> <span className="computer-pill warn">{spec.unlimited!.label.toLowerCase()}</span></>}</>}>
        <NumberField field={spec.key} label={spec.label} value={value} disabled={off} onCommit={(next) => patch({ [spec.key]: next } as Partial<ComputerUseConfig>)} />
        <span className="computer-unit">{spec.unit}</span>
      </Row>
    );
  };

  const renderList = (spec: ComputerListSpec) => {
    const values = cfg[spec.key];
    const isBlocked = spec.key === "blockedApps";
    return (
      <Row key={spec.key} stacked title={spec.label} bypassed={full && spec.bypassedByFull} desc={spec.description}>
        <AppListEditor
          label={spec.label}
          values={values}
          hint={isBlocked ? "keepass, title:*vault*" : spec.key === "allowedApps" ? "notepad.exe, title:*Invoice*" : "spotify, title:*Bank*"}
          disabled={off}
          onChange={(next) => patch({ [spec.key]: next } as Partial<ComputerUseConfig>)}
          action={isBlocked ? <button type="button" className="btn-ghost sm" disabled={off || isDefaultBlockedList(values)} onClick={() => patch({ blockedApps: [...DEFAULT_COMPUTER_USE.blockedApps] })}>Restore defaults</button> : undefined}
        />
      </Row>
    );
  };

  return (
    <>
      {COMPUTER_SECTIONS.filter((section) => !sections || sections.includes(section.id)).map((section) => {
        const groups = shown("permissions") ? permissionGroups(section.id) : [];
        const lists = COMPUTER_LIST_SPECS.filter((spec) => spec.section === section.id && shown(spec.key));
        const toggles = COMPUTER_TOGGLE_SPECS.filter((spec) => spec.section === section.id && shown(spec.key));
        const numbers = COMPUTER_NUMBER_SPECS.filter((spec) => spec.section === section.id && shown(spec.key));
        const extra = extras?.(section.id) ?? null;
        const fixed = section.id === "safety";
        const scope = section.id === "capture" && shown("displayScope");
        const choices = section.id === "capture" ? [shown("autoScreenshot") && COMPUTER_AUTO_SCREENSHOT_SPEC, shown("pointerMotion") && COMPUTER_POINTER_MOTION_SPEC].filter(Boolean) : [];
        if (keys && !groups.length && !lists.length && !toggles.length && !numbers.length && !extra && !fixed && !scope && !choices.length) return null;
        return (
          <React.Fragment key={section.id}>
            <div className="section-label">{section.label}</div>
            <div className="computer-section-desc">{section.description}</div>
            <Group disabled={off} label={section.label}>
              {groups.map((group) => (
                <React.Fragment key={group.group}>
                  <div className="computer-subhead">
                    <span>{group.group}</span>
                    {group.specs.length > 1 && (() => {
                      const values = new Set(group.specs.map((spec) => cfg.permissions[spec.id] ?? spec.default));
                      const common = values.size === 1 ? [...values][0] : "";
                      return (
                        <span className="computer-set-all">
                          <Select aria-label={`Set all ${group.group} actions`} value={common} disabled={off} onChange={(event) => { if (event.target.value) setGroup(group.specs, event.target.value as ComputerPermission); }}>
                            {!common && <option value="" disabled>Mixed</option>}
                            {PERMISSION_OPTIONS.map((option) => <option key={option.id} value={option.id}>{`${option.label} all`}</option>)}
                          </Select>
                        </span>
                      );
                    })()}
                  </div>
                  {group.specs.map(renderPermission)}
                </React.Fragment>
              ))}
              {lists.map(renderList)}
              {scope && (
                <DisplayScopeRow
                  value={{ displayScope: cfg.displayScope, displays: cfg.displays }}
                  displays={displays}
                  disabled={off}
                  onChange={(next) => patch({ displayScope: next.displayScope, displays: next.displays, display: next.displayScope === "custom" ? next.displays[0] ?? "" : "" })}
                  onIdentify={onIdentify}
                />
              )}
              {extra}
              {toggles.map(renderToggle)}
              {choices.includes(COMPUTER_AUTO_SCREENSHOT_SPEC) && <ChoiceRow spec={COMPUTER_AUTO_SCREENSHOT_SPEC} value={cfg.autoScreenshot} disabled={off} onChange={(next) => patch({ autoScreenshot: next, screenshotAfterAction: next !== "off" })} />}
              {choices.includes(COMPUTER_POINTER_MOTION_SPEC) && <ChoiceRow spec={COMPUTER_POINTER_MOTION_SPEC} value={cfg.pointerMotion} disabled={off} onChange={(next) => patch({ pointerMotion: next })} />}
              {numbers.map(renderNumber)}
              {fixed && (
                <>
                  <div className="computer-subhead">Always enforced</div>
                  {COMPUTER_FIXED_POLICIES.map((policy) => (
                    <Row key={policy.id} title={policy.label} bypassed={full && policy.bypassedByFull} desc={policy.description}>
                      <span className={"computer-pill " + (policy.bypassedByFull ? "warn" : "ok")}>{policy.bypassedByFull ? "off in Full access" : "always on"}</span>
                    </Row>
                  ))}
                </>
              )}
            </Group>
          </React.Fragment>
        );
      })}
    </>
  );
}
