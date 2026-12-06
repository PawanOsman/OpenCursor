/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pieces of the chat window that exist because the app can also be used from a browser (Settings > Remote access):
// - InactiveOverlay: this window is not the one in use; "Use here" takes the app over.
// - FolderPickerHost: the app asks this view to choose a folder (a browser has no OS folder dialog), shown as an in-app picker.
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopViewState, FolderBrowseResult, FolderPickRequest } from "@opencursor/ui/shared/desktopApi";

function errorText(caught: unknown): string {
  const text = caught instanceof Error ? caught.message : String(caught);
  return text.replace(/^\[[A-Z_]+\]\s*/, "");
}

export function useViewState(): DesktopViewState {
  const [view, setView] = useState<DesktopViewState>({ active: true });
  useEffect(() => {
    const api = window.desktop.view;
    if (!api) return;
    let disposed = false;
    void api.state().then(value => { if (!disposed) setView(value); }).catch(() => undefined);
    const stop = api.onActive(value => { if (!disposed) setView(value); });
    return () => { disposed = true; stop(); };
  }, []);
  return view;
}

export function InactiveOverlay({ view }: { view: DesktopViewState }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!view.active) button.current?.focus(); }, [view.active]);
  if (view.active) return null;
  const where = view.activeKind === "browser" ? `a browser${view.activeLabel ? ` (${view.activeLabel})` : ""}` : "the desktop window";
  const takeOver = () => {
    setBusy(true);
    setError("");
    void window.desktop.view!.takeOver().then(
      // A browser starts fresh; the desktop window is reloaded by the app.
      () => { if (window.desktop.web) location.reload(); },
      caught => { setBusy(false); setError(errorText(caught)); },
    );
  };
  return <div className="view-inactive" role="dialog" aria-modal="true" aria-labelledby="view-inactive-title">
    <div className="view-inactive-card">
      <div id="view-inactive-title" className="view-inactive-title">OpenCursor is open in {where}</div>
      <div className="view-inactive-desc">Only one window can use the app at a time. Continue here to move it to this window.</div>
      {error && <div className="view-inactive-error" role="alert">{error}</div>}
      <button ref={button} type="button" className="view-btn is-primary" disabled={busy} onClick={takeOver}>{busy ? "Switching…" : "Use here"}</button>
    </div>
  </div>;
}

/** Answers the app's folder pick requests with an in-app folder browser (web view only). */
export function FolderPickerHost() {
  const [request, setRequest] = useState<FolderPickRequest>();
  useEffect(() => {
    const folders = window.desktop.folders;
    if (!folders.onPickRequest) return;
    return folders.onPickRequest(next => setRequest(previous => {
      // One picker at a time: a newer request replaces an older one, which counts as cancelled.
      if (previous) folders.answerPick?.(previous.id, null);
      return next;
    }));
  }, []);
  const answer = useCallback((path: string | null) => {
    setRequest(current => { if (current) window.desktop.folders.answerPick?.(current.id, path); return undefined; });
  }, []);
  if (!request) return null;
  return <FolderPicker key={request.id} title={request.title} onDone={answer} />;
}

function FolderPicker({ title, onDone }: { title: string; onDone(path: string | null): void }) {
  const [listing, setListing] = useState<FolderBrowseResult>();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const load = useCallback((path?: string) => {
    setLoading(true);
    setError("");
    void window.desktop.folders.browse!(path).then(
      result => { setListing(result); setTyped(result.path); setLoading(false); },
      caught => { setError(errorText(caught)); setLoading(false); },
    );
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onDone(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);
  return <div className="view-inactive is-picker" role="dialog" aria-modal="true" aria-label={title}>
    <div className="view-inactive-card folder-picker">
      <div className="view-inactive-title">{title}</div>
      <form className="folder-picker-path" onSubmit={event => { event.preventDefault(); load(typed.trim()); }}>
        <button type="button" className="view-btn" disabled={!listing?.parent || loading} onClick={() => listing?.parent && load(listing.parent)} aria-label="Up one folder">Up</button>
        <input className="folder-picker-input" aria-label="Folder path" spellCheck={false} autoComplete="off" value={typed} onChange={event => setTyped(event.target.value)} />
        <button type="submit" className="view-btn" disabled={loading}>Go</button>
      </form>
      {listing && <div className="folder-picker-roots">{listing.roots.map(root => <button key={root.path} type="button" className="view-chip" onClick={() => load(root.path)}>{root.name}</button>)}</div>}
      {error && <div className="view-inactive-error" role="alert">{error}</div>}
      <ul className="folder-picker-list" aria-busy={loading || undefined}>
        {listing?.entries.map(entry => <li key={entry.path}><button type="button" onClick={() => load(entry.path)}>{entry.name}</button></li>)}
        {listing && !listing.entries.length && <li className="folder-picker-empty">No folders here</li>}
        {listing?.truncated && <li className="folder-picker-empty">Only the first {listing.entries.length} folders are shown.</li>}
      </ul>
      <div className="folder-picker-actions">
        <span className="folder-picker-current" title={listing?.path}>{listing?.path ?? ""}</span>
        <button type="button" className="view-btn" onClick={() => onDone(null)}>Cancel</button>
        <button type="button" className="view-btn is-primary" disabled={!listing || loading} onClick={() => listing && onDone(listing.path)}>Open this folder</button>
      </div>
    </div>
  </div>;
}
