/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Lazy file tree of the Files pane (ARIA tree with one tab stop and
// aria-activedescendant, so a thousand rows do not each take focus).
import * as React from "react";
import { Icon, type IconName } from "../../../shared/icons";
import type { FsEntry } from "../../../shared/desktopApi";
import { languageForFile } from "./codeLines";
import { isOpenable, type TreeRow } from "./filesModel";
import { fileExtension } from "./pathUtils";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp"]);

export function fileIcon(entry: FsEntry, expanded = false): IconName {
  if (entry.dir) return expanded ? "folderOpen" : "folder";
  if (IMAGE_EXTENSIONS.has(fileExtension(entry.name))) return "image";
  return languageForFile(entry.name) === "plaintext" ? "file" : "fileCode";
}

export interface FileTreeProps {
  rows: TreeRow[];
  /** File shown in the viewer (highlighted). */
  selected: string | null;
  label: string;
  onOpenFile(entry: FsEntry, pin: boolean): void;
  onToggleDir(entry: FsEntry): void;
  onContextMenu(entry: FsEntry, x: number, y: number): void;
  /** Re-list a folder after an error. */
  onRetry(dir: string): void;
}

export function FileTree({ rows, selected, label, onOpenFile, onToggleDir, onContextMenu, onRetry }: FileTreeProps) {
  const uid = React.useId();
  const listRef = React.useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const entryRows = rows.filter((row): row is Extract<TreeRow, { kind: "entry" }> => row.kind === "entry");
  const activeRow = entryRows.find(row => row.id === activeId) ?? entryRows.find(row => row.id === selected) ?? entryRows[0];
  const domId = (id: string) => `${uid}-${rows.findIndex(row => row.id === id)}`;

  const focusRow = (row: Extract<TreeRow, { kind: "entry" }> | undefined) => {
    if (!row) return;
    setActiveId(row.id);
    requestAnimationFrame(() => document.getElementById(domId(row.id))?.scrollIntoView({ block: "nearest" }));
  };
  const activate = (row: Extract<TreeRow, { kind: "entry" }>, pin: boolean) => {
    if (!isOpenable(row.entry)) return;
    if (row.entry.dir) onToggleDir(row.entry); else onOpenFile(row.entry, pin);
  };
  const parentOf = (row: Extract<TreeRow, { kind: "entry" }>) => {
    const index = rows.findIndex(candidate => candidate.id === row.id);
    for (let i = index - 1; i >= 0; i--) {
      const candidate = rows[i];
      if (candidate.kind === "entry" && candidate.depth < row.depth) return candidate;
    }
    return undefined;
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!activeRow) return;
    const at = entryRows.indexOf(activeRow);
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); focusRow(entryRows[Math.min(entryRows.length - 1, at + 1)]); break;
      case "ArrowUp": event.preventDefault(); focusRow(entryRows[Math.max(0, at - 1)]); break;
      case "Home": event.preventDefault(); focusRow(entryRows[0]); break;
      case "End": event.preventDefault(); focusRow(entryRows[entryRows.length - 1]); break;
      case "ArrowRight": {
        event.preventDefault();
        const next = entryRows[at + 1];
        if (activeRow.entry.dir && isOpenable(activeRow.entry)) {
          if (!activeRow.expanded) onToggleDir(activeRow.entry); else focusRow(next && next.depth > activeRow.depth ? next : undefined);
        }
        break;
      }
      case "ArrowLeft":
        event.preventDefault();
        if (activeRow.entry.dir && activeRow.expanded) onToggleDir(activeRow.entry); else focusRow(parentOf(activeRow));
        break;
      case "Enter": case " ": event.preventDefault(); activate(activeRow, event.key === "Enter" && event.shiftKey); break;
      case "ContextMenu": case "F10": {
        if (event.key === "F10" && !event.shiftKey) break;
        event.preventDefault();
        const el = document.getElementById(domId(activeRow.id));
        const rect = el?.getBoundingClientRect();
        onContextMenu(activeRow.entry, rect ? rect.left + 24 : 0, rect ? rect.bottom : 0);
        break;
      }
    }
  };

  return (
    <div ref={listRef} className="dk-tree" role="tree" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}
      aria-activedescendant={activeRow ? domId(activeRow.id) : undefined}>
      {rows.map((row, index) => {
        const pad = { paddingInlineStart: 8 + row.depth * 14 };
        if (row.kind === "loading") return <div key={row.id} id={`${uid}-${index}`} className="dk-tree-note" role="none" style={pad}><span className="status-spinner" aria-hidden="true" />Loading…</div>;
        if (row.kind === "empty") return <div key={row.id} id={`${uid}-${index}`} className="dk-tree-note" role="none" style={pad}>Empty folder</div>;
        if (row.kind === "more") return <div key={row.id} id={`${uid}-${index}`} className="dk-tree-note" role="none" style={pad}>Only the first items are shown. Use the filter to find the rest.</div>;
        if (row.kind === "error") return (
          <div key={row.id} id={`${uid}-${index}`} className="dk-tree-note dk-tree-error" role="none" style={pad}>
            <span className="dk-ellipsis" title={row.text}>{row.text || "Couldn't read this folder"}</span>
            <button type="button" className="dk-chip" onClick={() => onRetry(row.dir)}>Retry</button>
          </div>
        );
        if (row.kind !== "entry") return null;
        const { entry } = row;
        const disabled = !isOpenable(entry);
        const current = !entry.dir && entry.path === selected;
        return (
          <div key={row.id} id={`${uid}-${index}`} className={"dk-tree-row" + (current ? " current" : "") + (activeRow?.id === row.id ? " active" : "")}
            role="treeitem" aria-level={row.depth + 1} aria-selected={current} aria-expanded={entry.dir && !disabled ? row.expanded : undefined}
            aria-disabled={disabled || undefined} data-kind={entry.dir ? "dir" : "file"} style={pad}
            title={disabled ? `${entry.path} (link outside the folder)` : entry.path}
            onClick={() => { setActiveId(row.id); activate(row, false); listRef.current?.focus({ preventScroll: true }); }}
            onDoubleClick={() => { if (!entry.dir && !disabled) onOpenFile(entry, true); }}
            onContextMenu={event => { event.preventDefault(); setActiveId(row.id); onContextMenu(entry, event.clientX, event.clientY); }}>
            <span className="dk-tree-caret" aria-hidden="true">{entry.dir && !disabled && <Icon name={row.expanded ? "chevD" : "chevR"} size={11} />}</span>
            <Icon name={fileIcon(entry, row.expanded)} size={14} />
            <span className="dk-tree-name dk-ellipsis">{entry.name}</span>
            {entry.link && <span className="dk-tree-tag">{disabled ? "outside" : "link"}</span>}
          </div>
        );
      })}
    </div>
  );
}
