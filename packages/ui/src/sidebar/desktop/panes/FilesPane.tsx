/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Files pane: lazy tree of the working folder (or the conversation's worktree),
// quick find by name ("?text" searches inside files), and a read-only viewer with
// preview/pinned tabs. Everything goes through window.desktop.fs; the main
// process keeps every path inside the folder.
import { PdfFrame } from "../../components/PdfFrame";
import * as React from "react";
import { DESKTOP_LIMITS, errorCode, errorText, getDesktopApi, previewMimeFor, type FsFindResult, type FsReadResult } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { PaneHeader } from "../dock/PaneHeader";
import { DkMenu, type DkMenuItem } from "../Menu";
import { insertComposerMention, useDesktopSessionSettled } from "../sessionContext";
import { usePersistedState } from "../storage";
import type { PaneProps } from "../types";
import { NoFolderNotice } from "./NoFolderNotice";
import { CodeView } from "./CodeView";
import { MarkdownView } from "../../../shared/MarkdownView";
import { isMarkdownPath } from "../../../shared/markdown";
import { FileTree, fileIcon } from "./FileTree";
import { claimRequest } from "./requests";
import { ancestorsOf, closeTab, flattenTree, NO_TABS, openTab, type DirState, type TabsState } from "./filesModel";
import { baseName, breadcrumbs, formatBytes, joinRoot, parentPath, toRootRelative } from "./pathUtils";

// ---------------------------------------------------------------- preferences

interface FilesPrefs { tree: boolean; wrap: boolean; whitespace: boolean; tabSize: 2 | 4 | 8; treeSide: "left" | "right" }
const DEFAULT_PREFS: FilesPrefs = { tree: true, wrap: false, whitespace: false, tabSize: 4, treeSide: "left" };
function isPrefs(value: unknown): value is FilesPrefs {
  const v = value as Partial<FilesPrefs> | null;
  return !!v && typeof v === "object" && typeof v.tree === "boolean" && typeof v.wrap === "boolean" && typeof v.whitespace === "boolean"
    && (v.tabSize === 2 || v.tabSize === 4 || v.tabSize === 8) && (v.treeSide === "left" || v.treeSide === "right");
}

type Viewer =
  | { status: "idle" }
  | { status: "loading"; path: string }
  | { status: "ready"; path: string; result: FsReadResult }
  | { status: "error"; path: string; code?: string; message: string };

type Search =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; result: FsFindResult; content: boolean }
  | { status: "error"; message: string };

interface MenuState { x: number; y: number; items: DkMenuItem[]; label: string }

const NARROW_WIDTH = 560;
const AUTO_REFRESH_GAP_MS = 1500;

