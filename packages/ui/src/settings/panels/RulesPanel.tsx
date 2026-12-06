/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Icon } from "../../shared/icons";
import { vscode } from "../../shared/vscode";
import { isDesktop } from "../../shared/host";
import { RuleInfo, SkillInfo } from "../features";
import type { SkillPreview } from "../extensibility";
import { NewInstructionDialog } from "./NewInstructionDialog";
import { SkillImportDialog } from "./SkillImportDialog";
import { classifyDroppedFile, randomId, uploadFile, waitForReply } from "../skillUpload";

type Origin = NonNullable<RuleInfo["origin"]>;
const ORIGIN_LABEL: Record<Origin, string> = { project: "Project", data: "User", external: "External", plugin: "Plugin" };

function OriginBadge({ origin, source }: { origin?: Origin; source?: string }) {
  if (!origin) return null;
  return <span className={`badge-tag ext-origin ext-origin-${origin}`} title={origin === "external" ? `Read-only: lives outside the data folder (${source ?? "external"})` : origin === "data" ? "Stored in your data folder" : origin === "project" ? "Stored in this folder" : "Provided by a plugin"}>{ORIGIN_LABEL[origin]}</span>;
}

export function RulesPanel({
  rules,
  skills,
  workspaceRoot,
  userContentDir,
  post = (message: unknown) => vscode.postMessage(message),
}: {
  rules: RuleInfo[];
  skills: SkillInfo[];
  workspaceRoot?: string;
  userContentDir?: string;
  post?: (message: unknown) => void;
}) {
  const [creating, setCreating] = React.useState<"rule" | "skill" | null>(null);
  const [progress, setProgress] = React.useState<{ name: string; done: number; total: number } | null>(null);
  const [imported, setImported] = React.useState<{ preview: SkillPreview; sourceName: string } | null>(null);
  const [notice, setNotice] = React.useState<{ text: string; error?: boolean } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const cancelled = React.useRef(false);
  const dragDepth = React.useRef(0);
  const busy = !!progress;

  React.useEffect(() => {
    const listener = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === "skillExported") { if (data.error) setNotice({ text: data.error, error: true }); else if (data.savedTo) setNotice({ text: `Exported to ${data.savedTo}` }); }
      else if (data?.type === "externalImported") {
        if (data.error) setNotice({ text: data.error, error: true });
        else setNotice({ text: data.skipped ? "Already in your data folder; nothing changed." : `Imported into your data folder: ${data.path}` });
      }
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const showPreview = (preview: SkillPreview | undefined, error: string | undefined, sourceName: string) => {
    if (error) { setNotice({ text: error, error: true }); return; }
    if (!preview) return;
    if (!preview.items.length) { setNotice({ text: preview.errors[0] ?? "Not a skill package.", error: true }); post({ type: "skillCancelUpload", uploadId: preview.uploadId }); return; }
    setNotice(null);
    setImported({ preview, sourceName });
  };

  const handleFile = async (file: File) => {
    if (busy) return;
    const kind = classifyDroppedFile(file);
    if (kind === "unsupported") { setNotice({ text: `"${file.name}" is not a skill package. Choose a .zip archive or a SKILL.md file.`, error: true }); return; }
    cancelled.current = false;
    setNotice(null);
    setProgress({ name: file.name, done: 0, total: 1 });
    try {
      const uploadId = await uploadFile(file, {
        post,
        waitForAck: (requestId) => waitForReply<{ type: string; requestId?: string; error?: string }>("skillChunkAck", requestId),
        onProgress: (done, total) => setProgress({ name: file.name, done, total }),
        isCancelled: () => cancelled.current,
      });
      const requestId = randomId("preview");
      const reply = waitForReply<{ type: string; requestId?: string; preview?: SkillPreview; error?: string }>("skillPreview", requestId);
      post({ type: "skillPreview", requestId, uploadId });
      const result = await reply;
      showPreview(result.preview, result.error, file.name);
    } catch (error) {
      if (!cancelled.current) setNotice({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally { setProgress(null); }
  };

  const pickFolder = async () => {
    if (busy) return;
    const requestId = randomId("pick");
    setNotice(null); setProgress({ name: "folder", done: 0, total: 1 });
    try {
      const reply = waitForReply<{ type: string; requestId?: string; preview?: SkillPreview; error?: string }>("skillPreview", requestId, 600_000);
      post({ type: "skillPickFolder", requestId });
      const result = await reply;
      showPreview(result.preview, result.error, "Selected folder");
    } catch (error) { setNotice({ text: error instanceof Error ? error.message : String(error), error: true }); }
    finally { setProgress(null); }
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault(); dragDepth.current = 0; setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void handleFile(file);
    else setNotice({ text: "Drop a .zip archive or a SKILL.md file. To import a folder, use Import folder.", error: true });
  };

  const importExternal = (type: "skillImportExternal" | "ruleImportExternal", path: string) => post({ type, requestId: randomId("import"), path, overwrite: "rename" });

  return (
    <div
      className={`ext-panel${dragging ? " is-dragging" : ""}`}
      onDragEnter={(event) => { if (event.dataTransfer?.types.includes("Files")) { dragDepth.current++; setDragging(true); } }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
      onDragOver={(event) => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); }}
      onDrop={onDrop}
    >
      <h1 className="page-title" style={{ marginBottom: 4 }}>Rules &amp; Skills</h1>
      <p className="panel-hint" style={{ marginBottom: 24 }}>Provide domain-specific knowledge and workflows for the agent. User-level items live in your data folder and work in every chat, with or without an open folder.</p>

      {notice && <div className={notice.error ? "fc-error ext-notice" : "ext-notice ext-notice-ok"} role={notice.error ? "alert" : "status"}>
        <span>{notice.text}</span><button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" size={12} /></button>
      </div>}

      <div className="rss-section-head">
        <span className="rss-title">Rules <span className="rss-help" title="User rules live in your data folder; project rules in .cursor/rules/*.md. Always-apply rules are injected every turn.">?</span></span>
        <button className="btn-ghost sm" onClick={() => setCreating("rule")}>
          <Icon name="plus" size={12} /> New
        </button>
      </div>
      <p className="panel-hint">Use Rules to guide agent behavior, like enforcing best practices or coding standards. Rules can be applied always, by file path, or manually.</p>
      {rules.length === 0 ? (
        <div className="rss-empty">
          <div className="rss-empty-title">No Rules Yet</div>
          <div className="rss-empty-sub">Create rules to guide agent behavior</div>
          <button className="btn-secondary" onClick={() => setCreating("rule")}>New Rule</button>
        </div>
      ) : (
        <div className="rss-list">
          {rules.map((r) => {
            const external = r.origin === "external";
            return (
              <div
                className="rss-row"
                key={r.path ?? r.file}
                title={r.path ? "Open " + r.file : undefined}
                onClick={() => r.path && vscode.postMessage({ type: "openWorkspaceFile", path: r.path })}
              >
                <div className="lr-text">
                  <div className="lr-title">{r.description || r.file}</div>
                  <div className="lr-desc">{r.description ? r.file : ""}{r.globs ? ` · ${r.globs}` : ""}{external ? ` ${r.description ? "· " : ""}Read-only: ${r.source ?? "outside the data folder"}` : ""}</div>
                </div>
                <OriginBadge origin={r.origin} source={r.source} />
                <span className={"badge-tag " + (r.alwaysApply ? "always" : "glob")}>{r.alwaysApply ? "always" : r.globs ? "glob" : "manual"}</span>
                {external && r.path && <button className="btn-ghost sm" title="Copy into your data folder" onClick={(e) => { e.stopPropagation(); importExternal("ruleImportExternal", r.path!); }}>Import</button>}
                {r.path && !external && (
                  <button
                    className="icon-btn rss-del"
                    title="Delete rule"
                    onClick={(e) => { e.stopPropagation(); vscode.postMessage({ type: "deleteRule", path: r.path, name: r.file }); }}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="rss-section-head" style={{ marginTop: 28 }}>
        <span className="rss-title">Skills <span className="rss-help" title="User skills live in your data folder, project skills in .cursor/skills. The agent reads a skill's SKILL.md when a task matches.">?</span></span>
        <span className="ext-head-actions">
          <input ref={fileInput} type="file" accept=".zip,.md,application/zip" hidden aria-label="Skill package file" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void handleFile(file); }} />
          <button className="btn-ghost sm" disabled={busy} onClick={() => fileInput.current?.click()} title="Upload a skill from a .zip archive or a SKILL.md file">
            <Icon name="arrowUp" size={12} /> Upload skill
          </button>
          <button className="btn-ghost sm" disabled={busy} onClick={() => void pickFolder()} title="Import a skill from a folder that contains SKILL.md">
            <Icon name="folder" size={12} /> Import folder
          </button>
          <button className="btn-ghost sm" onClick={() => setCreating("skill")}>
            <Icon name="plus" size={12} /> New
          </button>
        </span>
      </div>
      <p className="panel-hint">Skills are specialized capabilities that help the agent accomplish specific tasks. Drop a .zip here, or use Upload skill.</p>
      {progress && <div className="ext-progress" role="status" aria-live="polite">
        <span>{progress.name === "folder" ? "Reading folder..." : `Uploading ${progress.name}... ${progress.done}/${progress.total}`}</span>
        <progress value={progress.done} max={progress.total} aria-label="Upload progress" />
        {progress.name !== "folder" && <button type="button" className="btn-ghost sm" onClick={() => { cancelled.current = true; }}>Cancel</button>}
      </div>}
      <div className="ext-dropzone" aria-hidden={!dragging}>Drop a skill .zip or SKILL.md to install it</div>
      <div className="rss-section-head"><button className="btn-secondary" onClick={() => vscode.postMessage({ type: "managePlugins" })}>Manage plugins</button>{/* Opens the editor's settings UI, which the desktop app does not have. */}{!isDesktop && <button className="btn-ghost sm" onClick={() => vscode.postMessage({ type: "browserSettings" })}>Browser settings</button>}</div>
      <p className="panel-hint">Install, update or remove local skill and MCP packages.</p>
      {skills.length === 0 ? (
        <div className="rss-empty">
          <div className="rss-empty-title">No Skills Yet</div>
          <div className="rss-empty-sub">Create or upload skills for specialized capabilities</div>
          <button className="btn-secondary" onClick={() => setCreating("skill")}>New Skill</button>
        </div>
      ) : (
        <div className="rss-list">
          {skills.map((s) => {
            const external = s.origin === "external";
            return (
              <div
                className="rss-row"
                key={s.path}
                title={"Open " + s.name}
                onClick={() => vscode.postMessage({ type: "openWorkspaceFile", path: s.path })}
              >
                <div className="lr-text">
                  <div className="lr-title">{s.name}</div>
                  <div className="lr-desc rss-clamp">{s.description}</div>
                  {external && <div className="lr-desc">Read-only: lives outside the data folder ({s.source ?? "external"})</div>}
                </div>
                <OriginBadge origin={s.pluginId ? "plugin" : s.origin} source={s.source} />
                {external && <button className="btn-ghost sm" title="Copy into your data folder" onClick={(e) => { e.stopPropagation(); importExternal("skillImportExternal", s.path); }}>Import</button>}
                {!s.pluginId && <button
                  className="icon-btn"
                  title="Export as .zip"
                  aria-label={`Export ${s.name} as zip`}
                  onClick={(e) => { e.stopPropagation(); post({ type: "skillExport", requestId: randomId("export"), path: s.path }); }}
                >
                  <Icon name="download" size={13} />
                </button>}
                {!s.pluginId && !external && <button
                  className="icon-btn rss-del"
                  title="Delete skill"
                  onClick={(e) => { e.stopPropagation(); vscode.postMessage({ type: "deleteSkill", path: s.path, name: s.name }); }}
                >
                  <Icon name="trash" size={13} />
                </button>}
              </div>
            );
          })}
        </div>
      )}

      {creating && <NewInstructionDialog kind={creating} workspaceRoot={workspaceRoot} userContentDir={userContentDir} onClose={() => setCreating(null)} post={post} />}
      {imported && <SkillImportDialog
        preview={imported.preview} sourceName={imported.sourceName} hasFolder={!!workspaceRoot} post={post}
        onClose={() => setImported(null)}
        onInstalled={(installed, skipped) => setNotice({ text: installed.length ? `Installed ${installed.length} skill${installed.length === 1 ? "" : "s"}: ${installed.map((item) => item.name).join(", ")}` : skipped.length ? `Skipped ${skipped.join(", ")} (already installed).` : "Nothing was installed." })}
      />}
    </div>
  );
}
