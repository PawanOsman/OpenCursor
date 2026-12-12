/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Desktop window frame: chrome bar (menu, history, title row, pane buttons), the sessions
// sidebar, and the workbench that holds the chat column next to the pane dock. The VS Code
// extension keeps its compact tab-bar layout and never loads this file (see desktop/types.ts).
import * as React from "react";
import { PaneDock } from "../desktop/dock/PaneDock";
import { useDockController } from "../desktop/dock/useDockController";
import { DesktopSessionContext } from "../desktop/sessionContext";
import { usePersistedState } from "../desktop/storage";
import type { DesktopLayoutProps } from "../desktop/types";
import { ChromeBar, ChromeLead } from "../desktop/shell/ChromeBar";
import { useFolderSwitch } from "../desktop/shell/ConfirmDialog";
import { countRunning } from "../desktop/panes/tasksModel";
import { useOverlayLock } from "../desktop/overlay";
import { Sidebar, SidebarResizer } from "../desktop/shell/Sidebar";
import { NO_FOLDER_ID } from "@opencursor/core/shared/sessionFolders";
import { clampSidebarWidth, effectiveGroupBy, isSidebarPrefs, loadInitialSidebarPrefs, SIDEBAR_PREFS_KEY, type SidebarPrefs } from "../desktop/shell/sidebarModel";
import { SettingsModal } from "../desktop/shell/SettingsModal";
import { HostPromptHost } from "../desktop/shell/HostPromptHost";
import { BrowserBridge } from "../desktop/shell/BrowserBridge";
import { ComputerBanner } from "../desktop/shell/ComputerBanner";
import { getDesktopApi } from "../../shared/desktopApi";
import { clampDetailsWidth, DETAILS_DEFAULT, DetailsRail, DetailsResizer } from "../desktop/shell/DetailsRail";
import { TitleRow } from "../desktop/shell/TitleRow";
import { useNavHistory } from "../desktop/shell/useNavHistory";
import { useMouseNav } from "../desktop/shell/mouseNav";
import { useShellShortcuts } from "../desktop/shell/useShellShortcuts";
import { PhoneSheetContext, usePhoneSheet } from "../desktop/phone";

export type { DesktopEnvironment } from "../desktop/types";

const NARROW_QUERY = "(max-width: 760px)";

