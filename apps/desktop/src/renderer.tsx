/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, ErrorBoundary } from "@opencursor/ui/sidebar/App";
import { desktopUi } from "@opencursor/ui/sidebar/desktop";
import { initializeMotionPreference } from "@opencursor/ui/shared/motionPreference";
import { initAppearance } from "@opencursor/ui/shared/colorScheme";
import { initAccent } from "@opencursor/ui/shared/accentColor";
import { hydrateStored } from "@opencursor/ui/sidebar/desktop/storage";
import type { DesktopUpdateInfo } from "@opencursor/ui/shared/desktopApi";
import type { DesktopState } from "./protocol";
import { FolderPickerHost, InactiveOverlay, useViewState } from "./webView";
import "@opencursor/ui/sidebar/sidebar.css";
import "@opencursor/ui/sidebar/desktop.css";
import "@opencursor/ui/shared/code-highlighting.css";
import "@opencursor/ui/shared/motion.css";
import "./renderer.css";

const UPDATE_FIRST_CHECK_MS = 15_000;
const UPDATE_RECHECK_MS = 6 * 60 * 60 * 1000;
const DISMISSED_KEY = "opencursor.update.dismissed";
const readDismissed = () => { try { return localStorage.getItem(DISMISSED_KEY) ?? ""; } catch { return ""; } };

/** Looks for a newer release shortly after start and every few hours; a dismissed version stays hidden until a newer one ships. */
function useUpdate(): [DesktopUpdateInfo | undefined, () => void] {
  const [update, setUpdate] = useState<DesktopUpdateInfo>();
  useEffect(() => {
    let disposed = false;
    const check = () => {
      void window.desktop.update?.check().then(info => { if (!disposed) setUpdate(info && info.version !== readDismissed() ? info : undefined); }).catch(() => undefined);
    };
    const first = setTimeout(check, UPDATE_FIRST_CHECK_MS);
    const every = setInterval(check, UPDATE_RECHECK_MS);
    return () => { disposed = true; clearTimeout(first); clearInterval(every); };
  }, []);
  const dismiss = useCallback(() => {
    setUpdate(current => { if (current) { try { localStorage.setItem(DISMISSED_KEY, current.version); } catch { /* not persisted */ } } return undefined; });
  }, []);
  return [update, dismiss];
}

function UpdateBanner({ update, onDismiss }: { update: DesktopUpdateInfo; onDismiss(): void }) {
  const open = (url: string) => { void window.desktop.system.openExternal(url).catch(() => undefined); };
  return <div className="desktop-update" role="status">
    <span className="desktop-update-text">OpenCursor <b>{update.version}</b> is available. You have {update.current}.</span>
    <span className="desktop-update-actions">
      <button className="desktop-update-download" onClick={() => open(update.url)} title={update.fileName}>Download</button>
      {update.notesUrl && <button onClick={() => open(update.notesUrl!)}>What's new</button>}
      <button onClick={onDismiss} aria-label="Dismiss update notice">Dismiss</button>
    </span>
  </div>;
}

function DesktopShell() {
  const [update, dismissUpdate] = useUpdate();
  const [state, setState] = useState<DesktopState>();
  const [error, setError] = useState("");
  const view = useViewState();
  useEffect(() => {
    let disposed = false;
    void window.desktop.state().then(value => { if (!disposed) setState(value); }).catch(caught => {
      if (!disposed) setError(caught instanceof Error ? caught.message : String(caught));
    });
    // The main process pushes every folder switch, including ones this window did not start.
    const stop = window.desktop.onWorkspaceChanged(next => { if (!disposed) setState(next); });
    return () => { disposed = true; stop(); };
  }, []);
  const chooseFolder = useCallback((path?: string) => {
    setError("");
    void window.desktop.selectWorkspace(typeof path === "string" ? path : undefined).then(setState).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
  }, []);
  const closeFolder = useCallback(() => {
    setError("");
    void window.desktop.closeWorkspace().then(setState).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
  }, []);
  return <div className="desktop-shell">
    {error && <div className="desktop-error" role="alert"><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error">Dismiss</button></div>}
    <div className="desktop-body">
      <ErrorBoundary>
        <App desktop={{ environment: { workspace: state?.workspace, branch: state?.branch, elevated: state?.elevated, platform: state?.platform }, onChooseFolder: chooseFolder, onCloseFolder: closeFolder, banner: update && <UpdateBanner update={update} onDismiss={dismissUpdate} />, ui: desktopUi }} />
      </ErrorBoundary>
    </div>
    <FolderPickerHost />
    <InactiveOverlay view={view} />
  </div>;
}
initAppearance();
initAccent();
initializeMotionPreference();
// Preferences are read synchronously while rendering, so load the shared ones first.
void hydrateStored().finally(() => createRoot(document.getElementById("root")!).render(<DesktopShell />));
