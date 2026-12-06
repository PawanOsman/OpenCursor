/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "Displays the agent sees": Primary / All displays / Custom (a checkbox per detected display). Shared by Settings > Computer use and the
// per-session Custom rules dialog. The numbers shown here are the same numbers the agent sees in list_displays and screenshot text.
import * as React from "react";
import { Select } from "../Select";
import { describeScopeResult, resolveSharedDisplays } from "@opencursor/core/agent/computer/displayScope";
import type { ComputerDisplayInfo, ComputerDisplayScope } from "@opencursor/core/agent/computer/types";

export const SCOPE_OPTIONS: ReadonlyArray<{ id: ComputerDisplayScope; label: string }> = [
  { id: "primary", label: "Primary display" },
  { id: "all", label: "All displays" },
  { id: "custom", label: "Custom" },
];

export interface DisplayScopeValue { displayScope: ComputerDisplayScope; displays: string[] }

export function displayMeta(display: ComputerDisplayInfo): string {
  return `${display.bounds.width} x ${display.bounds.height} @ ${Math.round(display.scaleFactor * 100)}% at (${display.bounds.x}, ${display.bounds.y})`;
}

/** The change a scope choice makes. Switching to Custom starts from the primary display so the selection is never empty. */
export function scopeChange(value: DisplayScopeValue, scope: ComputerDisplayScope, detected: readonly ComputerDisplayInfo[]): DisplayScopeValue {
  if (scope !== "custom") return { displayScope: scope, displays: value.displays };
  if (value.displays.length > 0) return { displayScope: "custom", displays: value.displays };
  const primary = detected.find((d) => d.primary) ?? detected[0];
  return { displayScope: "custom", displays: primary ? [primary.id] : [] };
}

/** Toggling one display; the last remaining one cannot be removed (the control is disabled), and an empty result would fall back to primary. */
export function toggleDisplay(value: DisplayScopeValue, id: string, on: boolean): DisplayScopeValue {
  const set = on ? [...value.displays.filter((x) => x !== id), id] : value.displays.filter((x) => x !== id);
  return { displayScope: "custom", displays: set };
}

export function DisplayScopeRow({ value, displays, disabled, onChange, onIdentify }: {
  value: DisplayScopeValue;
  /** Detected displays, primary first. */
  displays: ComputerDisplayInfo[];
  disabled?: boolean;
  onChange: (value: DisplayScopeValue) => void;
  /** Flashes the display's number on screen (desktop settings only). */
  onIdentify?: (id: string) => void;
}) {
  const detectedIds = new Set(displays.map((d) => d.id));
  const unavailable = value.displays.filter((id) => !detectedIds.has(id));
  const resolved = resolveSharedDisplays(displays, value);
  const hint = displays.length === 0 ? "Looking for displays..." : describeScopeResult(resolved.shared, value.displayScope, resolved.fellBack);
  return (
    <div className="row stacked computer-displays">
      <div className="row-text">
        <div className="row-title">Displays the agent sees</div>
        <div className="row-desc">Which screens appear in screenshots. Several displays are shown as one image with black where nothing is shared. Coordinates are mapped back to the real screens, including scaled ones.</div>
      </div>
      <div className="computer-displays-body">
        <Select aria-label="Displays the agent sees" value={value.displayScope} disabled={disabled} onChange={(event) => onChange(scopeChange(value, event.target.value as ComputerDisplayScope, displays))}>
          {SCOPE_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
        {displays.length > 0 && (
          <ul className="computer-display-list" aria-label="Detected displays">
            {displays.map((display) => {
              const checked = value.displayScope === "all" || (value.displayScope === "custom" && value.displays.includes(display.id)) || (value.displayScope === "primary" && display.primary);
              const custom = value.displayScope === "custom";
              const last = custom && checked && value.displays.length <= 1;
              return (
                <li key={display.id} className={"computer-display" + (checked ? " on" : "")}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Display ${display.index} ${display.name || ""}`.trim()}
                      checked={checked}
                      disabled={disabled || !custom || last}
                      onChange={(event) => onChange(toggleDisplay(value, display.id, event.target.checked))}
                    />
                    <span className="computer-display-num">{display.index}</span>
                    <span className="computer-display-name">{display.name || "Display"}</span>
                    {display.primary && <span className="computer-pill ok">primary</span>}
                    <span className="computer-display-meta">{displayMeta(display)}</span>
                  </label>
                  {onIdentify && <button type="button" className="btn-ghost sm" disabled={disabled} onClick={() => onIdentify(display.id)} title="Briefly shows this display's number on the screen">Identify</button>}
                </li>
              );
            })}
            {unavailable.map((id) => (
              <li key={id} className="computer-display on unavailable">
                <label>
                  <input type="checkbox" aria-label={`Unavailable display ${id}`} checked disabled={disabled || value.displayScope !== "custom" || value.displays.length <= 1} onChange={() => onChange(toggleDisplay(value, id, false))} />
                  <span className="computer-display-name">Unavailable display ({id})</span>
                  <span className="computer-display-meta">kept for when it is connected again</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="computer-note" role="status">{hint}</div>
      </div>
    </div>
  );
}