function useNarrow(): boolean {
  const [narrow, setNarrow] = React.useState(() => typeof matchMedia === "function" && matchMedia(NARROW_QUERY).matches);
  React.useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

export function DesktopLayout(props: DesktopLayoutProps) {
  const { environment, conversations, activeId, runningIds, attention, session, onNew, onSelect, onSearch, onSettings, onChooseFolder } = props;
  const [prefs, setPrefs] = usePersistedState<SidebarPrefs>(SIDEBAR_PREFS_KEY, React.useMemo(loadInitialSidebarPrefs, []), isSidebarPrefs);
  const narrow = useNarrow();
  const [drawer, setDrawer] = React.useState(false);
  const sidebarOpen = narrow ? drawer : prefs.open;
  const toggleSidebar = React.useCallback(() => {
    if (narrow) setDrawer(value => !value);
    else setPrefs(previous => ({ ...previous, open: !previous.open }));
  }, [narrow, setPrefs]);
  const closeDrawer = () => { if (narrow) setDrawer(false); };
  // The narrow-window drawer covers the dock: the native browser view would paint over it.
  useOverlayLock(narrow && drawer);
  const [details, setDetails] = usePersistedState<boolean>("details", true, (v): v is boolean => typeof v === "boolean");
  const [detailsWidth, setDetailsWidth] = usePersistedState<number>("detailsWidth", DETAILS_DEFAULT, (v): v is number => typeof v === "number" && Number.isFinite(v));
  const controller = useDockController();
  const phoneSheet = usePhoneSheet(controller);
  const folderSwitch = useFolderSwitch(onChooseFolder, { hasFolder: !!environment.workspace, onCloseFolder: props.onCloseFolder });

  const knownIds = React.useMemo(() => conversations.map(c => c.id), [conversations]);
  const nav = useNavHistory(activeId, knownIds, key => { if (key) onSelect(key); else onNew(); });
  const runningCount = React.useMemo(() => countRunning(session.turns, session.running, session.liveJobs), [session.turns, session.running, session.liveJobs]);

  useShellShortcuts({
    toggleSidebar, newChat: onNew, search: onSearch, settings: onSettings, openFolder: () => onChooseFolder(),
    back: () => { if (nav.canBack) nav.back(); },
    forward: () => { if (nav.canForward) nav.forward(); },
  });

  useMouseNav({ back: () => { if (nav.canBack) nav.back(); }, forward: () => { if (nav.canForward) nav.forward(); } });

  const select = (id: string) => { closeDrawer(); onSelect(id); };
  // A session shown without switching folders (its folder is missing or unknown) is view-only: say whose it is.
  const viewedFolder = React.useMemo(() => {
    const folderId = conversations.find(c => c.id === activeId)?.folderId;
    const folder = folderId && folderId !== props.currentFolderId ? props.folders?.find(f => f.id === folderId) : undefined;
    return folder ? { name: folder.name, path: folder.path } : undefined;
  }, [conversations, activeId, props.folders, props.currentFolderId]);
  const width = clampSidebarWidth(prefs.width);
  const lead = { controller, sidebarOpen, nav, onToggleSidebar: toggleSidebar, onNew, onOpenFolder: () => onChooseFolder(), onRecentFolder: folderSwitch.request, onCloseFolder: environment.workspace && props.onCloseFolder ? folderSwitch.requestClose : undefined, onSettings,
    sessionMenu: props.sessionMenu,
    groupBy: { value: effectiveGroupBy(prefs.groupBy, props.folders), folders: !!props.folders, set: (id: string) => setPrefs(previous => ({ ...previous, groupBy: id as SidebarPrefs["groupBy"] })) },
    onNewInFolder: props.onNewInFolder ? (path: string | null) => {
      if (path === null) { closeDrawer(); props.onNewInFolder?.(NO_FOLDER_ID); return; }
      const known = props.folders?.find(folder => folder.path === path);
      if (known) { closeDrawer(); props.onNewInFolder?.(known.id); } else folderSwitch.request(path);
    } : undefined };
  const sidebarSlot = (
    <div className="dk-sidebar-slot" style={{ width }}>
      {!narrow && <div className="dk-chrome dk-chrome-side"><ChromeLead {...lead} /></div>}
      <Sidebar conversations={conversations} activeId={activeId} runningIds={runningIds} attention={attention} prefs={prefs} setPrefs={setPrefs}
        onNew={() => { closeDrawer(); onNew(); }} onSearch={() => { closeDrawer(); onSearch(); }}
        onCustomize={() => { closeDrawer(); props.onCustomize(); }} onSettings={onSettings}
        onSelect={select} onFork={props.onFork} onPin={props.onPin} onArchive={props.onArchive} onDelete={props.onDelete} onExport={props.onExport}
        folders={props.folders} currentFolderId={props.currentFolderId} switching={props.folderSwitching}
        onNewInFolder={folderId => { closeDrawer(); props.onNewInFolder?.(folderId); }}
        onFolderAction={(folderId, action) => { closeDrawer(); props.onFolderAction?.(folderId, action); }}
        onRename={props.onRename} groupOrder={props.groupOrder} onReorderPinned={props.onReorderPinned} onSetGroupOrder={props.onSetGroupOrder} />
      {!narrow && <SidebarResizer width={width} onWidth={next => setPrefs(previous => ({ ...previous, width: next }))} />}
    </div>
  );
  return (
    <DesktopSessionContext.Provider value={session}>
      <PhoneSheetContext.Provider value={phoneSheet}>
      <div className="dk-frame" data-sidebar={sidebarOpen ? "open" : "closed"} data-narrow={narrow || undefined} data-phone={phoneSheet.phone || undefined}>
        {sidebarOpen && !narrow && sidebarSlot}
        <div className="dk-main-col">
          <ChromeBar {...lead} showLead={!sidebarOpen || narrow}>
            <TitleRow title={props.title} sessionId={props.subagent ? undefined : activeId} onRename={props.onRename} renameTick={props.renameTick} subagent={props.subagent} titleMenu={props.titleMenu} sessionMenu={props.sessionMenu} environment={environment} onChooseFolder={onChooseFolder} onCloseFolder={environment.workspace && props.onCloseFolder ? folderSwitch.requestClose : undefined}
              root={session.root} viewedFolder={viewedFolder} controller={controller} usedTokens={session.usedTokens} contextTotal={session.contextTotal}
              detailsOpen={details} onToggleDetails={() => setDetails(v => !v)} changeCount={session.pendingChanges.length} runningCount={runningCount} />
          </ChromeBar>
          {/* Below the chrome bar: the OS caption buttons are drawn over the top-right of the window and would cover the Stop button. */}
          {props.banner}
          <ComputerBanner api={getDesktopApi()?.computer} />
          <div className="dk-body">
            {sidebarOpen && narrow && <button className="dk-scrim" aria-label="Close sidebar" onClick={closeDrawer} />}
            {sidebarOpen && narrow && sidebarSlot}
            <div className="dk-workbench" data-dock={controller.state.position} data-expanded={phoneSheet.sheet ?? undefined}
              data-phone-chat={(phoneSheet.phone && phoneSheet.sheet === null && controller.state.open.length > 0) || undefined}>
              <div className="dk-chat-slot">{props.chat}</div>
              {details && !narrow && (
                <div className="dk-details-slot" style={{ width: clampDetailsWidth(detailsWidth) }}>
                  <DetailsRail environment={environment} session={session} controller={controller} onChooseFolder={() => onChooseFolder()} />
                  <DetailsResizer width={clampDetailsWidth(detailsWidth)} onWidth={setDetailsWidth} />
                </div>
              )}
              <PaneDock controller={controller} root={session.root} />
            </div>
          </div>
        </div>
        {folderSwitch.dialog}
        <SettingsModal />
        <HostPromptHost />
        <BrowserBridge controller={controller} />
      </div>
      </PhoneSheetContext.Provider>
    </DesktopSessionContext.Provider>
  );
}
