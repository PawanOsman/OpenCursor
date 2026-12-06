/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { SettingsDialog } from "./SettingsDialog";
import { Icon } from "../../shared/icons";
import { vscode } from "../../shared/vscode";
import type { InstructionScope, SkillPreview, SkillPreviewItem } from "../extensibility";
import { randomId } from "../skillUpload";

export const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
type Conflict = "replace" | "rename" | "skip";

/** Confirmation dialog for installing the skills found in an uploaded .zip, folder or SKILL.md. */
export function SkillImportDialog({ preview, sourceName, hasFolder, onClose, onInstalled, post = (message: unknown) => vscode.postMessage(message) }: {
  preview: SkillPreview;
  sourceName: string;
  hasFolder: boolean;
  /** Called on every way of leaving the dialog; `installed` is false for a cancel. */
  onClose: () => void;
  onInstalled?: (installed: { name: string; path: string }[], skipped: string[]) => void;
  post?: (message: unknown) => void;
}) {
  const installable = preview.items.filter((item) => !item.errors?.length);
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set(installable.map((item) => item.id)));
  const [scope, setScope] = React.useState<InstructionScope>("user");
  const [conflict, setConflict] = React.useState<Conflict>("rename");
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const done = React.useRef(false);

  const cancel = React.useCallback(() => {
    if (!done.current) { done.current = true; post({ type: "skillCancelUpload", uploadId: preview.uploadId }); }
    onClose();
  }, [onClose, post, preview.uploadId]);

  const conflicts = preview.items.filter((item) => selected.has(item.id) && item.conflict);
  const canInstall = selected.size > 0 && !busy && !preview.errors.length && preview.items.filter((item) => selected.has(item.id)).every((item) => !item.errors?.length) && (scope === "user" || hasFolder);

  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleOpen = (id: string) => setOpen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const install = () => {
    if (!canInstall) return;
    const requestId = randomId("install");
    setBusy(true); setError("");
    const listener = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type !== "skillInstalled" || data.requestId !== requestId) return;
      window.removeEventListener("message", listener);
      if (data.error) { setBusy(false); setError(String(data.error)); return; }
      done.current = true;
      onInstalled?.(data.installed ?? [], data.skipped ?? []);
      onClose();
    };
    window.addEventListener("message", listener);
    post({ type: "skillInstall", requestId, uploadId: preview.uploadId, itemIds: [...selected], scope, overwrite: conflict });
  };

  const totalFiles = preview.items.filter((item) => selected.has(item.id)).reduce((sum, item) => sum + item.files.length, 0);

  return (
    <SettingsDialog title="Install skill" onClose={cancel} className="modal-lg ext-dialog">
      <div className="modal-body">
        <div className="ext-source"><Icon name="archive" size={14} /> <span className="ext-path" title={sourceName}>{sourceName}</span></div>
        {preview.errors.length > 0 && <div className="fc-error ext-errors" role="alert">{preview.errors.map((message, index) => <div key={index}>{message}</div>)}</div>}
        {preview.warnings?.map((message, index) => <div className="ext-warning" key={index}>{message}</div>)}
        <div className="ext-skill-list" role="group" aria-label="Skills in this package">
          {preview.items.map((item) => <SkillCard key={item.id} item={item} checked={selected.has(item.id)} expanded={open.has(item.id)} onToggle={() => toggle(item.id)} onExpand={() => toggleOpen(item.id)} />)}
        </div>
        <fieldset className="ext-fieldset">
          <legend>Install for</legend>
          <label className="fc-inline"><input type="radio" name="si-scope" checked={scope === "user"} onChange={() => setScope("user")} /> User - all chats (your data folder)</label>
          <label className="fc-inline" title={hasFolder ? undefined : "Open a folder to install a project-level skill"}>
            <input type="radio" name="si-scope" checked={scope === "project"} disabled={!hasFolder} onChange={() => setScope("project")} /> Project - this folder only
          </label>
        </fieldset>
        {conflicts.length > 0 && <fieldset className="ext-fieldset">
          <legend>Already installed: {conflicts.map((item) => item.folderName).join(", ")}</legend>
          <label className="fc-inline"><input type="radio" name="si-conflict" checked={conflict === "rename"} onChange={() => setConflict("rename")} /> Keep both (install as a copy)</label>
          <label className="fc-inline"><input type="radio" name="si-conflict" checked={conflict === "replace"} onChange={() => setConflict("replace")} /> Replace (the old one goes to the trash)</label>
          <label className="fc-inline"><input type="radio" name="si-conflict" checked={conflict === "skip"} onChange={() => setConflict("skip")} /> Skip</label>
        </fieldset>}
        {error && <div className="fc-error" role="alert">{error}</div>}
      </div>
      <div className="modal-foot">
        <span className="ext-foot-note">{selected.size} skill{selected.size === 1 ? "" : "s"}, {totalFiles} file{totalFiles === 1 ? "" : "s"}</span>
        <button type="button" className="btn-ghost" onClick={cancel}>Cancel</button>
        <button type="button" className="btn-primary" disabled={!canInstall} onClick={install}>{busy ? "Installing..." : "Install"}</button>
      </div>
    </SettingsDialog>
  );
}

function SkillCard({ item, checked, expanded, onToggle, onExpand }: { item: SkillPreviewItem; checked: boolean; expanded: boolean; onToggle: () => void; onExpand: () => void }) {
  const blocked = !!item.errors?.length;
  return (
    <div className={`ext-skill${blocked ? " is-blocked" : ""}`}>
      <div className="ext-skill-head">
        <label className="fc-inline ext-skill-check">
          <input type="checkbox" checked={checked} disabled={blocked} onChange={onToggle} aria-label={`Install ${item.name}`} />
          <strong>{item.name}</strong>
        </label>
        {item.conflict && <span className="badge-tag glob" title={item.conflict.existingPath}>installed</span>}
        <span className="ext-meta">{item.files.length} file{item.files.length === 1 ? "" : "s"} · {formatBytes(item.totalBytes)}</span>
        <button type="button" className="icon-btn" onClick={onExpand} aria-expanded={expanded} aria-label={`${expanded ? "Hide" : "Show"} files of ${item.name}`} title="Files"><Icon name={expanded ? "chevD" : "chevR"} size={12} /></button>
      </div>
      <div className="ext-skill-desc">{item.description || <em>No description</em>}</div>
      {item.errors?.map((message, index) => <div className="fc-error" key={`e${index}`}>{message}</div>)}
      {item.warnings.map((message, index) => <div className="ext-warning" key={`w${index}`}>{message}</div>)}
      {expanded && <ul className="ext-files" aria-label={`Files in ${item.name}`}>
        {item.files.map((file) => <li key={file.path}><span className="ext-path">{file.path}</span>{file.kind === "script" && <span className="badge-tag glob">script</span>}<span className="ext-meta">{formatBytes(file.size)}</span></li>)}
      </ul>}
    </div>
  );
}
