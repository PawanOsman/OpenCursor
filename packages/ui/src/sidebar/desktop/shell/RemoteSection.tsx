/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// SSH in the folder switcher: a "Remote (SSH)" submenu (config hosts + saved hosts), the in-window folder browser it
// opens, and the connection chip shown for a remote session.
import * as React from "react";
import { HOST_HOME_PATH, formatHostHomeRef, formatRemoteRef, isHostHomeRef, isRemoteRef, parseRemoteRef, remoteBasename } from "@opencursor/core/remote/ref";
import type { ConnectionState } from "@opencursor/core/remote/types";
import { getDesktopApi, errorText, type SshHostsSnapshot } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import { RemoteFolderBrowser, type RemoteHostChoice } from "./RemoteFolderBrowser";
import "./remote.css";

export { isHostHomeRef, isRemoteRef, remoteBasename };

const statusText = (state?: ConnectionState) => state?.status === "connected" ? "connected" : state?.status === "failed" ? "failed" : state?.status === "connecting" || state?.status === "reconnecting" ? state.status : undefined;

export interface RemoteWorkspaces {
  items: DkMenuItem[];
  dialog: React.ReactNode;
  refresh(): void;
  /** Opens the in-window folder browser on a host (the folder pill of a host chat). */
  browseHost(hostId: string): void;
  /** Display name of a host (its alias), when known. */
  hostLabel(hostId: string): string | undefined;
  /** Recently opened folders on one host, newest first. */
  recentFor(hostId: string): { path: string; ref: string }[];
  /** Opens a remote folder (or, with no path, the host without a folder) and starts a chat there. */
  open(hostId: string, path?: string): void;
}

/**
 * Menu items for "Remote (SSH)" plus the dialog host. Nothing is shown outside the desktop app. `onOpened` runs after a
 * remote folder was chosen (the app then switches to it and starts a chat there).
 */
export function useRemoteWorkspaces(onOpened?: () => void, onHostTerminal?: (hostId: string) => void): RemoteWorkspaces {
  const api = getDesktopApi();
  const [snapshot, setSnapshot] = React.useState<SshHostsSnapshot>();
  const [browse, setBrowse] = React.useState<RemoteHostChoice>();
  const [failure, setFailure] = React.useState<string>();
  const refresh = React.useCallback(() => {
    void api?.ssh?.hosts().then(setSnapshot).catch(() => {});
  }, [api]);
  // Not during startup: listing hosts starts ssh processes in the host, which makes the window stutter while it is still loading.
  React.useEffect(() => {
    // A window that just opened waits until it is 4 s old; later mounts (and pages without idle scheduling) ask at once.
    const wait = typeof window.requestIdleCallback === "function" ? Math.max(0, 4000 - performance.now()) : 0;
    if (!wait) { refresh(); return; }
    const timer = setTimeout(refresh, wait);
    return () => clearTimeout(timer);
  }, [refresh]);
  React.useEffect(() => api?.ssh?.onStatus(({ hostId, state }) => setSnapshot(current => current && { ...current, status: { ...current.status, [hostId]: state } })), [api]);

  const open = (hostId: string, folder?: string) => {
    if (!api) return;
    void api.selectWorkspace(folder ? formatRemoteRef(hostId, folder) : formatHostHomeRef(hostId)).then(() => onOpened?.()).catch(error => setFailure(errorText(error)));
  };
  const labelOf = (hostId: string) => [...(snapshot?.saved ?? []), ...(snapshot?.config ?? [])].find(h => h.id === hostId)?.alias
    ?? [...(snapshot?.saved ?? []), ...(snapshot?.config ?? [])].find(h => h.id === snapshot?.relinks?.[hostId])?.alias;
  const hostApi = {
    browseHost: (hostId: string) => {
      const saved = snapshot?.saved.find(h => h.id === hostId);
      setBrowse({ id: hostId, label: labelOf(hostId) ?? "host", defaultFolder: saved?.defaultFolder });
    },
    hostLabel: labelOf,
    recentFor: (hostId: string) => (snapshot?.recent ?? []).filter(r => r.hostId === hostId && r.path !== HOST_HOME_PATH).slice(0, 5).map(r => ({ path: r.path, ref: formatRemoteRef(r.hostId, r.path) })),
    open,
  };
  if (!api?.ssh) return { items: [], dialog: null, refresh, ...hostApi };
  const hosts: { id: string; label: string; detail?: string; defaultFolder?: string }[] = [
    ...(snapshot?.saved ?? []).map(h => ({ id: h.id, label: h.alias, detail: `${h.user ? h.user + "@" : ""}${h.hostName}`, defaultFolder: h.defaultFolder })),
    ...(snapshot?.config ?? []).map(h => ({ id: h.id, label: h.alias, detail: h.hostName ? `${h.user ? h.user + "@" : ""}${h.hostName}` : undefined })),
  ];
  const items: DkMenuItem[] = [{
    kind: "submenu", label: "Remote (SSH)", icon: "terminal", minWidth: 260,
    items: [
      ...((snapshot?.recent ?? []).filter(r => hosts.some(h => h.id === r.hostId)).slice(0, 5).map((r): DkMenuItem => {
        const host = hosts.find(h => h.id === r.hostId)!;
        return { label: `${host.label}:${r.path}`, icon: "folder", title: `Reopen ${r.path} on ${host.label}`, onSelect: () => { void api.selectWorkspace(formatRemoteRef(r.hostId, r.path)).then(() => onOpened?.()).catch(error => setFailure(errorText(error))); } };
      })),
      ...((snapshot?.recent ?? []).some(r => hosts.some(h => h.id === r.hostId)) ? [{ kind: "separator" } as DkMenuItem] : []),
      ...(hosts.length
        ? hosts.map((h): DkMenuItem => ({ label: h.label, icon: "terminal", title: `${h.detail ? h.detail + ". " : ""}Work on this host; pick a folder later from the folder button`, onSelect: () => open(h.id) }))
        : [{ kind: "label", text: snapshot ? "No SSH hosts yet" : "Looking for SSH hosts…" } as DkMenuItem]),
      ...(onHostTerminal && hosts.length
        ? [
          { kind: "separator" } as DkMenuItem,
          { kind: "submenu", label: "Host terminal (no folder)", icon: "terminal", minWidth: 220, items: hosts.map((h): DkMenuItem => ({ label: h.label, icon: "terminal", title: `Open a shell in the home directory of ${h.label}`, onSelect: () => onHostTerminal(h.id) })) } as DkMenuItem,
        ]
        : []),
      { kind: "separator" },
      { label: "Add SSH host…", icon: "plus", onSelect: () => { void api.settings.open("ssh"); } },
      { label: "Manage hosts…", icon: "settings", onSelect: () => { void api.settings.open("ssh"); } },
    ],
  }];
  const dialog = <>
    {browse && <RemoteFolderBrowser host={browse} onClose={() => setBrowse(undefined)}
      onOpen={path => {
        const host = browse;
        setBrowse(undefined);
        void api.selectWorkspace(formatRemoteRef(host.id, path)).then(() => onOpened?.()).catch(error => setFailure(errorText(error)));
      }} />}
    {failure && <div className="modal-overlay" role="presentation" onClick={() => setFailure(undefined)}><div className="modal-card" role="alertdialog" aria-modal="true" aria-label="Could not open the workspace" onClick={e => e.stopPropagation()}>
      <div className="modal-title">Could not open the workspace</div><div className="modal-body">{failure}</div>
      <div className="modal-actions"><button className="btn-primary" autoFocus onClick={() => setFailure(undefined)}>OK</button></div></div></div>}
  </>;
  return { items, dialog, refresh, ...hostApi };
}

