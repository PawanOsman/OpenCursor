/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-window "Computer control active - Stop" strip. The always-on-top indicator window is the primary
// safety display; this one covers the app window itself and gives a keyboard-reachable Stop.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import type { ComputerRuntimeState, DesktopComputerApi } from "../../../shared/desktopApi";

const STOPPED_NOTICE_MS = 4000;

export function ComputerBanner({ api }: { api: DesktopComputerApi | undefined }) {
  const [state, setState] = React.useState<ComputerRuntimeState>();
  const [notice, setNotice] = React.useState(false);

  React.useEffect(() => {
    if (!api) return;
    let live = true;
    api.state().then((next) => { if (live) setState(next); }).catch(() => undefined);
    const off = api.onState((next) => { if (live) setState(next); });
    return () => { live = false; off(); };
  }, [api]);

  const stopped = !!state && !state.controlling && state.stopped;
  React.useEffect(() => {
    if (!stopped) { setNotice(false); return; }
    setNotice(true);
    const timer = setTimeout(() => setNotice(false), STOPPED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [stopped]);

  if (!api || !state) return null;
  if (state.controlling) {
    return (
      <div className="dk-computer-banner" role="status" aria-live="polite">
        <Icon name="laptop" size={14} />
        <span className="dk-computer-text">OpenCursor is controlling your computer{state.label ? ` - ${state.label}` : ""}</span>
        {state.shortcut && <span className="dk-computer-key">{state.shortcut}</span>}
        <button type="button" className="dk-computer-stop" onClick={() => { void api.stop().catch(() => undefined); }}>Stop</button>
      </div>
    );
  }
  if (notice) {
    return (
      <div className="dk-computer-banner stopped" role="status" aria-live="polite">
        <Icon name="stop" size={14} />
        <span className="dk-computer-text">Computer control stopped</span>
      </div>
    );
  }
  return null;
}
