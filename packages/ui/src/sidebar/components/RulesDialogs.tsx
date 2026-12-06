/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-window "Custom rules" dialogs of the approval popover: the same rules UI as Settings (agent approval rules, Computer use
// permissions / app lists / limits) but stored for ONE session. Plain modal markup in the renderer: no extra window, focus trap,
// Escape and backdrop click close, focus returns to the control that opened it.
import * as React from "react";
import { createPortal } from "react-dom";
import type { AgentRules } from "@opencursor/core/shared/sessionSettings";
import { COMPUTER_CUSTOM_KEYS, normalizeComputerCustom, sameComputerCustom, type ComputerCustomApproval, type ComputerCustomRules } from "@opencursor/core/agent/computer/custom";
import { DEFAULT_COMPUTER_USE, type ComputerDisplayInfo, type ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import { getDesktopApi } from "../../shared/desktopApi";
import { Select } from "../../shared/Select";
import { Icon } from "../../shared/icons";
import { ApprovalRulesEditor } from "../../shared/rules/ApprovalRulesEditor";
import { ComputerRulesEditor, Group, Row } from "../../shared/rules/ComputerRulesEditor";
import { APPROVAL_OPTIONS, permissionCounts } from "../../settings/panels/computerModel";
import { useDialog } from "./ComputerDialogs";
import "../../shared/rules.css";

function Shell({ title, subtitle, onClose, onSave, onReset, canReset, saveLabel = "Save", children }: {
  title: string; subtitle: string; onClose: () => void; onSave: () => void; onReset: () => void; canReset: boolean; saveLabel?: string; children: React.ReactNode;
}) {
  const ref = useDialog(onClose, "first");
  const titleId = React.useId();
  const descId = React.useId();
  // A drag that starts inside the card (selecting text) and ends on the backdrop must not close the dialog.
  const downOnBackdrop = React.useRef(false);
  return createPortal(
    <div className="modal-overlay" data-modal-layer
      onMouseDown={(event) => { downOnBackdrop.current = event.target === event.currentTarget; }}
      onClick={(event) => { if (event.target === event.currentTarget && downOnBackdrop.current) onClose(); }}>
      <div ref={ref} className="modal-card rules-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId} onClick={(event) => event.stopPropagation()}>
        <div className="rules-dialog-head">
          <div id={titleId} className="modal-title">{title}</div>
          <div id={descId} className="rules-dialog-sub">{subtitle}</div>
        </div>
        <div className="rules-dialog-scroll">{children}</div>
        <div className="rules-dialog-foot">
          <button type="button" className="btn-ghost" disabled={!canReset} onClick={onReset} title="Replace the rules below with the current Settings values (nothing is saved until you press Save)">
            <Icon name="reset" size={13} /> Reset to global defaults
          </button>
          <span className="rules-dialog-spacer" />
          <button type="button" className="btn-ghost" data-cancel onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={onSave}>{saveLabel}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const scopeText = (started: boolean, what: string) => (started
  ? `Applies to this session only. Settings stay the template for sessions that never customise ${what}.`
  : `This session has not started yet, so these ${what} also become the default for the sessions you start after it.`)
  + " Saving the rules unchanged keeps following Settings.";

/** Per-session agent approval rules: mode plus allow / deny patterns for every action type (the Settings > Behavior editor). */
export function AgentRulesDialog({ rules, globalRules, started, onSave, onCancel }: {
  rules: AgentRules; globalRules: AgentRules; started: boolean; onSave: (rules: AgentRules, followGlobal: boolean) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = React.useState<AgentRules>(() => structuredClone(rules));
  const isGlobal = JSON.stringify(draft) === JSON.stringify(globalRules);
  return (
    <Shell title="Custom approval rules" subtitle={scopeText(started, "rules")} onClose={onCancel} onSave={() => onSave(draft, isGlobal)}
      onReset={() => setDraft(structuredClone(globalRules))} canReset={!isGlobal}>
      <p className="panel-hint">
        Per-action approval policy. <strong>Allow</strong> runs silently, <strong>Auto Review</strong> only asks for risky-looking actions
        (destructive commands, secrets, deletes), <strong>Ask</strong> prompts every time, <strong>Deny</strong> always blocks. Allow and deny lists
        override the mode per command or file pattern.
      </p>
      <ApprovalRulesEditor policy={draft} onChange={setDraft} />
    </Shell>
  );
}

const MODES = APPROVAL_OPTIONS.filter((option) => option.id !== "full");

/** The connected displays (desktop app only; live). Empty in the VS Code webview and until the host answers. */
function useDetectedDisplays(): ComputerDisplayInfo[] {
  const [displays, setDisplays] = React.useState<ComputerDisplayInfo[]>([]);
  React.useEffect(() => {
    const api = getDesktopApi()?.computer;
    if (!api?.displays) return;
    let live = true;
    void api.displays().then((list) => { if (live) setDisplays(list); }).catch(() => undefined);
    const off = api.onDisplays?.((list) => { if (live) setDisplays(list); });
    return () => { live = false; off?.(); };
  }, []);
  return displays;
}

/** Per-session Computer use rules: approval base, all per-action permissions, app lists, safety toggles and limits (the Settings > Computer use editor). */
export function ComputerRulesDialog({ rules, globalRules, started, onSave, onCancel }: {
  rules: ComputerCustomRules; globalRules: ComputerCustomRules; started: boolean; onSave: (rules: ComputerCustomRules, followGlobal: boolean) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = React.useState<ComputerCustomRules>(() => normalizeComputerCustom(rules, rules));
  const cfg = React.useMemo<ComputerUseConfig>(() => ({ ...DEFAULT_COMPUTER_USE, ...draft, enabled: true }), [draft]);
  const patch = (change: Partial<ComputerUseConfig>) => setDraft((current) => normalizeComputerCustom({ ...current, ...change }, current));
  const mode = MODES.find((option) => option.id === draft.approval) ?? MODES[0];
  const counts = permissionCounts(draft.permissions);
  const displays = useDetectedDisplays();
  return (
    <Shell title="Custom Computer use rules" subtitle={scopeText(started, "rules")} onClose={onCancel} onSave={() => onSave(normalizeComputerCustom(draft, draft), sameComputerCustom(draft, globalRules))}
      onReset={() => setDraft(normalizeComputerCustom(globalRules, globalRules))} canReset={!sameComputerCustom(draft, globalRules)}>
      <div className="section-label">Approval</div>
      <Group label="Approval">
        <Row title="Approval mode" desc={mode.description}>
          <Select aria-label="Approval mode" value={draft.approval} onChange={(event) => patch({ approval: event.target.value as ComputerCustomApproval })}>
            {MODES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </Select>
        </Row>
        <div className="row computer-overview">
          <div className="row-text">
            <div className="row-title">Permissions at a glance</div>
            <div className="row-desc">
              <span className="computer-pill ok">{counts.allow} allow</span> <span className="computer-pill warn">{counts.ask} ask</span> <span className="computer-pill bad">{counts.deny} deny</span>
            </div>
          </div>
        </div>
      </Group>
      <p className="panel-hint">Full access is a separate choice in the approval menu and keeps its own confirmation. The master switch, indicator, audit log, capture engine and emergency stop stay global in Settings &gt; Computer use.</p>
      <ComputerRulesEditor cfg={cfg} patch={patch} keys={COMPUTER_CUSTOM_KEYS} displays={displays} />
    </Shell>
  );
}
