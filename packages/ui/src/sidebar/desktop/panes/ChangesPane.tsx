/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Changes pane: the agent's pending edits ("Awaiting review", with keep/undo
// through the existing webview messages) above the working tree's git changes
// with a per-file unified diff.
import * as React from "react";
import { DESKTOP_LIMITS, errorText, getDesktopApi, type GitFile, type GitFileStatus, type GitStatus } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { PaneHeader } from "../dock/PaneHeader";
import { DkMenu, type DkMenuItem } from "../Menu";
import { useDesktopSessionSettled } from "../sessionContext";
import { usePersistedState } from "../storage";
import type { PaneProps } from "../types";
import { NoFolderNotice } from "./NoFolderNotice";
import { DiffView } from "./DiffView";
import { baseName, formatBytes, parentPath, toRootRelative } from "./pathUtils";

interface ChangesPrefs { wrap: boolean; list: boolean }
const DEFAULT_PREFS: ChangesPrefs = { wrap: false, list: true };
const isPrefs = (value: unknown): value is ChangesPrefs => {
  const v = value as Partial<ChangesPrefs> | null;
  return !!v && typeof v === "object" && typeof v.wrap === "boolean" && typeof v.list === "boolean";
};

interface DiffState { key: string; status: "loading" | "ready" | "error"; diff?: string; truncated?: boolean; error?: string }

const POLL_MS = 10_000;
const AUTO_OPEN = 12;
const PARALLEL_DIFFS = 3;

const STATUS_LABEL: Record<GitFileStatus, { letter: string; text: string }> = {
  modified: { letter: "M", text: "Modified" },
  added: { letter: "A", text: "Added" },
  deleted: { letter: "D", text: "Deleted" },
  renamed: { letter: "R", text: "Renamed" },
  untracked: { letter: "U", text: "Untracked" },
  conflicted: { letter: "!", text: "Merge conflict" },
};

const statusKey = (file: GitFile) => `${file.status}|${file.added}|${file.removed}|${file.oldPath ?? ""}|${file.binary ? 1 : 0}`;

function Counts({ added, removed }: { added?: number; removed?: number }) {
  if (added === undefined && removed === undefined) return null;
  return <span className="dk-changes-counts"><span className="rv-add">+{added ?? 0}</span><span className="rv-del">&minus;{removed ?? 0}</span></span>;
}

function NameAndDir({ path }: { path: string }) {
  const dir = parentPath(path.replace(/\\/g, "/"));
  return <span className="dk-changes-path dk-ellipsis" title={path}><span className="dk-changes-name">{baseName(path) || path}</span>{dir && <span className="dk-muted"> {dir}</span>}</span>;
}