export function FilesPane({ root, visible, expanded, onExpand, onClose, request }: PaneProps) {
  const api = getDesktopApi();
  const session = useDesktopSessionSettled();
  const [prefs, setPrefs] = usePersistedState<FilesPrefs>("files", DEFAULT_PREFS, isPrefs);
  const [dirs, setDirs] = React.useState<Record<string, DirState>>({});
  const [openDirs, setOpenDirs] = React.useState<ReadonlySet<string>>(() => new Set());
  const [tabs, setTabs] = React.useState<TabsState>(NO_TABS);
  const [viewer, setViewer] = React.useState<Viewer>({ status: "idle" });
  const [reloadKey, setReloadKey] = React.useState(0);
  const [filter, setFilter] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [search, setSearch] = React.useState<Search>({ status: "idle" });
  const [jump, setJump] = React.useState<{ line: number; nonce: number } | undefined>();
  const [narrow, setNarrow] = React.useState(true);
  const [narrowTree, setNarrowTree] = React.useState(true);
  const [rootError, setRootError] = React.useState<string | null>(null);
  const [menu, setMenu] = React.useState<MenuState | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);

  const bodyRef = React.useRef<HTMLDivElement>(null);
  const filterRef = React.useRef<HTMLInputElement>(null);
  const settingsRef = React.useRef<HTMLButtonElement>(null);
  const menuAnchor = React.useRef<HTMLSpanElement>(null);
  const generation = React.useRef(0);
  const viewerToken = React.useRef(0);
  const searchToken = React.useRef(0);
  const lastRefresh = React.useRef(0);
  const openRef = React.useRef(openDirs);
  openRef.current = openDirs;
  const dirsRef = React.useRef(dirs);
  dirsRef.current = dirs;
  const jumpCounter = React.useRef(0);

  // ------------------------------------------------------------ tree loading

  const loadDir = React.useCallback(async (path: string, silent = false) => {
    if (!api || !root) return;
    const mine = generation.current;
    if (!silent) setDirs(prev => ({ ...prev, [path]: { entries: prev[path]?.entries ?? [], truncated: prev[path]?.truncated ?? false, status: "loading" } }));
    try {
      const result = await api.fs.list({ root, path });
      if (mine !== generation.current) return;
      setDirs(prev => ({ ...prev, [path]: { entries: result.entries, truncated: result.truncated, status: "ready" } }));
      if (path === "") setRootError(null);
    } catch (error) {
      if (mine !== generation.current) return;
      const code = errorCode(error);
      if (path === "") setRootError(code === "BAD_ROOT" || code === "NOT_FOUND" ? "BAD_ROOT" : errorText(error));
      else if (code === "NOT_FOUND" || code === "NOT_A_DIRECTORY") {
        // The folder disappeared (deleted outside the app): collapse it instead of showing an error row.
        setOpenDirs(prev => { const next = new Set(prev); next.delete(path); return next; });
        setDirs(prev => { const { [path]: _gone, ...rest } = prev; return rest; });
        return;
      }
      setDirs(prev => ({ ...prev, [path]: { entries: prev[path]?.entries ?? [], truncated: false, status: "error", error: errorText(error) } }));
    }
  }, [api, root]);

  // A different folder (or no folder) starts from scratch.
  React.useEffect(() => {
    generation.current++;
    viewerToken.current++;
    searchToken.current++;
    setDirs({}); setOpenDirs(new Set()); setTabs(NO_TABS); setViewer({ status: "idle" });
    setFilter(""); setQuery(""); setSearch({ status: "idle" }); setRootError(null); setNarrowTree(true); setMenu(null);
    if (api && root) { lastRefresh.current = Date.now(); void loadDir(""); }
  }, [api, root, loadDir]);

  const refresh = React.useCallback(() => {
    if (!api || !root) return;
    lastRefresh.current = Date.now();
    void loadDir("", true);
    for (const path of openRef.current) void loadDir(path, true);
    setReloadKey(key => key + 1);
  }, [api, root, loadDir]);

  // Refresh when the window regains focus, when the pane becomes visible again, and when an agent run ends.
  React.useEffect(() => {
    if (!visible) return;
    const maybe = () => { if (Date.now() - lastRefresh.current > AUTO_REFRESH_GAP_MS) refresh(); };
    window.addEventListener("focus", maybe);
    maybe();
    return () => window.removeEventListener("focus", maybe);
  }, [visible, refresh]);
  const wasRunning = React.useRef(session.running);
  React.useEffect(() => {
    if (wasRunning.current && !session.running && visible) refresh();
    wasRunning.current = session.running;
  }, [session.running, visible, refresh]);

  // ------------------------------------------------------------ layout

  React.useEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setNarrow(width < NARROW_WIDTH);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const treeShown = narrow ? narrowTree : prefs.tree;
  const viewerShown = !narrow || !narrowTree;

  // ------------------------------------------------------------ opening files

  const toggleDir = React.useCallback((path: string) => {
    const wasOpen = openRef.current.has(path);
    setOpenDirs(prev => { const next = new Set(prev); if (wasOpen) next.delete(path); else next.add(path); return next; });
    if (!wasOpen && dirsRef.current[path]?.status !== "ready") void loadDir(path);
  }, [loadDir]);

  const revealInTree = React.useCallback((path: string, self = false) => {
    const folders = ancestorsOf(path).filter(Boolean);
    if (self && path) folders.push(path);
    if (folders.length) setOpenDirs(prev => { const next = new Set(prev); for (const f of folders) next.add(f); return next; });
    for (const folder of folders) if (dirsRef.current[folder]?.status !== "ready") void loadDir(folder);
  }, [loadDir]);

  const openFile = React.useCallback((path: string, options: { pin?: boolean; line?: number; reveal?: boolean } = {}) => {
    setTabs(prev => openTab(prev, path, options.pin));
    if (options.line) setJump({ line: options.line, nonce: ++jumpCounter.current });
    else setJump(undefined);
    if (options.reveal) revealInTree(path);
    setNarrowTree(false);
    setNotice(null);
  }, [revealInTree]);

  // Another pane (Changes, the title row) asked to show a file.
  React.useEffect(() => {
    if (!claimRequest("file", request) || request.arg.kind !== "file") return;
    const rel = toRootRelative(root, request.arg.path);
    if (rel) openFile(rel, { pin: true, line: request.arg.line, reveal: true });
  }, [request, root, openFile]);

  // ------------------------------------------------------------ viewer

  const active = tabs.active;
  React.useEffect(() => {
    if (!api || !root || !active) { setViewer({ status: "idle" }); return; }
    const token = ++viewerToken.current;
    setViewer(prev => prev.status === "ready" && prev.path === active ? prev : { status: "loading", path: active });
    api.fs.read({ root, path: active }).then(result => {
      if (token === viewerToken.current) setViewer({ status: "ready", path: active, result });
    }, error => {
      if (token === viewerToken.current) setViewer({ status: "error", path: active, code: errorCode(error), message: errorText(error) });
    });
  }, [api, root, active, reloadKey]);

  // ------------------------------------------------------------ search

  React.useEffect(() => {
    const timer = setTimeout(() => setQuery(filter), 200);
    return () => clearTimeout(timer);
  }, [filter]);
  React.useEffect(() => {
    const content = query.startsWith("?");
    const text = (content ? query.slice(1) : query).trim();
    const token = ++searchToken.current;
    if (!api || !root || text.length < (content ? 2 : 1)) { setSearch({ status: "idle" }); return; }
    setSearch({ status: "loading" });
    api.fs.find({ root, query: text, content, scope: "files" }).then(result => {
      if (token === searchToken.current) setSearch({ status: "ready", result, content });
    }, error => {
      if (token === searchToken.current) setSearch({ status: "error", message: errorText(error) });
    });
  }, [api, root, query]);

  const searching = filter.trim().length > 0;

  // ------------------------------------------------------------ actions

  const absolute = (rel: string) => root ? joinRoot(root, rel) : rel;
  const copy = (text: string) => { void api?.system.copyText(text).catch(() => setNotice("Couldn't copy to the clipboard.")); };
  const reveal = (rel: string) => { if (root?.startsWith("ssh://")) { setNotice("Files on an SSH host cannot be revealed in the local file manager."); return; } void api?.system.reveal({ root, path: rel }).catch(error => setNotice(errorText(error))); };
  const addToChat = (rel: string, dir: boolean) => insertComposerMention({ kind: dir ? "folder" : "file", path: absolute(rel), name: baseName(rel) || rel });

  const entryMenu = (path: string, dir: boolean, x: number, y: number) => {
    const items: DkMenuItem[] = [
      { label: "Add to chat", icon: "plus", onSelect: () => addToChat(path, dir) },
      { kind: "separator" },
      { label: "Copy path", icon: "copy", onSelect: () => copy(absolute(path)) },
      { label: "Copy relative path", onSelect: () => copy(path) },
      { label: "Reveal in file manager", icon: "externalLink", onSelect: () => reveal(path) },
    ];
    if (dir) items.push({ kind: "separator" }, { label: "Refresh", icon: "reset", onSelect: () => void loadDir(path, true) });
    setMenu({ x, y, items, label: baseName(path) });
  };

  const focusFilter = () => { filterRef.current?.focus(); filterRef.current?.select(); };
  const toggleTree = () => { if (narrow) setNarrowTree(value => !value); else setPrefs(prev => ({ ...prev, tree: !prev.tree })); };

  const onSectionKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") { event.preventDefault(); if (!treeShown) toggleTree(); requestAnimationFrame(focusFilter); }
    else if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "y") { event.preventDefault(); toggleTree(); }
  };

  const settingsItems = (): DkMenuItem[] => [
    { kind: "check", label: "Show file tree", checked: treeShown, shortcut: "Ctrl+Shift+Y", onSelect: toggleTree },
    { kind: "submenu", label: "Tree position", hint: prefs.treeSide === "left" ? "Left" : "Right", items: [
      { kind: "radio", label: "Left", checked: prefs.treeSide === "left", onSelect: () => setPrefs(prev => ({ ...prev, treeSide: "left" })) },
      { kind: "radio", label: "Right", checked: prefs.treeSide === "right", onSelect: () => setPrefs(prev => ({ ...prev, treeSide: "right" })) },
    ] },
    { kind: "separator" },
    { kind: "check", label: "Wrap long lines", checked: prefs.wrap, onSelect: () => setPrefs(prev => ({ ...prev, wrap: !prev.wrap })) },
    { kind: "check", label: "Show whitespace", checked: prefs.whitespace, onSelect: () => setPrefs(prev => ({ ...prev, whitespace: !prev.whitespace })) },
    { kind: "submenu", label: "Tab size", hint: String(prefs.tabSize), items: ([2, 4, 8] as const).map((size): DkMenuItem => ({ kind: "radio", label: String(size), checked: prefs.tabSize === size, onSelect: () => setPrefs(prev => ({ ...prev, tabSize: size })) })) },
  ];

  // ------------------------------------------------------------ render parts

  const rows = React.useMemo(() => flattenTree(dirs, openDirs), [dirs, openDirs]);
  const folderName = root ? baseName(root) : "";

  const header = (
    <PaneHeader title="Files" icon="folder" expanded={expanded} onExpand={onExpand} onClose={onClose}
      actions={<>
        <button type="button" className="dk-icon-btn" title="Search files (Ctrl+P)" aria-label="Search files" disabled={!root}
          onClick={() => { if (!treeShown) toggleTree(); requestAnimationFrame(focusFilter); }}><Icon name="search" size={14} /></button>
        <button type="button" className="dk-icon-btn" title="Toggle file tree (Ctrl+Shift+Y)" aria-label="Toggle file tree" aria-pressed={treeShown}
          onClick={toggleTree}><Icon name="sidebar" size={14} /></button>
        <button type="button" className="dk-icon-btn" title="Refresh" aria-label="Refresh files" disabled={!root} onClick={refresh}><Icon name="reset" size={14} /></button>
        <button ref={settingsRef} type="button" className="dk-icon-btn" title="File view options" aria-label="File view options" aria-haspopup="menu"
          aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}><Icon name="settings" size={14} /></button>
      </>} />
  );

  let body: React.ReactNode;
  if (!api) body = <div className="dk-empty">Files are available in the desktop app.</div>;
  else if (!root) body = <NoFolderNotice purpose="browse its files" />;
  else if (rootError === "BAD_ROOT") body = (
    <div className="dk-empty" role="alert">
      <div>The folder couldn&rsquo;t be reached.</div>
      <div className="dk-muted dk-ellipsis" title={root}>{root}</div>
      <button type="button" className="dk-chip" onClick={() => { setRootError(null); void loadDir(""); }}>Try again</button>
    </div>
  );
  else {
    const treePanel = treeShown && (
      <div className="dk-files-side" data-side={prefs.treeSide} data-full={narrow || undefined}>
        <div className="dk-files-filter">
          <Icon name="search" size={13} />
          <input ref={filterRef} className="dk-field" type="text" value={filter} placeholder="Filter, or ? to search in files" aria-label="Filter files by name, or start with ? to search inside files"
            spellCheck={false} autoComplete="off"
            onChange={event => setFilter(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape" && filter) { event.preventDefault(); event.stopPropagation(); setFilter(""); }
              else if (event.key === "ArrowDown") { event.preventDefault(); bodyRef.current?.querySelector<HTMLElement>(".dk-files-hit, .dk-tree")?.focus(); }
              else if (event.key === "Enter" && search.status === "ready") { const hit = search.result.results[0]; if (hit) openFile(hit.path, { line: hit.line, reveal: true }); }
            }} />
          {filter && <button type="button" className="dk-icon-btn" title="Clear filter" aria-label="Clear filter" onClick={() => { setFilter(""); filterRef.current?.focus(); }}><Icon name="close" size={12} /></button>}
        </div>
        {searching
          ? <SearchResults search={search} filter={filter} onOpen={(path, line) => openFile(path, { line, reveal: true })} />
          : <FileTree rows={rows} selected={active} label={`Files in ${folderName || "folder"}`}
              onOpenFile={(entry, pin) => openFile(entry.path, { pin })} onToggleDir={entry => toggleDir(entry.path)}
              onContextMenu={(entry, x, y) => entryMenu(entry.path, entry.dir, x, y)} onRetry={dir => void loadDir(dir)} />}
      </div>
    );
    const viewerPanel = viewerShown && (
      <div className="dk-files-main">
        <TabStrip tabs={tabs} onSelect={path => setTabs(prev => openTab(prev, path))} onPin={path => setTabs(prev => openTab(prev, path, true))}
          onClose={path => setTabs(prev => closeTab(prev, path))} />
        {active && (
          <PathBar path={active} size={viewer.status === "ready" ? viewer.result.size : undefined}
            onCrumb={path => { revealInTree(path, true); if (narrow) setNarrowTree(true); }}
            onCopy={() => copy(absolute(active))} onReveal={() => reveal(active)} onAdd={() => addToChat(active, false)} />
        )}
        <div className="dk-files-view" aria-busy={viewer.status === "loading" || undefined}>
          <ViewerBody viewer={viewer} active={active} prefs={prefs} jump={jump}
            onReveal={reveal} onCloseTab={path => setTabs(prev => closeTab(prev, path))} />
        </div>
      </div>
    );
    body = (
      <div className="dk-files-layout" data-narrow={narrow || undefined}>
        {prefs.treeSide === "left" || narrow ? <>{treePanel}{viewerPanel}</> : <>{viewerPanel}{treePanel}</>}
      </div>
    );
  }

  return (
    <section className="dk-pane" data-pane="files" aria-label="Files" onKeyDown={onSectionKeyDown}>
      {header}
      <div ref={bodyRef} className="dk-pane-body dk-files">
        {body}
        {notice && <div className="dk-files-notice" role="status"><span className="dk-ellipsis">{notice}</span><button type="button" className="dk-icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" size={12} /></button></div>}
      </div>
      {settingsOpen && <DkMenu anchor={settingsRef} items={settingsItems()} align="end" label="File view options"
        onClose={reason => { setSettingsOpen(false); if (reason !== "outside") settingsRef.current?.focus(); }} />}
      {menu && (
        <>
          <span ref={menuAnchor} aria-hidden="true" style={{ position: "fixed", left: menu.x, top: menu.y, width: 0, height: 0 }} />
          <DkMenu anchor={menuAnchor} items={menu.items} label={menu.label} onClose={() => setMenu(null)} />
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- pieces

function SearchResults({ search, filter, onOpen }: { search: Search; filter: string; onOpen(path: string, line?: number): void }) {
  const content = filter.trimStart().startsWith("?");
  const needed = content ? 2 : 1;
  const text = (content ? filter.trimStart().slice(1) : filter).trim();
  if (text.length < needed) return <div className="dk-files-hint dk-muted">{content ? "Type at least 2 characters to search inside files." : "Type to filter by file name."}</div>;
  if (search.status === "loading" || search.status === "idle") return <div className="dk-files-hint dk-muted"><span className="status-spinner" aria-hidden="true" /> Searching…</div>;
  if (search.status === "error") return <div className="dk-files-hint dk-error-text" role="alert">{search.message}</div>;
  const { results, truncated } = search.result;
  if (results.length === 0) return <div className="dk-files-hint dk-muted">{content ? "No matches inside files." : "No files match."}</div>;
  const move = (event: React.KeyboardEvent<HTMLElement>) => {
    const list = event.currentTarget.closest('[role="list"]');
    const items = list ? [...list.querySelectorAll<HTMLElement>(".dk-files-hit")] : [];
    const at = items.indexOf(event.currentTarget);
    if (event.key === "ArrowDown") { event.preventDefault(); items[Math.min(items.length - 1, at + 1)]?.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); if (at <= 0) document.querySelector<HTMLElement>(".dk-files-filter input")?.focus(); else items[at - 1]?.focus(); }
  };
  return (
    <div className="dk-files-results">
      <div role="list" aria-label="Search results">
        {results.map((hit, index) => (
          <div key={`${hit.path}:${hit.line ?? 0}:${index}`} role="listitem">
            <button type="button" className="dk-files-hit" title={hit.path} onKeyDown={move} onClick={() => onOpen(hit.path, hit.line)}>
              <Icon name={fileIcon({ name: baseName(hit.path), path: hit.path, dir: false, size: 0 })} size={14} />
              <span className="dk-files-hit-main">
                <span className="dk-files-hit-name dk-ellipsis">{baseName(hit.path)}{hit.line ? <span className="dk-muted">:{hit.line}</span> : null}</span>
                <span className="dk-files-hit-dir dk-muted dk-ellipsis">{hit.text ?? parentPath(hit.path)}</span>
              </span>
            </button>
          </div>
        ))}
      </div>
      {truncated && <div className="dk-files-hint dk-muted">Showing the first {DESKTOP_LIMITS.fsFindResults} results. Narrow the search to see more.</div>}
    </div>
  );
}

function TabStrip({ tabs, onSelect, onPin, onClose }: { tabs: TabsState; onSelect(path: string): void; onPin(path: string): void; onClose(path: string): void }) {
  if (tabs.tabs.length === 0) return null;
  return (
    <div className="dk-files-tabs" role="tablist" aria-label="Open files">
      {tabs.tabs.map(tab => {
        const selected = tab.path === tabs.active;
        return (
          <div key={tab.path} className="dk-files-tab" data-selected={selected || undefined} data-preview={!tab.pinned || undefined}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.path); } }}>
            <button type="button" role="tab" aria-selected={selected} className="dk-files-tab-main" title={tab.path + (tab.pinned ? "" : " (preview)")}
              onClick={() => onSelect(tab.path)} onDoubleClick={() => onPin(tab.path)}
              onKeyDown={event => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                const next = event.currentTarget.closest(".dk-files-tab")?.[event.key === "ArrowRight" ? "nextElementSibling" : "previousElementSibling"];
                const target = next?.querySelector<HTMLElement>("[role='tab']");
                if (target) { event.preventDefault(); target.focus(); target.click(); }
              }}>
              <Icon name={fileIcon({ name: baseName(tab.path), path: tab.path, dir: false, size: 0 })} size={13} />
              <span className="dk-ellipsis">{baseName(tab.path)}</span>
            </button>
            <button type="button" className="dk-files-tab-close" title="Close" aria-label={`Close ${baseName(tab.path)}`} onClick={() => onClose(tab.path)}><Icon name="close" size={11} /></button>
          </div>
        );
      })}
    </div>
  );
}