/** Connection state of the host behind a remote workspace; null for local folders. */
export function RemoteStatusChip({ workspace, onOpenTerminal }: { workspace: string | undefined; onOpenTerminal?(): void }) {
  const api = getDesktopApi()?.ssh;
  const parsed = workspace && isRemoteRef(workspace) ? parseRemoteRef(workspace) : undefined;
  const hostId = parsed?.hostId;
  const [state, setState] = React.useState<ConnectionState>();
  const [label, setLabel] = React.useState<string>();
  const [linked, setLinked] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [locate, setLocate] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  const anchor = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!api || !hostId) return;
    let live = true;
    void api.status().then(all => { if (live) setState(all[hostId]); }).catch(() => {});
    void api.hosts().then(h => {
      if (!live) return;
      // A host that was re-linked ("Locate host") shows the label of the host that now serves it.
      const found = [...h.saved, ...h.config].find(x => x.id === hostId) ?? [...h.saved, ...h.config].find(x => x.id === h.relinks?.[hostId]);
      setLinked(!!h.relinks?.[hostId]);
      setLabel(found ? `${"user" in found && found.user ? found.user + "@" : ""}${found.alias}` : undefined);
    }).catch(() => {});
    const off = api.onStatus(event => { if (event.hostId === hostId) setState(event.state); });
    return () => { live = false; off(); };
  }, [api, hostId, reload]);
  if (!api || !hostId) return null;
  const status = state?.status ?? "disconnected";
  const text = label ?? "Unknown host";
  const title = `${text} - ${status}${state?.latencyMs !== undefined ? ` - ${state.latencyMs} ms` : ""}${state?.serverInfo ? ` - ${state.serverInfo.os}` : ""}${state?.error ? ` - ${state.error.message}` : ""}`;
  return <>
    <button ref={anchor} className="dk-remote-chip" data-status={status} aria-haspopup="menu" aria-expanded={open} aria-label={`SSH connection: ${title}`} title={title} onClick={() => setOpen(v => !v)}>
      <span className="dk-remote-dot" aria-hidden="true" /><span>{text}</span>
    </button>
    {open && <DkMenu anchor={anchor} label="SSH connection" onClose={() => setOpen(false)} minWidth={220} items={[
      { kind: "label", text: `${text}: ${statusText(state) ?? "not connected"}` },
      ...(state?.error ? [{ kind: "label", text: state.error.message } as DkMenuItem] : []),
      ...(linked ? [{ label: "Remove host link", icon: "close", title: "Forget which host this workspace was re-linked to", onSelect: () => { void api.unlink(hostId).catch(() => {}).then(() => setReload(n => n + 1)); } } as DkMenuItem] : []),
      ...(label === undefined ? [
        { label: "Locate host…", icon: "search", title: "Use another SSH host for this workspace", onSelect: () => setLocate(true) } as DkMenuItem,
        { label: "Add the host again…", icon: "plus", onSelect: () => { void getDesktopApi()?.settings.open("ssh"); } } as DkMenuItem,
      ] : []),
      { label: status === "connected" || status === "reconnecting" ? "Reconnect" : "Connect", icon: "reset", onSelect: () => { void api.disconnect(hostId).catch(() => {}).then(() => api.connect(hostId)).catch(() => {}); } },
      { label: "Disconnect", icon: "close", disabled: status === "disconnected", onSelect: () => { void api.disconnect(hostId).catch(() => {}); } },
      ...(onOpenTerminal ? [{ label: "Open host terminal", icon: "terminal", onSelect: onOpenTerminal } as DkMenuItem] : []),
      { label: "Copy ssh command", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(`ssh ${label?.split("@").pop() ?? ""}`); } },
      { kind: "separator" },
      { label: "Remote / SSH settings…", icon: "settings", onSelect: () => { void getDesktopApi()?.settings.open("ssh"); } },
    ]} />}
    {locate && hostId && <RelinkDialog hostId={hostId} onClose={() => setLocate(false)} onDone={() => { setLocate(false); setReload(n => n + 1); void api.connect(hostId).catch(() => {}); }} />}
  </>;
}

