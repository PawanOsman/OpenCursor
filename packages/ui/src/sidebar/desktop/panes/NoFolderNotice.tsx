/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Shared empty state for panes that need a working folder. Chat itself never does.
import * as React from "react";
import { errorText, getDesktopApi } from "../../../shared/desktopApi";

export function NoFolderNotice({ purpose }: { purpose: string }) {
  const [error, setError] = React.useState("");
  const open = () => {
    setError("");
    void getDesktopApi()?.selectWorkspace().catch(caught => setError(errorText(caught)));
  };
  return (
    <div className="dk-empty" data-dk="no-folder">
      <div>No folder open</div>
      <div className="dk-muted">Open a folder to {purpose}. You can keep chatting without one.</div>
      <div className="dk-pane-fail-actions"><button type="button" className="dk-chip" onClick={open}>Open folder</button></div>
      {error && <div className="dk-muted" role="alert">{error}</div>}
    </div>
  );
}
