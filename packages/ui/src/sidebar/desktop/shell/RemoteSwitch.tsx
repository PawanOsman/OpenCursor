/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// One switch in the title bar for web access: it turns the local web server and its Cloudflare tunnel on and off together,
// and offers a button that copies the sign-in link while it is on. Only the desktop window has it (a browser view cannot change
// what the PC exposes). Settings > Remote access keeps the fine controls (port, token, cloudflared path).
import * as React from "react";
import { getDesktopApi, type DesktopRemoteState } from "../../../shared/desktopApi";
import { Icon } from "../../../shared/icons";

const POLL_MS = 2_000;
const COPIED_MS = 1_500;

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^\[[A-Z_]+\]\s*/, "");
}

/** What hovering the switch says. */
export function remoteTitle(state: DesktopRemoteState | undefined, problem?: string): string {
  if (problem) return problem;
  if (!state) return "Remote access";
  switch (state.phase) {
    case "off": return "Remote access is off. Turn it on to use OpenCursor from a browser through a Cloudflare tunnel.";
    case "starting": return "Starting remote access…";
    case "public": return "Remote access is on. Copy the sign-in link to open OpenCursor from any browser.";
    case "local": return `Remote access is on for this computer only${state.error ? `: ${state.error}` : "."}`;
    case "error": return state.error ?? "Remote access did not start.";
  }
}

export function RemoteSwitch() {
  const api = getDesktopApi();
  const remote = api && !api.web ? api.remote : undefined;
  const [state, setState] = React.useState<DesktopRemoteState>();
  const [busy, setBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [problem, setProblem] = React.useState<string>();

  React.useEffect(() => {
    if (!remote) return;
    let live = true;
    const refresh = () => { if (document.visibilityState === "visible") void remote.state().then(next => { if (live) setState(next); }).catch(() => {}); };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [remote]);
  React.useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  React.useEffect(() => { if (!problem) return; const timer = setTimeout(() => setProblem(undefined), 6_000); return () => clearTimeout(timer); }, [problem]);

  if (!remote || !state) return null;
  const toggle = async (on: boolean) => {
    setBusy(true); setProblem(undefined);
    try { setState(await remote.set(on)); }
    catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    setProblem(undefined);
    try { await remote.copyLink(); setCopied(true); }
    catch (error) { setProblem(errorText(error)); }
  };
  const canCopy = state.phase === "public" || state.phase === "local";
  // Until the link can be copied, the button shows a spinner (an error is not "loading").
  const loading = state.on && state.phase === "starting";
  const label = remoteTitle(state, problem);
  return (
    <div className="dk-remote" data-phase={state.phase} data-problem={problem || state.error ? "true" : undefined}>
      <label className="dk-remote-switch" title={label}>
        <Icon name="globe" size={14} />
        <span className="dk-remote-name">Remote</span>
        <input type="checkbox" role="switch" aria-label="Remote access" aria-busy={busy || state.phase === "starting"} checked={state.on} disabled={busy}
          onChange={event => void toggle(event.target.checked)} />
        <span className="dk-remote-track" aria-hidden="true" />
      </label>
      {state.on && (
        <button type="button" className="dk-icon-btn dk-remote-copy" data-dk="remote-copy" aria-label="Copy sign-in link" disabled={!canCopy}
          title={canCopy ? (copied ? "Copied" : state.phase === "public" ? "Copy sign-in link" : "Copy sign-in link (this computer only)") : label} onClick={() => void copy()}>
          {loading ? <span className="dk-remote-spinner" aria-hidden="true" /> : <Icon name={copied ? "check" : "copy"} size={14} />}
        </button>
      )}
      <span className="dk-remote-status" role="status" aria-live="polite">{problem ?? (copied ? "Sign-in link copied" : "")}</span>
    </div>
  );
}