/** In-window dialog: pick the host that should serve a workspace whose original host no longer exists. */
export function RelinkDialog({ hostId, onClose, onDone }: { hostId: string; onClose(): void; onDone(): void }) {
  const api = getDesktopApi()?.ssh;
  const [hosts, setHosts] = React.useState<{ id: string; label: string; detail?: string }[]>();
  const [choice, setChoice] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();
  React.useEffect(() => {
    let live = true;
    void api?.hosts().then(h => {
      if (!live) return;
      setHosts([...h.saved, ...h.config].map(x => ({ id: x.id, label: x.alias, detail: x.hostName ? `${x.user ? x.user + "@" : ""}${x.hostName}` : undefined })));
    }).catch(e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [api]);
  const previous = React.useRef<Element | null>(null);
  React.useEffect(() => { previous.current = document.activeElement; return () => { (previous.current as HTMLElement | null)?.focus?.(); }; }, []);
  const submit = async () => {
    if (!api || !choice || busy) return;
    setBusy(true); setError(undefined);
    try { await api.relink(hostId, choice); onDone(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div className="modal-card dk-remote-locate" role="dialog" aria-modal="true" aria-label="Locate SSH host" onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
        <div className="modal-title">Locate SSH host</div>
        <div className="modal-body">
          <p>The host this workspace used (<code>{hostId.replace(/^(cfg|saved):/, "")}</code>) is not configured any more. Choose the host that should serve it; your sessions and their files stay as they are. Commands and file changes from those sessions will run on the host you choose, so pick the machine you trust for this project.</p>
          {!hosts ? <div className="dk-remote-state" role="status"><span className="status-spinner" aria-hidden="true" /> Looking for SSH hosts…</div>
            : hosts.length === 0 ? <div className="dk-remote-note" role="status">No SSH hosts are configured. Add one in Settings, Remote / SSH first.</div>
            : <div className="dk-remote-list" role="radiogroup" aria-label="SSH hosts">
              {hosts.map(h => (
                <label key={h.id} className={"dk-remote-item" + (choice === h.id ? " selected" : "")}>
                  <input type="radio" name="relink-host" checked={choice === h.id} onChange={() => setChoice(h.id)} />
                  <span className="dk-remote-name">{h.label}</span>{h.detail && <span className="dk-muted">{h.detail}</span>}
                </label>
              ))}
            </div>}
          {error && <div className="dk-remote-note is-error" role="alert">{error}</div>}
        </div>
        <div className="modal-actions">
          <button className="btn-ghost" autoFocus onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!choice || busy} onClick={() => { void submit(); }}>{busy ? "Linking…" : "Use this host"}</button>
        </div>
      </div>
    </div>
  );
}

export const RemoteGlyph = () => <Icon name="terminal" size={13} />;