export function ChangesPane({ root, visible, expanded, onExpand, onClose, onOpenPane }: PaneProps) {
  const api = getDesktopApi();
  const session = useDesktopSessionSettled();
  const { pendingChanges, running, actions } = session;
  const [prefs, setPrefs] = usePersistedState<ChangesPrefs>("changes", DEFAULT_PREFS, isPrefs);
  const [git, setGit] = React.useState<{ status: "loading" } | { status: "ready"; data: GitStatus } | { status: "error"; message: string }>({ status: "loading" });
  const [diffs, setDiffs] = React.useState<Record<string, DiffState>>({});
  const [userOpen, setUserOpen] = React.useState<Record<string, boolean>>({});
  const [epoch, setEpoch] = React.useState(0);
  const [settingsOpen, setSettingsOpen] = React.useState(false);

  const settingsRef = React.useRef<HTMLButtonElement>(null);
  const generation = React.useRef(0);
  const statusBusy = React.useRef(false);
  const statusDirty = React.useRef(false);
  const lastStatus = React.useRef("");
  const inflight = React.useRef(new Set<string>());
  const sections = React.useRef(new Map<string, HTMLElement>());

  const files = git.status === "ready" ? git.data.files : EMPTY;
  const filesRef = React.useRef(files); filesRef.current = files;
  const diffsRef = React.useRef(diffs); diffsRef.current = diffs;
  const userOpenRef = React.useRef(userOpen); userOpenRef.current = userOpen;
  const epochRef = React.useRef(epoch); epochRef.current = epoch;

  const isOpen = (path: string, index: number) => userOpen[path] ?? index < AUTO_OPEN;

  // ------------------------------------------------------------ git status

  // `force` also re-reads every open diff (the manual refresh); otherwise diffs are only re-read when the status changed.
  const loadStatus = React.useCallback(async (force = false) => {
    if (!api || !root) return;
    // A request while another is in flight is not lost: one more runs when the current one settles.
    if (statusBusy.current) { statusDirty.current = true; return; }
    statusBusy.current = true;
    const mine = generation.current;
    try {
      const data = await api.git.status({ root });
      if (mine !== generation.current) return;
      const json = JSON.stringify(data);
      const changed = json !== lastStatus.current;
      lastStatus.current = json;
      if (changed) setGit({ status: "ready", data });
      if (changed || force) setEpoch(value => value + 1);
    } catch (error) {
      if (mine === generation.current) { lastStatus.current = ""; setGit({ status: "error", message: errorText(error) }); }
    } finally {
      // A newer root already reset the busy flag; do not clear the one of its request.
      if (mine === generation.current) {
        statusBusy.current = false;
        if (statusDirty.current) { statusDirty.current = false; void loadStatus(); }
      }
    }
  }, [api, root]);

  React.useEffect(() => {
    generation.current++;
    statusBusy.current = false; statusDirty.current = false; lastStatus.current = "";
    inflight.current.clear();
    setGit({ status: "loading" }); setDiffs({}); setUserOpen({});
    if (api && root) void loadStatus();
  }, [api, root, loadStatus]);

  // Poll while visible, and when the window regains focus.
  React.useEffect(() => {
    if (!api || !root || !visible) return;
    const timer = setInterval(() => { if (!document.hidden) void loadStatus(); }, POLL_MS);
    const onFocus = () => { void loadStatus(); };
    window.addEventListener("focus", onFocus);
    void loadStatus();
    return () => { clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [api, root, visible, loadStatus]);

  // The agent changed or settled something: the working tree probably did too.
  const pendingSignature = pendingChanges.map(change => `${change.path}:${change.added ?? ""}:${change.removed ?? ""}`).join("|");
  const firstSignature = React.useRef(true);
  React.useEffect(() => {
    if (firstSignature.current) { firstSignature.current = false; return; }
    void loadStatus();
  }, [pendingSignature, running, loadStatus]);

  const refresh = () => { void loadStatus(true); };

  // ------------------------------------------------------------ lazy diffs

  const pump = React.useCallback(() => {
    if (!api || !root) return;
    const mine = generation.current;
    filesRef.current.forEach((file, index) => {
      if (inflight.current.size >= PARALLEL_DIFFS) return;
      if (!(userOpenRef.current[file.path] ?? index < AUTO_OPEN)) return;
      if (file.binary) return;
      const key = `${epochRef.current}|${statusKey(file)}`;
      const current = diffsRef.current[file.path];
      if (current?.key === key || inflight.current.has(file.path)) return;
      inflight.current.add(file.path);
      setDiffs(prev => ({ ...prev, [file.path]: { key, status: "loading", diff: prev[file.path]?.diff, truncated: prev[file.path]?.truncated } }));
      api.git.diff({ root, path: file.path }).then(result => {
        if (mine === generation.current) setDiffs(prev => ({ ...prev, [file.path]: { key, status: "ready", diff: result.diff, truncated: result.truncated } }));
      }, error => {
        if (mine === generation.current) setDiffs(prev => ({ ...prev, [file.path]: { key, status: "error", error: errorText(error) } }));
      }).finally(() => {
        inflight.current.delete(file.path);
        if (mine === generation.current) pump();
      });
    });
  }, [api, root]);
  React.useEffect(() => { pump(); }, [pump, files, userOpen, epoch, diffs]);

  // ------------------------------------------------------------ render helpers

  const setAllOpen = (open: boolean) => setUserOpen(Object.fromEntries(files.map(file => [file.path, open])));
  const toggleFile = (path: string, index: number) => setUserOpen(prev => ({ ...prev, [path]: !(prev[path] ?? index < AUTO_OPEN) }));
  const showFile = (path: string) => {
    setUserOpen(prev => ({ ...prev, [path]: true }));
    requestAnimationFrame(() => sections.current.get(path)?.scrollIntoView({ block: "start" }));
  };
  const openInFiles = (path: string) => onOpenPane("files", { kind: "file", path });

  const settingsItems = (): DkMenuItem[] => [
    { kind: "check", label: "Show file list", checked: prefs.list, onSelect: () => setPrefs(prev => ({ ...prev, list: !prev.list })) },
    { kind: "check", label: "Wrap long lines", checked: prefs.wrap, onSelect: () => setPrefs(prev => ({ ...prev, wrap: !prev.wrap })) },
    { kind: "separator" },
    { label: "Expand all files", disabled: files.length === 0, onSelect: () => setAllOpen(true) },
    { label: "Collapse all files", disabled: files.length === 0, onSelect: () => setAllOpen(false) },
    { kind: "separator" },
    { label: "Refresh", icon: "reset", onSelect: refresh },
  ];

  const totalAdded = files.reduce((n, file) => n + file.added, 0);
  const totalRemoved = files.reduce((n, file) => n + file.removed, 0);
  const pendingAdded = pendingChanges.reduce((n, change) => n + (change.added ?? 0), 0);
  const pendingRemoved = pendingChanges.reduce((n, change) => n + (change.removed ?? 0), 0);

  const review = pendingChanges.length > 0 && (
    <section className="dk-changes-review" aria-label="Awaiting review">
      <div className="dk-changes-section-head">
        <h3 className="dk-changes-title">Awaiting review <span className="dk-muted">({pendingChanges.length})</span></h3>
        <Counts added={pendingAdded} removed={pendingRemoved} />
        <span className="dk-changes-bulk">
          <button type="button" className="dk-chip" onClick={actions.undoAll}>Undo all</button>
          <button type="button" className="dk-chip" onClick={actions.keepAll}>Keep all</button>
        </span>
      </div>
      <ul className="dk-changes-pending">
        {pendingChanges.map(change => {
          const rel = toRootRelative(root, change.path);
          return (
            <li key={change.path} className="dk-changes-pending-row">
              <button type="button" className="dk-changes-pending-main" title={`Open ${rel ?? change.path} in Files`} disabled={rel === null || rel === ""}
                onClick={() => rel && openInFiles(rel)}>
                <Icon name="file" size={13} />
                <NameAndDir path={rel ?? change.path} />
                {!change.existedBefore && <span className="dk-tag">new</span>}
                <Counts added={change.added} removed={change.removed} />
              </button>
              <span className="dk-changes-pending-actions">
                <button type="button" className="dk-icon-btn" title="Review diff" aria-label={`Review ${baseName(change.path)}`} onClick={() => actions.reviewChange(change.path)}><Icon name="diff" size={13} /></button>
                <button type="button" className="dk-chip" aria-label={`Undo ${baseName(change.path)}`} onClick={() => actions.undoChange(change.path)}>Undo</button>
                <button type="button" className="dk-chip" aria-label={`Keep ${baseName(change.path)}`} onClick={() => actions.keepChange(change.path)}>Keep</button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );

  let tree: React.ReactNode = null;
  if (!api) tree = pendingChanges.length ? null : <div className="dk-empty">Changes are available in the desktop app.</div>;
  else if (!root) tree = pendingChanges.length ? null : <NoFolderNotice purpose="see its changes" />;
  else if (git.status === "loading") tree = <div className="dk-changes-hint dk-muted"><span className="status-spinner" aria-hidden="true" /> Checking for changes&hellip;</div>;
  else if (git.status === "error") tree = (
    <div className="dk-empty" role="alert"><div>Couldn&rsquo;t read the Git status.</div><div className="dk-muted">{git.message}</div>
      <div className="dk-pane-fail-actions"><button type="button" className="dk-chip" onClick={refresh}>Try again</button></div></div>
  );
  else if (!git.data.repo) tree = (
    <div className="dk-empty">{git.data.error === "git_not_found" ? "Git isn’t installed or isn’t on your PATH, so file changes can’t be listed." : "Changes need a Git repository. Run git init in this folder to track them."}</div>
  );
  else if (files.length === 0) tree = pendingChanges.length ? null : <div className="dk-empty">No changes</div>;
  else tree = (
    <section className="dk-changes-git" aria-label="Working tree changes">
      <div className="dk-changes-section-head">
        <h3 className="dk-changes-title">{files.length}{git.status === "ready" && git.data.truncated ? "+" : ""} changed {files.length === 1 ? "file" : "files"}</h3>
        <Counts added={totalAdded} removed={totalRemoved} />
        {git.data.branch && <span className="dk-muted dk-ellipsis dk-changes-branch" title="Current branch"><Icon name="gitBranch" size={11} /> {git.data.branch}</span>}
      </div>
      {git.data.truncated && <div className="dk-changes-hint dk-muted">Showing the first {DESKTOP_LIMITS.gitFiles} files.</div>}
      {prefs.list && (
        <ul className="dk-changes-list" aria-label="Changed files">
          {files.map(file => (
            <li key={file.path}>
              <button type="button" className="dk-changes-list-row" title={`${STATUS_LABEL[file.status].text}: ${file.path}`} onClick={() => showFile(file.path)}>
                <span className="dk-changes-badge" data-status={file.status} aria-label={STATUS_LABEL[file.status].text}>{STATUS_LABEL[file.status].letter}</span>
                <NameAndDir path={file.path} />
                <Counts added={file.binary ? undefined : file.added} removed={file.binary ? undefined : file.removed} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="dk-changes-files">
        {files.map((file, index) => {
          const open = isOpen(file.path, index);
          const state = diffs[file.path];
          return (
            <div key={file.path} className="dk-changes-file" role="group" ref={el => { if (el) sections.current.set(file.path, el); else sections.current.delete(file.path); }}
              aria-label={file.path}>
              <header className="dk-changes-file-head">
                <button type="button" className="dk-changes-file-toggle" aria-expanded={open} onClick={() => toggleFile(file.path, index)}>
                  <Icon name={open ? "chevD" : "chevR"} size={11} />
                  <span className="dk-changes-badge" data-status={file.status} title={STATUS_LABEL[file.status].text}>{STATUS_LABEL[file.status].letter}</span>
                  <NameAndDir path={file.path} />
                  {file.oldPath && <span className="dk-muted dk-ellipsis" title={`Renamed from ${file.oldPath}`}>&larr; {baseName(file.oldPath)}</span>}
                  <Counts added={file.binary ? undefined : file.added} removed={file.binary ? undefined : file.removed} />
                </button>
                <button type="button" className="dk-icon-btn" title={file.status === "deleted" ? "File was deleted" : "Open in Files"} aria-label={`Open ${baseName(file.path)} in Files`}
                  disabled={file.status === "deleted"} onClick={() => openInFiles(file.path)}><Icon name="file" size={13} /></button>
              </header>
              {open && (
                <div className="dk-changes-diff" aria-busy={state?.status === "loading" || undefined}>
                  {file.binary ? <div className="dk-diff-note">Binary file not shown.</div>
                    : !state || (state.status === "loading" && state.diff === undefined) ? <div className="dk-changes-hint dk-muted"><span className="status-spinner" aria-hidden="true" /> Loading diff&hellip;</div>
                    : state.status === "error" ? (
                      <div className="dk-diff-note" role="alert">
                        Couldn&rsquo;t load this diff: {state.error}{" "}
                        <button type="button" className="dk-link" onClick={() => setDiffs(prev => { const { [file.path]: _failed, ...rest } = prev; return rest; })}>Retry</button>
                      </div>
                    ) : (
                      <>
                        <DiffView diff={state.diff ?? ""} wrap={prefs.wrap} />
                        {state.truncated && <div className="dk-diff-note">Diff cut off at {formatBytes(DESKTOP_LIMITS.gitDiffBytes)}. Open the file to see the rest.</div>}
                      </>
                    )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );

  const nothing = !review && tree === null;
  return (
    <section className="dk-pane" data-pane="changes" aria-label="Changes">
      <PaneHeader title="Changes" icon="diff" expanded={expanded} onExpand={onExpand} onClose={onClose}
        actions={<>
          <button type="button" className="dk-icon-btn" title="Toggle file list" aria-label="Toggle file list" aria-pressed={prefs.list}
            onClick={() => setPrefs(prev => ({ ...prev, list: !prev.list }))}><Icon name="list" size={14} /></button>
          <button type="button" className="dk-icon-btn" title="Refresh" aria-label="Refresh changes" disabled={!root} onClick={refresh}><Icon name="reset" size={14} /></button>
          <button ref={settingsRef} type="button" className="dk-icon-btn" title="Change view options" aria-label="Change view options" aria-haspopup="menu"
            aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}><Icon name="settings" size={14} /></button>
        </>} />
      <div className="dk-pane-body">
        <div className="dk-changes">
          {review}
          {tree}
          {nothing && <div className="dk-empty">No changes</div>}
        </div>
      </div>
      {settingsOpen && <DkMenu anchor={settingsRef} items={settingsItems()} align="end" label="Change view options"
        onClose={reason => { setSettingsOpen(false); if (reason !== "outside") settingsRef.current?.focus(); }} />}
    </section>
  );
}

const EMPTY: GitFile[] = [];
