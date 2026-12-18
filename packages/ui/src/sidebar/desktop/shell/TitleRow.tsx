/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Session title row inside the chrome bar: title + More menu, folder/branch, privilege, context meter, pane toggles.
import * as React from "react";
import { NO_FOLDER_LABEL } from "@opencursor/core/shared/sessionManage";
import { getDesktopApi, type RecentFolder } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import type { DesktopLayoutProps, DockController } from "../types";
import { ContextMeter } from "./ContextMeter";
import { PaneToggles } from "./PaneToggles";
import { RemoteSwitch } from "./RemoteSwitch";
import { RenameInput } from "./RenameInput";
import { SessionMoreMenu } from "./SessionMoreMenu";
import { ADMIN_TIP, copyText, folderName } from "./shellUtils";
import { parseRemoteRef } from "@opencursor/core/remote/ref";
import { RemoteStatusChip, isHostHomeRef, isRemoteRef, remoteBasename, useRemoteWorkspaces } from "./RemoteSection";

export interface TitleRowProps extends Pick<DesktopLayoutProps, "title" | "subagent" | "titleMenu" | "sessionMenu" | "environment" | "onChooseFolder" | "onCloseFolder" | "onRename" | "renameTick"> {
  /** The open session (a started one, not a subagent view): its title can be renamed here. */
  sessionId?: string;
  root: string | undefined;
  /** The open session belongs to another folder that is not open (view-only): shown instead of the workspace. */
  viewedFolder?: { name: string; path?: string };
  controller: DockController;
  usedTokens: number;
  contextTotal: number;
  changeCount: number;
  runningCount: number;
  detailsOpen: boolean;
  onToggleDetails(): void;
}

/** The "Recent" block of the folder menu: flat for a few folders, a "Recent folders" submenu beyond that. */
function recentFolderItems(items: DkMenuItem[]): DkMenuItem[] {
  if (!items.length) return [];
  return items.length > 4
    ? [{ kind: "submenu", label: "Recent folders", icon: "folder", items }, { kind: "separator" }]
    : [{ kind: "label", text: "Recent" }, ...items, { kind: "separator" }];
}

