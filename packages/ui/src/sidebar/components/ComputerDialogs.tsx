/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-window confirmations for the composer's Computer use controls. Plain .modal-overlay/.modal-card markup on purpose:
// the VS Code bundle must not pull the desktop shell directory.
import * as React from "react";
import { FULL_ACCESS_BYPASSES, FULL_ACCESS_KEEPS, FULL_ACCESS_WARNING } from "@opencursor/core/agent/computer/catalog";

/** Focus trap + Escape for a modal card; focus returns to whatever had it before. */
export function useDialog(onClose: () => void, autofocus: "cancel" | "confirm" | "first" = "cancel") {
  const ref = React.useRef<HTMLDivElement>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  React.useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current!;
    const target = autofocus === "first" ? dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)")
      : dialog.querySelector<HTMLElement>(autofocus === "cancel" ? "[data-cancel]" : "[data-confirm]");
    target?.focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      // An open select menu consumes Escape before the dialog does.
      if (event.key === "Escape" && event.target instanceof Element && event.target.closest('[role="combobox"][aria-expanded="true"]')) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(); return; }
      if (event.key !== "Tab") return;
      const items = [...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex='0']:not(:disabled)")].filter((item) => !item.closest("[hidden]"));
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return ref;
}

/** The Settings master switch is off: one explicit gesture turns it on (same weight as flipping the Settings toggle). */
export function ComputerEnableDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const ref = useDialog(onCancel, "cancel");
  const titleId = React.useId();
  return <div className="modal-overlay" data-modal-layer role="presentation" onClick={onCancel}>
    <div ref={ref} className="modal-card computer-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
      <div id={titleId} className="modal-title">Turn on Computer use?</div>
      <div className="modal-body">
        <p>Computer use is turned off in Settings. Turn it on?</p>
        <p>The agent will be able to see your screen and control this computer in sessions where you enable it. You approve actions according to the approval mode (by default it asks before every action).</p>
        <p>Settings &gt; Computer use lists all protections and has an emergency stop.</p>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn-ghost" data-cancel onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-primary" data-confirm onClick={onConfirm}>Turn on Computer use</button>
      </div>
    </div>
  </div>;
}

/** Same warning as Settings > Computer use. Confirming is the only way Full access is stored for a session. */
export function ComputerFullAccessDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const ref = useDialog(onCancel, "cancel");
  const [understood, setUnderstood] = React.useState(false);
  const titleId = React.useId();
  return <div className="modal-overlay" data-modal-layer role="presentation" onClick={onCancel}>
    <div ref={ref} className="modal-card computer-dialog is-wide" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
      <div id={titleId} className="modal-title">Turn on Full access?</div>
      <div className="modal-body">
        <p className="computer-dialog-warning" role="alert">{FULL_ACCESS_WARNING}</p>
        <div className="computer-dialog-lists">
          <div><div className="computer-dialog-subhead">What Full access bypasses</div><ul>{FULL_ACCESS_BYPASSES.map((item) => <li key={item}>{item}</li>)}</ul></div>
          <div><div className="computer-dialog-subhead">What stays in place</div><ul>{FULL_ACCESS_KEEPS.map((item) => <li key={item}>{item}</li>)}</ul></div>
        </div>
        <label className="computer-dialog-understand">
          <input type="checkbox" aria-label="I understand and accept the risk" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
          <span>I understand and accept the risk.</span>
        </label>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn-ghost" data-cancel onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-ghost computer-dialog-danger" data-confirm disabled={!understood} onClick={onConfirm}>Turn on Full access</button>
      </div>
    </div>
  </div>;
}
