/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Confirmation dialog built on the existing .modal-overlay/.modal-card styles.
import * as React from "react";

export function ConfirmDialog({ title, body, confirmLabel, danger, onConfirm, onCancel }: {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // A destructive action never starts out focused.
    (danger ? cancelRef : confirmRef).current?.focus();
    return () => { if (previous && document.contains(previous)) previous.focus(); };
  }, []);
  return (
    <div className="modal-overlay" role="presentation" onClick={onCancel} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
        <div className="modal-title">{title}</div>
        <div className="modal-body">{body}</div>
        <div className="modal-actions">
          <button ref={cancelRef} className="btn-ghost" onClick={onCancel}>Cancel</button>
          <button ref={confirmRef} className={danger ? "btn-ghost dk-danger" : "btn-primary"} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

export interface FolderSwitchOptions {
  /** Kept for callers; a switch no longer depends on whether a folder is open. */
  hasFolder?: boolean;
  /** Returns to chatting without a folder; enables requestClose. */
  onCloseFolder?: () => void;
}

/**
 * Opening another folder (or none) switches live: nothing is lost, sessions keep running in their own folders,
 * so there is nothing to confirm. `dialog` stays so callers that render it keep compiling.
 */
export function useFolderSwitch(onChooseFolder: (path?: string) => void, options: FolderSwitchOptions = {}): { request(path: string): void; requestClose(): void; dialog: React.ReactNode } {
  const { onCloseFolder } = options;
  return React.useMemo(() => ({ request: (path: string) => onChooseFolder(path), requestClose: () => { onCloseFolder?.(); }, dialog: null }), [onChooseFolder, onCloseFolder]);
}