function TitleRowView({ title: shownTitle, sessionId, onRename, renameTick, subagent, titleMenu, sessionMenu, environment, onChooseFolder, onCloseFolder, root, viewedFolder, controller, usedTokens, contextTotal, changeCount, runningCount, detailsOpen, onToggleDetails }: TitleRowProps) {
  const [folderMenu, setFolderMenu] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  // The typed title shows at once; the host's list replaces it a moment later.
  const [typed, setTyped] = React.useState<string>();
  React.useEffect(() => { setTyped(undefined); setEditing(false); }, [sessionId, shownTitle]);
  const title = typed ?? shownTitle;
  const canRename = !!sessionId && !!onRename;
  const lastTick = React.useRef(renameTick);
  React.useEffect(() => { if (renameTick !== lastTick.current) { lastTick.current = renameTick; if (canRename) setEditing(true); } }, [renameTick, canRename]);
  const [recent, setRecent] = React.useState<RecentFolder[]>([]);
  const folderButton = React.useRef<HTMLButtonElement>(null);
  const remote = useRemoteWorkspaces(undefined, hostId => controller.open("terminal", { kind: "terminal", hostId }));
  // The environment menu (new-chat pills) asks for a host terminal through this event.
  React.useEffect(() => {
    const onEvent = (e: Event) => { const hostId = (e as CustomEvent<{ hostId?: string }>).detail?.hostId; if (hostId) controller.open("terminal", { kind: "terminal", hostId }); };
    window.addEventListener("dk-host-terminal", onEvent);
    // A code block's Run button hands its command to a fresh terminal.
    const onRun = (e: Event) => {
      const detail = (e as CustomEvent<{ command?: string; cwd?: string; shell?: "bash" | "powershell" }>).detail;
      if (detail?.command) controller.open("terminal", { kind: "terminal", command: detail.command, cwd: detail.cwd, shell: detail.shell });
    };
    window.addEventListener("dk-run-in-terminal", onRun);
    return () => { window.removeEventListener("dk-host-terminal", onEvent); window.removeEventListener("dk-run-in-terminal", onRun); };
  }, [controller]);
  // A host with no folder chosen ("ssh://host/~") reads as "No folder" and offers the host's folder browser.
  const hostHomeId = !viewedFolder && root && isHostHomeRef(root) ? parseRemoteRef(root)?.hostId : undefined;
  const hostName = hostHomeId ? remote.hostLabel(hostHomeId) : undefined;
  const folder = viewedFolder ? viewedFolder.name : hostHomeId ? undefined : (root && isRemoteRef(root)) ? remoteBasename(root) : folderName(root ?? environment.workspace);
  const path = viewedFolder ? viewedFolder.path : hostHomeId ? undefined : root ?? environment.workspace;
  return (
    <>
      {subagent && (
        <button className="dk-icon-btn" aria-label="Back to conversation" title="Back to conversation" onClick={subagent.onBack}><Icon name="chevL" size={15} /></button>
      )}
      {editing && canRename ? (
        <RenameInput value={title} className="dk-title-input" ariaLabel="Session title"
          onCommit={next => { setEditing(false); if (next) setTyped(next); onRename!(sessionId!, next); }} onCancel={() => setEditing(false)} />
      ) : (
        <h2 className="dk-title" title={title} onDoubleClick={canRename ? () => setEditing(true) : undefined}>{title}</h2>
      )}
      {canRename && !editing && (
        <button className="dk-icon-btn dk-title-edit" aria-label="Rename session" title="Rename session" onClick={() => setEditing(true)}><Icon name="edit" size={13} /></button>
      )}
      {sessionMenu ? <SessionMoreMenu model={sessionMenu} /> : titleMenu}
      <button ref={folderButton} className="dk-pill dk-folder-pill" aria-haspopup="menu" aria-expanded={folderMenu} title={viewedFolder ? `${viewedFolder.path ?? "Folder location unknown"}
View only: this session's folder is not open` : path ?? (hostHomeId ? `No folder chosen on ${hostName ?? "the host"}. Commands run in its home directory. Click to pick one.` : "No folder open. Click to open one.")}
        onClick={() => {
          // Same menu as the composer pill: recent folders and Open folder, never the bare OS dialog.
          if (!path && !folderMenu && !hostHomeId) void getDesktopApi()?.folders.recent().then(setRecent).catch(() => {});
          remote.refresh();
          setFolderMenu(value => !value);
        }}>
        <Icon name="folder" size={13} /><span className="dk-folder-name">{folder ?? "No folder"}</span>{viewedFolder && <span className="dk-muted">View only</span>}
      </button>
      <RemoteStatusChip workspace={viewedFolder ? viewedFolder.path : root} onOpenTerminal={() => controller.open("terminal", { kind: "terminal" })} />
      {environment.branch && !(root && isRemoteRef(root)) && <span className="dk-branch" title={`Branch ${environment.branch}`}><Icon name="gitBranch" size={12} /><span>{environment.branch}</span></span>}
      <span className="dk-spacer" />
      <RemoteSwitch />
      {environment.elevated && <span className="dk-chip elevated" title={ADMIN_TIP}>Admin</span>}
      <ContextMeter usedTokens={usedTokens} contextTotal={contextTotal} />
      <button className="dk-icon-btn" data-dk="details-toggle" aria-pressed={detailsOpen} aria-label="Session details" title="Session details" onClick={onToggleDetails}><Icon name="todo" size={15} /></button>
      <PaneToggles controller={controller} changeCount={changeCount} runningCount={runningCount} />
      {remote.dialog}
      {folderMenu && !path && (
        <DkMenu anchor={folderButton} label="Folder" onClose={() => setFolderMenu(false)} minWidth={240} items={[
          ...(hostHomeId ? [
            { label: `Browse folders on ${hostName ?? "host"}…`, icon: "folderOpen", onSelect: () => remote.browseHost(hostHomeId) } as DkMenuItem,
            ...recentFolderItems(remote.recentFor(hostHomeId).map((r): DkMenuItem => ({ label: remoteBasename(r.ref), title: r.path, icon: "folder", onSelect: () => remote.open(hostHomeId, r.path) }))),
          ] : recentFolderItems(recent.filter(item => item.exists).slice(0, 8).map((item): DkMenuItem => ({ label: item.name, icon: "folder", onSelect: () => onChooseFolder(item.path) })))),
          { label: hostHomeId ? "Open local folder…" : "Open folder…", icon: "folderOpen", onSelect: () => onChooseFolder() },
        ]} />
      )}
      {folderMenu && path && (
        <DkMenu anchor={folderButton} label="Folder" onClose={() => setFolderMenu(false)} items={[
          { label: "Show in Files", icon: "folderOpen", onSelect: () => controller.open("files") },
          { label: "Copy path", icon: "copy", onSelect: () => copyText(path) },
          { label: "Open in terminal", icon: "terminal", onSelect: () => controller.open("terminal", { kind: "terminal" }) },
          { label: "Reveal in file manager", icon: "externalLink", disabled: !getDesktopApi(), onSelect: () => { void getDesktopApi()?.system.reveal({ root }).catch(() => {}); } },
          { kind: "separator" },
          { label: "Change folder…", icon: "folder", onSelect: () => onChooseFolder() },
          ...(onCloseFolder ? [{ label: NO_FOLDER_LABEL, icon: "folder", onSelect: onCloseFolder } as DkMenuItem] : []),
        ]} />
      )}
    </>
  );
}

// Memoised: the window frame renders on every streamed frame of the chat, and this part does not depend on the transcript.
export const TitleRow = React.memo(TitleRowView);
