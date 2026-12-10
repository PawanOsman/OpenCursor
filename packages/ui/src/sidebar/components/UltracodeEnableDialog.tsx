/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Confirmation before the Ultracode switch turns on. Same markup and styles as the Computer use dialogs.
import * as React from "react";
import { useDialog } from "./ComputerDialogs";

export function UltracodeEnableDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const ref = useDialog(onCancel, "cancel");
  const titleId = React.useId();
  return <div className="modal-overlay" data-modal-layer role="presentation" onClick={onCancel}>
    <div ref={ref} className="modal-card computer-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
      <div id={titleId} className="modal-title">Turn on Ultracode?</div>
      <div className="modal-body">
        <p className="computer-dialog-warning" role="alert">Ultracode uses many more tokens (often many times more) and takes much more time than a normal run.</p>
        <ul className="ultracode-dialog-list">
          <li>The agent plans and runs a multi-agent workflow for each substantial request.</li>
          <li>Sub-agents work in parallel in your workspace.</li>
          <li>You can press Stop at any time.</li>
          <li>This applies to this chat only.</li>
        </ul>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn-ghost" data-cancel onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-primary" data-confirm onClick={onConfirm}>Turn on</button>
      </div>
    </div>
  </div>;
}
