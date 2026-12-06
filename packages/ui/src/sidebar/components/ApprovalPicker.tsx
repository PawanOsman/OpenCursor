/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { createPortal } from "react-dom";
import { approvalChipLabel, type AgentRules, type SessionComputerApproval, type SessionSettingPatch, type SessionStateView } from "@opencursor/core/shared/sessionSettings";
import { Icon, type IconName } from "../../shared/icons";
import { vscode } from "../../shared/vscode";
import { usePresence } from "../../shared/usePresence";
import { computerBlockedReason } from "../sessionView";
import type { ApprovalPolicy } from "../types";
import { ComputerFullAccessDialog } from "./ComputerDialogs";
import { AgentRulesDialog, ComputerRulesDialog } from "./RulesDialogs";

type Preset = "ask" | "review" | "allow" | "custom";
const ACTIONS = ["shell", "edits", "delete", "mcp", "web", "outside"] as const;
const OPTIONS: { id: Preset; label: string; description: string; icon: IconName }[] = [
  { id: "ask", label: "Ask for approval", description: "Ask before edits, commands and external access", icon: "handRaised" },
  { id: "review", label: "Approve for me", description: "Ask for actions detected as potentially unsafe", icon: "shieldCheck" },
  { id: "allow", label: "Full access", description: "Run actions without approval prompts", icon: "shieldWarning" },
  { id: "custom", label: "Custom", description: "Use per-action permissions and saved rules", icon: "settings" },
];
const COMPUTER_OPTIONS: { id: SessionComputerApproval; label: string; description: string; icon: IconName }[] = [
  { id: "ask", label: "Ask for every action", description: "Confirm every click, key press and typing", icon: "handRaised" },
  { id: "new-apps", label: "Ask for new apps", description: "Confirm the first action in each app", icon: "shieldCheck" },
  { id: "auto", label: "Automatic", description: "Run without prompts in allowed apps", icon: "infinity" },
  { id: "full", label: "Full access", description: "No approvals or app restrictions", icon: "shieldWarning" },
  { id: "custom", label: "Custom", description: "Use per-action permissions and app lists", icon: "settings" },
];

/** Never label a patterned or mixed policy as unrestricted. */
export function approvalPreset(policy?: ApprovalPolicy): Preset | undefined {
  if (!policy) return undefined;
  const rules = ACTIONS.map((action) => policy[action]);
  if (rules.some((rule) => !rule || rule.allowlist.length || rule.denylist.length)) return "custom";
  const mode = rules[0].mode;
  return (mode === "ask" || mode === "review" || mode === "allow") && rules.every((rule) => rule.mode === mode) ? mode : "custom";
}

/**
 * Approval chip + popover. With Computer use off (or absent, as in VS Code) it is the single agent menu. With Computer use
 * on for the session the same popover becomes a two-section menu: agent actions and computer use.
 */