function PathBar({ path, size, onCrumb, onCopy, onReveal, onAdd }: {
  path: string; size?: number; onCrumb(path: string): void; onCopy(): void; onReveal(): void; onAdd(): void;
}) {
  const crumbs = breadcrumbs(path);
  return (
    <div className="dk-files-pathbar">
      <nav className="dk-files-crumbs" aria-label="File path">
        {crumbs.map((crumb, index) => index === crumbs.length - 1
          ? <span key={crumb.path} className="dk-files-crumb current" aria-current="page">{crumb.name}</span>
          : <React.Fragment key={crumb.path}>
              <button type="button" className="dk-files-crumb" title={`Show ${crumb.path} in the tree`} onClick={() => onCrumb(crumb.path)}>{crumb.name}</button>
              <Icon name="chevR" size={10} />
            </React.Fragment>)}
      </nav>
      {size !== undefined && <span className="dk-muted dk-files-size">{formatBytes(size)}</span>}
      <button type="button" className="dk-icon-btn" title="Add to chat" aria-label="Add file to chat" onClick={onAdd}><Icon name="plus" size={13} /></button>
      <button type="button" className="dk-icon-btn" title="Copy path" aria-label="Copy file path" onClick={onCopy}><Icon name="copy" size={13} /></button>
      <button type="button" className="dk-icon-btn" title="Reveal in file manager" aria-label="Reveal in file manager" onClick={onReveal}><Icon name="externalLink" size={13} /></button>
    </div>
  );
}

