/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Small building blocks shared by the Settings > Browser pages (same classes as the other settings panels).
import * as React from "react";
import { ControlLabelContext } from "../Toggle";

export function Group({ children, label }: { children: React.ReactNode; label?: string }) {
  return <div className="settings-group" role="group" aria-label={label}>{children}</div>;
}

export function Row({ title, desc, stacked, children }: { title: string; desc?: React.ReactNode; stacked?: boolean; children: React.ReactNode }) {
  return (
    <div className={"row" + (stacked ? " stacked" : "")}>
      <div className="row-text"><div className="row-title">{title}</div>{desc && <div className="row-desc">{desc}</div>}</div>
      <ControlLabelContext.Provider value={title}>{stacked ? children : <div className="row-control">{children}</div>}</ControlLabelContext.Provider>
    </div>
  );
}

/** A text input that edits a local draft and commits on blur or Enter (so every keystroke is not a settings write). */
export function CommitInput({ value, onCommit, placeholder, label, type = "text", invalid, width }: {
  value: string; onCommit(value: string): void; placeholder?: string; label: string; type?: string; invalid?: boolean; width?: number | string;
}) {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return <input type={type} className="text-input" aria-label={label} aria-invalid={invalid || undefined} spellCheck={false} autoComplete="off" placeholder={placeholder} value={draft} style={width ? { width } : undefined}
    onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commit(); } else if (e.key === "Escape") setDraft(value); }} />;
}

/** One entry per line. Commits on blur. */
export function CommitLines({ value, onCommit, label, placeholder, rows = 4 }: { value: readonly string[]; onCommit(list: string[]): void; label: string; placeholder?: string; rows?: number }) {
  const text = value.join("\n");
  const [draft, setDraft] = React.useState(text);
  React.useEffect(() => setDraft(text), [text]);
  return <textarea className="text-input" aria-label={label} rows={rows} spellCheck={false} placeholder={placeholder} value={draft} style={{ width: "100%", fontFamily: "var(--mono, monospace)" }}
    onChange={e => setDraft(e.target.value)} onBlur={() => { const list = [...new Set(draft.split(/\r?\n/).map(l => l.trim()).filter(Boolean))]; if (list.join("\n") !== text) onCommit(list); }} />;
}

export function Badge({ children, tone }: { children: React.ReactNode; tone?: "warn" | "info" }) {
  return <span className={"browser-badge" + (tone ? ` is-${tone}` : "")}>{children}</span>;
}

export function Notice({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "warn" | "error" }) {
  return <div className={`browser-notice is-${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}
