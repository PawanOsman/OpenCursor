/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Environment pills above the composer of a new chat: where the agent runs (this computer),
// which folder it works in, and the git branch.
import * as React from "react";
import { NO_FOLDER_LABEL } from "@opencursor/core/shared/sessionManage";
import { getDesktopApi, type RecentFolder } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import type { EnvPillsProps } from "../types";
import { useFolderSwitch } from "./ConfirmDialog";
import { isHostHomeRef, isRemoteRef, remoteBasename, useRemoteWorkspaces } from "./RemoteSection";
import { parseRemoteRef } from "@opencursor/core/remote/ref";
import { useDesktopSession } from "../sessionContext";
import { ADMIN_TIP, copyText, folderName, platformName, USER_TIP } from "./shellUtils";

/** More recent folders than this collapse into a "Recent folders" submenu. */
const RECENT_FLAT_MAX = 4;
type Open = "local" | "folder" | "branch" | null;

export function EnvPills({ environment, onChooseFolder, onCloseFolder, onNewWorktree }: EnvPillsProps) {
  const [open, setOpen] = React.useState<Open>(null);
  const [recent, setRecent] = React.useState<RecentFolder[]>([]);
  const local = React.useRef<HTMLButtonElement>(null);
  const folder = React.useRef<HTMLButtonElement>(null);
  const branch = React.useRef<HTMLButtonElement>(null);
  const switcher = useFolderSwitch(onChooseFolder, { hasFolder: !!environment.workspace, onCloseFolder });
  // The terminal pane belongs to the title row's dock controller; it listens for this event.
  const remote = useRemoteWorkspaces(undefined, hostId => window.dispatchEvent(new CustomEvent("dk-host-terminal", { detail: { hostId } })));
  // A new chat in an SSH workspace: the pills describe the host folder, not the local one the app stays bound to.
  const sessionRoot = useDesktopSession().root;
  const remoteRoot = sessionRoot && isRemoteRef(sessionRoot) ? sessionRoot : undefined;
  const close = () => setOpen(null);
  const toggle = (which: Exclude<Open, null>) => {
    setOpen(current => current === which ? null : which);
    if (which === "folder") void getDesktopApi()?.folders.recent().then(setRecent).catch(() => {});
    if (which === "local" || which === "folder") remote.refresh();
  };
  const platform = platformName(environment.platform);
  // A host without a chosen folder ("ssh://host/~") reads as "No folder", like a local chat without one.
  const hostId = remoteRoot ? parseRemoteRef(remoteRoot)?.hostId : undefined;
  const hostHome = !!remoteRoot && isHostHomeRef(remoteRoot);
  // Until the hosts snapshot loads, fall back to the id itself (the saved host alias) rather than a generic "SSH".
  const hostName = hostId ? remote.hostLabel(hostId) ?? hostId.replace(/^cfg:/, "") : undefined;
  const name = remoteRoot ? (hostHome ? undefined : remoteBasename(remoteRoot)) : folderName(environment.workspace);
  const current = environment.workspace?.toLowerCase();
  const recentItems: DkMenuItem[] = recent.filter(item => item.exists).slice(0, 8).map((item): DkMenuItem => ({
    kind: "radio", label: item.name, hint: item.path.toLowerCase() === current ? "current" : undefined, checked: item.path.toLowerCase() === current,
    onSelect: () => { if (item.path.toLowerCase() !== current) switcher.request(item.path); },
  }));
  return (
    <div className="dk-env-pills" role="group" aria-label="Environment">
      <button ref={local} className="dk-env-pill" aria-haspopup="menu" aria-expanded={open === "local"} onClick={() => toggle("local")}>
        <Icon name={remoteRoot ? "terminal" : "laptop"} size={13} /><span>{remoteRoot ? (hostName ?? "SSH") : "Local"}</span>{!remoteRoot && platform && <span className="dk-muted">{platform}</span>}
      </button>
      <button ref={folder} className="dk-env-pill" aria-haspopup="menu" aria-expanded={open === "folder"} title={remoteRoot && !hostHome ? remoteRoot : remoteRoot ? `No folder chosen on ${hostName ?? "the host"}. Commands run in its home directory.` : environment.workspace ?? "No folder open. Chat works without one; open a folder to let the agent use project files."}
        onClick={() => toggle("folder")}>
        <Icon name="folder" size={13} /><span className="dk-env-name">{name ?? "No folder"}</span>
      </button>
      {environment.branch && !remoteRoot && (
        <button ref={branch} className="dk-env-pill" aria-haspopup="menu" aria-expanded={open === "branch"} title={`Branch ${environment.branch}`} onClick={() => toggle("branch")}>
          <Icon name="gitBranch" size={13} /><span className="dk-env-name">{environment.branch}</span>
        </button>
      )}
      {open === "local" && (
        <DkMenu anchor={local} side="top" label="Environment" onClose={close} items={[
          { kind: "label", text: "Environment" },
          // Switching back to this computer leaves the SSH workspace (a new chat with no folder).
          { kind: "radio", label: `Local${platform ? ` (${platform})` : ""}`, checked: !remoteRoot, onSelect: () => { if (remoteRoot) switcher.requestClose(); else close(); } },
          ...remote.items,
          { kind: "separator" },
          { kind: "label", text: "This computer" },
          { label: platform ?? "Unknown system", icon: "laptop", disabled: true, onSelect: close },
          { label: environment.elevated ? "Administrator" : "Standard user", icon: "shieldWarning", disabled: true, onSelect: close },
          { kind: "label", text: environment.elevated ? ADMIN_TIP : USER_TIP },
          ...(environment.workspace ? [{ kind: "separator" } as DkMenuItem, { label: "Copy path", icon: "copy", onSelect: () => copyText(environment.workspace!) } as DkMenuItem] : []),
        ]} minWidth={260} />
      )}
      {open === "folder" && (
        <DkMenu anchor={folder} side="top" label="Folder" onClose={close} minWidth={240} items={[
          // On a host: browse that host's folders and reopen its recent ones; local choices stay below.
          ...(hostId ? [
            { label: `Browse folders on ${hostName ?? "host"}…`, icon: "folderOpen", onSelect: () => remote.browseHost(hostId) } as DkMenuItem,
            ...(remote.recentFor(hostId).length ? [{ kind: "label", text: `Recent on ${hostName ?? "host"}` } as DkMenuItem, ...remote.recentFor(hostId).map((r): DkMenuItem => ({ kind: "radio", label: remoteBasename(r.ref), hint: r.path === parseRemoteRef(remoteRoot ?? "")?.path ? "current" : undefined, checked: r.ref === remoteRoot, onSelect: () => { if (r.ref !== remoteRoot) remote.open(hostId, r.path); } }))] : []),
            ...(!hostHome ? [{ label: NO_FOLDER_LABEL, icon: "folder", onSelect: () => remote.open(hostId) } as DkMenuItem] : []),
            { kind: "separator" } as DkMenuItem,
          ] : []),
          ...(hostId ? [] : recentItems.length > RECENT_FLAT_MAX ? [{ kind: "submenu", label: "Recent folders", icon: "folder", items: recentItems } as DkMenuItem, { kind: "separator" } as DkMenuItem]
            : recentItems.length ? [{ kind: "label", text: "Recent" } as DkMenuItem, ...recentItems, { kind: "separator" } as DkMenuItem] : []),
          { label: hostId ? "Open local folder…" : "Open folder…", icon: "folderOpen", onSelect: () => onChooseFolder() },
          ...(hostId ? (remoteRoot && !hostHome ? [{ label: "Copy path", icon: "copy", onSelect: () => copyText(parseRemoteRef(remoteRoot)!.path) } as DkMenuItem] : []) : [
            ...(environment.workspace && onCloseFolder ? [{ label: NO_FOLDER_LABEL, icon: "folder", onSelect: switcher.requestClose } as DkMenuItem] : []),
            { label: "Reveal in file manager", icon: "externalLink", disabled: !environment.workspace, onSelect: () => { void getDesktopApi()?.system.reveal({}).catch(() => {}); } } as DkMenuItem,
            { label: "Copy path", icon: "copy", disabled: !environment.workspace, onSelect: () => copyText(environment.workspace!) } as DkMenuItem,
          ]),
        ]} />
      )}
      {open === "branch" && environment.branch && (
        <DkMenu anchor={branch} side="top" label="Branch" onClose={close} items={[
          { label: "Copy branch name", icon: "copy", onSelect: () => copyText(environment.branch!) },
          { label: "Start in new worktree", icon: "gitBranch", onSelect: onNewWorktree },
        ]} />
      )}
      {switcher.dialog}
      {remote.dialog}
    </div>
  );
}
