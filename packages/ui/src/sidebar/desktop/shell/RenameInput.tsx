/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Inline title editor (no window, no dialog): Enter commits, Esc cancels, leaving the field commits. An empty title resets
// the session to its automatic title; an unchanged title is a cancel.
import * as React from "react";
import { normalizeSessionTitle, SESSION_TITLE_MAX } from "@opencursor/core/shared/sessionManage";

export interface RenameInputProps {
  /** The title shown now (what the field starts with). */
  value: string;
  className?: string;
  ariaLabel?: string;
  /** A new, normalised title ("" = back to the automatic one). */
  onCommit(title: string): void;
  onCancel(): void;
}

export function RenameInput({ value, className, ariaLabel = "Session title", onCommit, onCancel }: RenameInputProps) {
  const ref = React.useRef<HTMLInputElement>(null);
  const [text, setText] = React.useState(value);
  const done = React.useRef(false);
  React.useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const title = commit ? normalizeSessionTitle(text) : undefined;
    // Unchanged (or not a title at all) is a cancel; an empty title is a deliberate reset.
    if (title === undefined || title === value) onCancel(); else onCommit(title);
  };
  return (
    <input ref={ref} className={"dk-rename-input" + (className ? " " + className : "")} aria-label={ariaLabel} value={text} maxLength={SESSION_TITLE_MAX} spellCheck={false}
      onChange={event => setText(event.target.value)}
      onBlur={() => finish(true)}
      // The field owns its clicks and keys: they must not select the row, start a drag or reach global shortcuts.
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
      onDragStart={event => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); finish(true); }
        else if (event.key === "Escape") { event.preventDefault(); finish(false); }
      }} />
  );
}
