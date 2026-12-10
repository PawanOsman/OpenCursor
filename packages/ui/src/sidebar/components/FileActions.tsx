/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Open / Show in folder / Download for one local file. Desktop only: the buttons are not drawn without the desktop bridge.
import * as React from "react";
import { errorText, getDesktopApi } from "../../shared/desktopApi";
import { Icon } from "../../shared/icons";

export function canActOnFiles(): boolean {
  return !!getDesktopApi()?.system?.fileAction;
}

export function FileActions({ path, compact, onNote }: { path: string; compact?: boolean; onNote?(note: string): void }) {
  const [note, setNote] = React.useState("");
  const api = getDesktopApi();
  if (!api?.system?.fileAction) return null;
  const say = (text: string) => { setNote(text); onNote?.(text); };
  const run = (action: "open" | "reveal" | "save") => {
    api.system.fileAction({ path, action }).then(result => {
      if (result.refused) say(result.refused);
      else if (result.saved) say(`Saved to ${result.saved}`);
      else say("");
    }).catch(error => say(errorText(error)));
  };
  const buttons: Array<{ action: "open" | "reveal" | "save"; label: string; icon: "externalLink" | "folderOpen" | "download" }> = [
    { action: "open", label: "Open", icon: "externalLink" },
    { action: "reveal", label: "Show in folder", icon: "folderOpen" },
    { action: "save", label: "Download", icon: "download" },
  ];
  return (
    <span className="file-actions" data-compact={compact || undefined}>
      {buttons.map(button => (
        <button key={button.action} type="button" className={compact ? "dk-icon-btn" : "dk-chip file-action"} title={button.label} aria-label={`${button.label}: ${path}`}
          onClick={event => { event.stopPropagation(); run(button.action); }}>
          <Icon name={button.icon} size={compact ? 14 : 13} />{!compact && <span>{button.label}</span>}
        </button>
      ))}
      {note && !onNote && <span className="dk-muted file-action-note" role="status">{note}</span>}
    </span>
  );
}