export function ApprovalPicker({ policy, disabled = false, agentPreset, computer, onSessionSetting, agentRules, agentGlobalRules, started = false }: {
  policy?: ApprovalPolicy;
  disabled?: boolean;
  /** Stored preset of this session; undefined = derive from the policy (legacy session). */
  agentPreset?: Preset;
  computer?: SessionStateView["computer"];
  /** Session-scoped edits. Without it the picker posts the legacy `setApprovalPreset`. */
  onSessionSetting?: (patch: SessionSettingPatch) => void;
  /** Rules the agent "Custom" dialog starts from (this session's own, else the global ones) and what its reset restores. */
  agentRules?: AgentRules;
  agentGlobalRules?: AgentRules;
  /** The session has its first message: the Custom dialogs say whether the rules also become the new-session default. */
  started?: boolean;
}) {
  const preset = agentPreset ?? approvalPreset(policy);
  const selected = OPTIONS.find((option) => option.id === preset);
  const combined = !!computer && computer.available && computer.enabled && !!onSessionSetting;
  const computerApproval = computer?.approval;
  const computerBlocked = combined && !computer!.effective;
  const [open, setOpen] = React.useState(false);
  const [confirmFull, setConfirmFull] = React.useState(false);
  const [dialog, setDialog] = React.useState<"agent" | "computer">();
  const hadDialog = React.useRef(false);
  const { present, exiting } = usePresence(open);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 8, top: 8 });
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const itemRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const computerRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = React.useId();
  const unavailable = disabled || !policy;

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };
  const openSettings = (section = "behavior") => {
    if (!open) return;
    vscode.postMessage({ type: "openSettings", section });
    close(true);
  };
  const choose = (value: Preset) => {
    if (unavailable || !open) return;
    if (value === "custom") {
      // With session state the rules are edited in an in-window dialog (stored for this session); otherwise Settings > Behavior.
      if (onSessionSetting && agentRules && agentGlobalRules) { setDialog("agent"); setOpen(false); return; }
      onSessionSetting?.({ agentApproval: "custom" });
      openSettings();
      return;
    }
    if (onSessionSetting) onSessionSetting({ agentApproval: value });
    else vscode.postMessage({ type: "setApprovalPreset", preset: value });
    close(true);
  };
  const chooseComputer = (value: SessionComputerApproval) => {
    if (unavailable || !open || !computer || !onSessionSetting) return;
    if (value === "custom") { setDialog("computer"); setOpen(false); return; }
    // The Full access warning is repeated for every session that has not confirmed it, and always when Settings asks to.
    if (value === "full" && computerApproval !== "full" && (!computer.fullConfirmed || computer.reconfirmFullAccess)) {
      setConfirmFull(true);
      setOpen(false);
      return;
    }
    onSessionSetting({ computerApproval: value });
    close(true);
  };

  // The popover that opened a dialog is gone by the time the dialog closes: hand focus back to the chip.
  React.useEffect(() => {
    if (dialog) hadDialog.current = true;
    else if (hadDialog.current) { hadDialog.current = false; triggerRef.current?.focus({ preventScroll: true }); }
  }, [dialog]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const reposition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(combined ? 560 : 386, window.innerWidth - 16);
      const above = rect.top >= Math.min(240, window.innerHeight / 2);
      const space = above ? rect.top - 16 : window.innerHeight - rect.bottom - 16;
      setPosition({ position: "fixed", width, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        ...(above ? { bottom: window.innerHeight - rect.top + 8, top: "auto" } : { top: rect.bottom + 8, bottom: "auto" }), maxHeight: Math.max(96, space), overflowY: "auto" });
    };
    reposition();
    itemRefs.current[Math.max(0, OPTIONS.findIndex((option) => option.id === preset))]?.focus({ preventScroll: true });
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => { window.removeEventListener("resize", reposition); window.removeEventListener("scroll", reposition, true); };
  }, [open, combined]);

  React.useEffect(() => {
    if (unavailable) setOpen(false);
  }, [unavailable]);

  React.useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onFocus = (event: FocusEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("focusin", onFocus);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("focusin", onFocus); };
  }, [open]);

  const enabledItems = (column: "agent" | "computer") =>
    (column === "agent" ? itemRefs.current.slice(0, OPTIONS.length) : computerRefs.current.slice(0, COMPUTER_OPTIONS.length))
      .filter((item): item is HTMLButtonElement => !!item && !item.disabled);
  function onMenuKey(event: React.KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    // Arrow keys only act on the radio items; the heading, footer link and "Turn off" keep their normal Tab behaviour.
    const inItem = [...itemRefs.current, ...computerRefs.current].some((item) => item && item === document.activeElement);
    if (!inItem) return;
    const column = computerRefs.current.some((item) => item && item === document.activeElement) ? "computer" : "agent";
    const items = enabledItems(column);
    const index = items.findIndex((item) => item === document.activeElement);
    let next: HTMLButtonElement | undefined;
    if (items.length) {
      if (event.key === "ArrowDown") next = items[(index + 1) % items.length];
      if (event.key === "ArrowUp") next = items[(index - 1 + items.length) % items.length];
      if (event.key === "Home") next = items[0];
      if (event.key === "End") next = items[items.length - 1];
    }
    if (combined && ((event.key === "ArrowRight" && column === "agent") || (event.key === "ArrowLeft" && column === "computer"))) {
      const target = enabledItems(column === "agent" ? "computer" : "agent");
      next = target.find((item) => item.getAttribute("aria-checked") === "true") ?? target[Math.min(Math.max(index, 0), target.length - 1)];
    }
    if (next) { event.preventDefault(); next.focus(); }
  }

  const label = approvalChipLabel(preset, combined ? { enabled: true, approval: computerApproval ?? "ask" } : undefined);
  const fullAccess = preset === "allow" || (combined && computerApproval === "full");
  const title = combined
    ? `${selected?.description ?? "Loading permissions"}. Computer use: ${COMPUTER_OPTIONS.find((option) => option.id === computerApproval)?.description ?? ""}`
    : selected?.description ?? "Loading permissions";
  const blockedReason = computer ? computerBlockedReason(computer) : undefined;

  const agentItems = OPTIONS.map((option, index) => <button key={option.id} ref={(node) => { itemRefs.current[index] = node; }} type="button"
    role="menuitemradio" aria-checked={preset === option.id} tabIndex={preset === option.id || (!preset && index === 0) ? 0 : -1}
    className={`approval-menu-option${preset === option.id ? " is-selected" : ""}${option.id === "allow" ? " is-full-access" : ""}`}
    onClick={() => choose(option.id)}>
    <Icon name={option.icon} size={18} />
    <span className="approval-menu-copy"><span className="approval-menu-label">{option.label}</span><span className="approval-menu-description">{option.description}</span></span>
    {preset === option.id && <Icon name="check" size={16} className="approval-menu-check" />}
  </button>);

  return <>
    <button ref={triggerRef} type="button" className={`composer-approval-trigger${fullAccess ? " is-full-access" : ""}`}
      aria-label={`Change approvals: ${selected ? label : "Loading permissions"}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      title={title} disabled={unavailable} onClick={() => setOpen(!open)}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); if (!unavailable) setOpen(true); }
        if (event.key === "Escape" && open) { event.preventDefault(); close(true); }
      }}>
      <Icon name={selected?.icon ?? "settings"} size={14} /><span>{selected ? label : "Permissions"}</span>
    </button>
    {present && createPortal(<div ref={menuRef} id={menuId} className={`approval-menu${combined ? " is-combined" : ""}`}
      data-state={exiting ? "closing" : "open"} data-side={position.bottom !== undefined && position.bottom !== "auto" ? "top" : "bottom"}
      inert={exiting || undefined} aria-hidden={exiting || undefined}
      style={{ ...position, pointerEvents: exiting ? "none" : undefined }} onKeyDown={onMenuKey}>
      <div className="approval-menu-heading"><span>How should OpenCursor actions be approved?</span><button type="button" className="approval-menu-learn" onClick={() => openSettings()}>Learn more</button></div>
      {combined ? <>
        <div className="approval-menu-columns">
          <div role="group" aria-labelledby={`${menuId}-agent`} className="approval-menu-column">
            <div id={`${menuId}-agent`} className="approval-menu-section">Agent actions</div>
            <div role="menu" aria-labelledby={`${menuId}-agent`}>{agentItems}</div>
          </div>
          <div role="group" aria-labelledby={`${menuId}-computer`} className={`approval-menu-column${computerBlocked ? " is-blocked" : ""}`}>
            <div id={`${menuId}-computer`} className="approval-menu-section"><Icon name="laptop" size={12} />Computer use</div>
            <div role="menu" aria-labelledby={`${menuId}-computer`}>
              {COMPUTER_OPTIONS.map((option, index) => <button key={option.id} ref={(node) => { computerRefs.current[index] = node; }} type="button"
                role="menuitemradio" aria-checked={computerApproval === option.id} disabled={computerBlocked}
                tabIndex={computerApproval === option.id || (!computerApproval && index === 0) ? 0 : -1}
                className={`approval-menu-option${computerApproval === option.id ? " is-selected" : ""}${option.id === "full" ? " is-full-access" : ""}`}
                onClick={() => chooseComputer(option.id)}>
                <Icon name={option.icon} size={18} />
                <span className="approval-menu-copy"><span className="approval-menu-label">{option.label}</span><span className="approval-menu-description">{option.description}</span></span>
                {computerApproval === option.id && <Icon name="check" size={16} className="approval-menu-check" />}
              </button>)}
            </div>
            {computerBlocked && <div className="approval-menu-note" role="status">{blockedReason ?? "Computer use is blocked"}</div>}
          </div>
        </div>
        <div className="approval-menu-footer">
          <button type="button" className="approval-menu-learn" onClick={() => openSettings("computer")}>
            {computerBlocked && !computer!.masterEnabled ? "Turn on in Computer use settings" : "Per-action permissions and app lists: Computer use settings"}
          </button>
          <button type="button" className="approval-menu-off" onClick={() => { onSessionSetting?.({ computerEnabled: false }); close(true); }}>Turn off</button>
        </div>
      </> : <div role="menu" aria-label="Approval permissions">{agentItems}</div>}
    </div>, document.body)}
    {dialog === "agent" && agentRules && agentGlobalRules && <AgentRulesDialog rules={agentRules} globalRules={agentGlobalRules} started={started}
      onCancel={() => setDialog(undefined)} onSave={(rules, follow) => { setDialog(undefined); onSessionSetting?.(follow ? { agentApproval: "custom", agentRulesFollowGlobal: true } : { agentApproval: "custom", agentRules: rules }); }} />}
    {dialog === "computer" && computer && <ComputerRulesDialog rules={computer.custom} globalRules={computer.globalCustom} started={started}
      onCancel={() => setDialog(undefined)} onSave={(rules, follow) => { setDialog(undefined); onSessionSetting?.(follow ? { computerApproval: "custom", computerCustomFollowGlobal: true } : { computerApproval: "custom", computerCustom: rules }); }} />}
    {confirmFull && <ComputerFullAccessDialog onCancel={() => setConfirmFull(false)}
      onConfirm={() => { setConfirmFull(false); onSessionSetting?.({ computerApproval: "full", computerFullConfirmed: true }); }} />}
  </>;
}
