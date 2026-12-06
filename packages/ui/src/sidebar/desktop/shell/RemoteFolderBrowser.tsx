/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-window folder browser for an SSH host: connect (questions appear as dialogs), browse directories over ssh, pick a
// folder to work in. Never opens an OS window.
import * as React from "react";
import { getDesktopApi, errorText, type SshListResult } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import "./remote.css";

export interface RemoteHostChoice { id: string; label: string; defaultFolder?: string }

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), [tabindex="0"]';
const parentOf = (p: string) => (p === "/" ? "/" : p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/");
const joinPath = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

/** Breadcrumb segments of an absolute posix path. */
export function crumbs(p: string): { name: string; path: string }[] {
  const out = [{ name: "/", path: "/" }];
  let acc = "";
  for (const part of p.split("/").filter(Boolean)) { acc += `/${part}`; out.push({ name: part, path: acc }); }
  return out;
}

export function RemoteFolderBrowser({ host, onOpen, onClose }: { host: RemoteHostChoice; onOpen(path: string): void; onClose(): void }) {
  const api = getDesktopApi()?.ssh;
  const card = React.useRef<HTMLDivElement>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  const [phase, setPhase] = React.useState<"connecting" | "ready" | "error">("connecting");
  const [error, setError] = React.useState<string>();
  const [listing, setListing] = React.useState<SshListResult>();
  const [loading, setLoading] = React.useState(false);
  const [files, setFiles] = React.useState(false);
  const [pathText, setPathText] = React.useState("");
  const [home, setHome] = React.useState("/");
  const [creating, setCreating] = React.useState<string>();
  const [selected, setSelected] = React.useState<string>();
  const seq = React.useRef(0);
  const titleId = React.useId();

  // Modal behaviour: focus trap, Esc, focus restored. A host question (password, host key) takes priority while it is up.
  React.useEffect(() => {
    const dialog = card.current!;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const items = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
    (dialog.querySelector<HTMLElement>("[data-dialog-autofocus]") ?? items()[0] ?? dialog).focus({ preventScroll: true });
    const prompted = () => !!document.querySelector("[data-host-prompt]");
    const keydown = (event: KeyboardEvent) => {
      if (prompted()) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(); return; }
      if (event.key !== "Tab") return;
      const list = items();
      const first = list[0] ?? dialog, last = list[list.length - 1] ?? dialog;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { event.preventDefault(); first.focus(); }
    };
    const focusin = (event: FocusEvent) => { if (!prompted() && !dialog.contains(event.target as Node)) (items()[0] ?? dialog).focus({ preventScroll: true }); };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focusin);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const go = React.useCallback(async (target: string, showFiles = files) => {
    if (!api) return;
    const mine = ++seq.current;
    setLoading(true); setError(undefined);
    try {
      const result = await api.list({ hostId: host.id, path: target, files: showFiles });
      if (mine !== seq.current) return;
      setListing(result); setPathText(result.path); setSelected(undefined); setPhase("ready");
    } catch (e) {
      if (mine !== seq.current) return;
      setError(errorText(e));
      setPhase(listing ? "ready" : "error");
    } finally { if (mine === seq.current) setLoading(false); }
  }, [api, host.id, files, listing]);

  const start = React.useCallback(async () => {
    if (!api) { setError("Remote workspaces are available in the desktop app only."); setPhase("error"); return; }
    setPhase("connecting"); setError(undefined);
    try {
      const state = await api.connect(host.id);
      if (state.status !== "connected") { setError(state.error ? `${state.error.message}${state.error.hint ? ` ${state.error.hint}` : ""}` : "Could not connect."); setPhase("error"); return; }
      const h = await api.home(host.id);
      setHome(h.home);
      await go(host.defaultFolder && host.defaultFolder.startsWith("/") ? host.defaultFolder : h.home, false);
    } catch (e) { setError(errorText(e)); setPhase("error"); }
  }, [api, host.id, host.defaultFolder]);
  React.useEffect(() => { void start(); }, []);

  const current = listing?.path;
  const create = async () => {
    const name = (creating ?? "").trim();
    if (!name || !current || !api) return;
    if (/[/\0]/.test(name)) { setError("A folder name cannot contain /."); return; }
    try { await api.mkdir({ hostId: host.id, path: joinPath(current, name) }); setCreating(undefined); await go(joinPath(current, name)); }
    catch (e) { setError(errorText(e)); }
  };
  const open = (path: string) => onOpen(path);

  return (
    <div className="modal-overlay dk-prompt-overlay" data-remote-browser
      onMouseDown={event => { if (event.target === event.currentTarget) event.preventDefault(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={card} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="modal-card dk-remote-browser">
        <div className="dk-prompt-head">
          <h2 id={titleId} className="modal-title dk-prompt-title">Open a folder on {host.label}</h2>
          <button type="button" className="dk-icon-btn" onClick={onClose} aria-label="Close dialog" title="Close"><Icon name="close" size={15} /></button>
        </div>

        {phase === "connecting" && <div className="dk-remote-state" role="status"><span className="llama-spinner" /> Connecting to {host.label}. Questions about the host key or password appear as dialogs.</div>}
        {phase === "error" && (
          <div className="dk-remote-state is-error" role="alert">
            <div>{error ?? "Could not connect."}</div>
            <div className="dk-remote-row">
              <button type="button" className="btn-primary" data-dialog-autofocus onClick={() => void start()}>Retry</button>
              <button type="button" className="btn-ghost" onClick={() => { void getDesktopApi()?.settings.open("ssh"); onClose(); }}>Open SSH settings</button>
            </div>
          </div>
        )}

        {phase === "ready" && listing && (
          <>
            <form className="dk-remote-path" onSubmit={event => { event.preventDefault(); const next = pathText.trim(); if (next.startsWith("/") || next === "~") void go(next === "~" ? home : next); else setError("Enter an absolute path such as /home/you/project."); }}>
              <input aria-label="Remote path" value={pathText} onChange={event => setPathText(event.target.value)} spellCheck={false} data-dialog-autofocus />
              <button type="submit" className="btn-ghost" disabled={loading}>Go</button>
            </form>
            <div className="dk-remote-bar">
              <nav aria-label="Path" className="dk-remote-crumbs">
                {crumbs(listing.path).map((c, i, all) => <button key={c.path} type="button" className="dk-remote-crumb" aria-current={i === all.length - 1 ? "page" : undefined} onClick={() => void go(c.path)}>{c.name}</button>)}
              </nav>
              <button type="button" className="btn-ghost sm" onClick={() => void go(home)}>Home</button>
              <button type="button" className="btn-ghost sm" onClick={() => void go("/")}>/</button>
              <label className="dk-remote-check"><input type="checkbox" checked={files} onChange={event => { setFiles(event.target.checked); void go(listing.path, event.target.checked); }} /> Show files</label>
            </div>
            {error && <div className="dk-remote-note is-error" role="alert">{error}</div>}
            <div className="dk-remote-list" role="listbox" aria-label="Folders" aria-busy={loading}>
              {listing.path !== "/" && <button type="button" role="option" aria-selected={false} className="dk-remote-item" onClick={() => void go(parentOf(listing.path))}><Icon name="chevU" size={13} /><span>..</span></button>}
              {listing.entries.map(entry => (
                <button key={entry.name} type="button" role="option" aria-selected={selected === entry.name} className={"dk-remote-item" + (selected === entry.name ? " selected" : "") + (entry.dir ? "" : " is-file")}
                  onClick={() => (entry.dir ? setSelected(entry.name) : undefined)} onDoubleClick={() => { if (entry.dir) void go(joinPath(listing.path, entry.name)); }}
                  onKeyDown={event => { if (event.key === "Enter" && entry.dir) { event.preventDefault(); void go(joinPath(listing.path, entry.name)); } }}>
                  <Icon name={entry.dir ? "folder" : "file"} size={13} /><span className="dk-remote-name">{entry.name}</span>{entry.link && <span className="dk-muted">link</span>}
                </button>
              ))}
              {!listing.entries.length && !loading && <div className="dk-remote-empty">{files ? "This folder is empty." : "No sub folders."}</div>}
              {listing.truncated && <div className="dk-remote-empty">Showing the first entries only.</div>}
            </div>
            <div className="dk-remote-actions">
              {creating === undefined
                ? <button type="button" className="btn-ghost" onClick={() => setCreating("")}>New folder</button>
                : <form className="dk-remote-new" onSubmit={event => { event.preventDefault(); void create(); }}>
                    <input aria-label="New folder name" value={creating} autoFocus onChange={event => setCreating(event.target.value)} placeholder="folder name" spellCheck={false} />
                    <button type="submit" className="btn-ghost" disabled={!creating.trim()}>Create</button>
                    <button type="button" className="btn-ghost" onClick={() => setCreating(undefined)}>Cancel</button>
                  </form>}
              <span className="dk-spacer" />
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              {selected && <button type="button" className="btn-ghost" onClick={() => open(joinPath(listing.path, selected))}>Open "{selected}"</button>}
              <button type="button" className="btn-primary" onClick={() => open(listing.path)}>Open this folder</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