function ViewerBody({ viewer, active, prefs, jump, onReveal, onCloseTab }: {
  viewer: Viewer; active: string | null; prefs: FilesPrefs; jump?: { line: number; nonce: number };
  onReveal(path: string): void; onCloseTab(path: string): void;
}) {
  if (!active || viewer.status === "idle") return <div className="dk-empty">Select a file to view it.</div>;
  if (viewer.status === "loading" || viewer.path !== active) return <div className="dk-files-center dk-muted"><span className="status-spinner" aria-hidden="true" /> Opening {baseName(active)}…</div>;
  if (viewer.status === "error") {
    const gone = viewer.code === "NOT_FOUND";
    return (
      <div className="dk-empty" role="alert">
        <div>{gone ? "This file no longer exists." : viewer.code === "TOO_LARGE" ? "This file is too large to show." : "This file couldn't be opened."}</div>
        {!gone && viewer.message && <div className="dk-muted">{viewer.message}</div>}
        <div className="dk-pane-fail-actions">
          {gone ? <button type="button" className="dk-chip" onClick={() => onCloseTab(viewer.path)}>Close tab</button>
            : <button type="button" className="dk-chip" onClick={() => onReveal(viewer.path)}>Reveal in file manager</button>}
        </div>
      </div>
    );
  }
  const { result } = viewer;
  if (result.preview) {
    return (
      <div className="dk-files-image" data-kind={result.preview.mime.split("/")[0]}>
        {result.preview.mime.startsWith("video/") ? <video src={result.preview.dataUrl} controls preload="metadata" aria-label={baseName(viewer.path)} />
          : result.preview.mime.startsWith("audio/") ? <audio src={result.preview.dataUrl} controls preload="metadata" aria-label={baseName(viewer.path)} />
          : result.preview.mime === "application/pdf" ? <PdfFrame className="dk-files-pdf" dataUrl={result.preview.dataUrl} title={baseName(viewer.path)} />
          : <img src={result.preview.dataUrl} alt={baseName(viewer.path)} />}
        <div className="dk-muted">{result.preview.mime} &middot; {formatBytes(result.size)} &middot; <button type="button" className="dk-chip" onClick={() => onReveal(viewer.path)}>Show in file manager</button></div>
      </div>
    );
  }
  if (result.binary) {
    return (
      <div className="dk-empty">
        <div>{result.size > DESKTOP_LIMITS.fsPreviewBytes && previewMimeFor(viewer.path) ? `This file (${formatBytes(result.size)}) is too large to preview here.` : `Binary file (${formatBytes(result.size)}) can’t be shown here.`}</div>
        <div className="dk-pane-fail-actions"><button type="button" className="dk-chip" onClick={() => onReveal(viewer.path)}>Reveal in file manager</button></div>
      </div>
    );
  }
  if (result.size === 0) return <div className="dk-empty">This file is empty.</div>;
  return <TextFile result={result} path={viewer.path} prefs={prefs} jump={jump} />;
}

/** A text file: Markdown is drawn formatted (Source toggles the raw text), everything else as highlighted code. */
function TextFile({ result, path, prefs, jump }: { result: FsReadResult; path: string; prefs: FilesPrefs; jump?: { line: number; nonce: number } }) {
  const markdown = isMarkdownPath(path);
  const [source, setSource] = React.useState(false);
  React.useEffect(() => { setSource(false); }, [path]);
  const formatted = markdown && !source;
  return (
    <>
      {result.truncated && <div className="dk-files-banner" role="status">Showing the first {formatBytes(DESKTOP_LIMITS.fsReadBytes)} of {formatBytes(result.size)}.</div>}
      {markdown && <div className="dk-files-mdbar"><button type="button" className="dk-chip" aria-pressed={!formatted} onClick={() => setSource(value => !value)}>{formatted ? "Source" : "Preview"}</button></div>}
      {formatted
        ? <div className="dk-files-md" tabIndex={0} role="region" aria-label={`Contents of ${path}`}><MarkdownView text={result.text} /></div>
        : <CodeView text={result.text} path={path} wrap={prefs.wrap} tabSize={prefs.tabSize} whitespace={prefs.whitespace} line={jump?.line} jumpNonce={jump?.nonce} />}
    </>
  );
}
