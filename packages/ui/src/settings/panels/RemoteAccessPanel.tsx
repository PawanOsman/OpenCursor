/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Remote access (OpenCursor Desktop only): use the app from a browser. The desktop app serves the same interface on
// this computer (127.0.0.1); a Cloudflare quick tunnel can make it reachable from anywhere. An access token protects it.
// Page -> core SettingsPanel ("remoteAccessRpc") -> the desktop app's RemoteAccess controller.
import * as React from "react";
import type { RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import { vscode } from "../../shared/vscode";
import { Toggle } from "./Toggle";
import { CommitInput, Group, Notice, Row } from "./browser/ui";

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();
let listening = false;
let counter = 0;

export function remoteAccessRpc<T = unknown>(op: string, args?: unknown, timeoutMs = 30_000): Promise<T> {
  if (!listening) {
    listening = true;
    window.addEventListener("message", event => {
      const m = event.data as { type?: string; requestId?: string; result?: unknown; error?: string } | undefined;
      if (m?.type !== "remoteAccessRpcResult" || !m.requestId) return;
      const p = pending.get(m.requestId);
      if (!p) return;
      pending.delete(m.requestId);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
    });
  }
  const requestId = `ra-${Date.now().toString(36)}-${++counter}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error("OpenCursor did not answer in time.")); }, timeoutMs);
    pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
    vscode.postMessage({ type: "remoteAccessRpc", requestId, op, args });
  });
}

const POLL_MS = 2_000;

/** Clipboard API first; the older copy command where a permissions policy blocks it. */
async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* blocked: fall back */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch { return false; }
}

function signInLink(base: string, token: string): string { return `${base.replace(/\/+$/, "")}/#token=${encodeURIComponent(token)}`; }

export function RemoteAccessPanel() {
  const [status, setStatus] = React.useState<RemoteAccessStatus>();
  const [error, setError] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [token, setToken] = React.useState<string>();
  const [shown, setShown] = React.useState(false);
  const [copied, setCopied] = React.useState<string>();
  const [confirmRegenerate, setConfirmRegenerate] = React.useState(false);

  const refresh = React.useCallback(async () => {
    try { setStatus(await remoteAccessRpc<RemoteAccessStatus>("status")); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  React.useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  React.useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(undefined), 1500); return () => clearTimeout(t); }, [copied]);

  const run = async (op: string, args?: unknown) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await remoteAccessRpc<RemoteAccessStatus | { token: string }>(op, args, 60_000);
      if (result && "token" in result) setToken(result.token); else if (result) setStatus(result);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); void refresh(); }
  };
  const ensureToken = async (): Promise<string | undefined> => {
    if (token) return token;
    try { const r = await remoteAccessRpc<{ token: string }>("revealToken"); setToken(r.token); return r.token; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return undefined; }
  };
  const copyValue = async (key: string, value: string | undefined) => {
    if (!value) return;
    if (await copy(value)) { setCopied(key); setError(undefined); }
    else setError("Could not copy to the clipboard. Use Show and copy the token by hand.");
  };
  const copyLink = async (key: string, base: string | undefined) => {
    const value = await ensureToken();
    if (base && value) await copyValue(key, signInLink(base, value));
  };

  if (!status) {
    return (
      <>
        <h1 className="page-title">Remote access</h1>
        {error ? <Notice tone="error">{error}</Notice> : <div className="row-desc">Loading…</div>}
      </>
    );
  }
  const tunnel = status.tunnel;
  const inBrowser = status.inUse.kind === "browser";
  const copyLabel = (key: string, label: string) => copied === key ? "Copied" : label;

  return (
    <>
      <h1 className="page-title">Remote access</h1>
      <div className="row-desc" style={{ marginBottom: 12 }}>
        Use OpenCursor from a web browser. The app keeps running here and serves the same interface; one window is in use at a time, and the other offers “Use here”.
      </div>
      {error && <Notice tone="error">{error}</Notice>}

      <div className="section-label">Web access</div>
      <Group label="Web access">
        <Row title="Web access" desc={status.running ? <>Serving on <code>{status.localUrl}</code> (this computer only).</> : status.enabled ? "Starting…" : "Off. Turn on to open OpenCursor in a browser on this computer."}>
          <Toggle checked={status.enabled} disabled={busy} onChange={on => void run("setEnabled", { enabled: on })} />
        </Row>
        <Row title="Port" desc="Local port of the web server (1024–65535).">
          <CommitInput label="Port" type="number" width={110} value={String(status.port)} onCommit={value => void run("setPort", { port: Number(value) })} />
        </Row>
        {status.error && <Notice tone="error">{status.error}</Notice>}
        {status.running && status.localUrl && (
          <Row title="Open on this computer" desc="A sign-in link with the access token, for a browser on this computer.">
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <button type="button" className="btn-ghost sm" onClick={() => void copyLink("local", status.localUrl)}>{copyLabel("local", "Copy sign-in link")}</button>
            </div>
          </Row>
        )}
      </Group>

      <div className="section-label">Access token</div>
      <Group label="Access token">
        <Row title="Access token" desc="Anyone with this token and the address can use OpenCursor — and run commands on this computer. Keep it private.">
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
            <code style={{ fontSize: 12, userSelect: shown ? "all" : "none", overflowWrap: "anywhere", minWidth: 0 }}>{shown && token ? token : "•".repeat(16)}</code>
            <button type="button" className="btn-ghost sm" onClick={async () => { if (shown) { setShown(false); return; } if (await ensureToken()) setShown(true); }}>{shown ? "Hide" : "Show"}</button>
            <button type="button" className="btn-ghost sm" onClick={async () => void copyValue("token", await ensureToken())}>{copyLabel("token", "Copy")}</button>
          </div>
        </Row>
        <Row title="New token" desc="Makes a new token and signs out every browser.">
          {confirmRegenerate
            ? <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <button type="button" className="btn-ghost sm" onClick={() => setConfirmRegenerate(false)}>Cancel</button>
                <button type="button" className="btn-primary sm" disabled={busy} onClick={() => { setConfirmRegenerate(false); setShown(true); void run("regenerateToken"); }}>Make new token</button>
              </div>
            : <button type="button" className="btn-ghost sm" onClick={() => setConfirmRegenerate(true)}>New token…</button>}
        </Row>
        <Row title="Signed-in browsers" desc={`${status.sessions} signed in, ${status.connections} connected now.`}>
          <button type="button" className="btn-ghost sm" disabled={busy || status.sessions === 0} onClick={() => void run("signOutAll")}>Sign out all</button>
        </Row>
        <Row title="In use" desc={inBrowser ? `In a browser${status.inUse.label ? ` (${status.inUse.label})` : ""}.` : "In the desktop window."}>
          {inBrowser ? <button type="button" className="btn-ghost sm" disabled={busy} onClick={() => void run("useDesktop")}>Use desktop window</button> : <span />}
        </Row>
      </Group>

      <div className="section-label">Access from anywhere</div>
      <Group label="Quick tunnel">
        <Row title="Cloudflare quick tunnel" desc={<>Runs <code>cloudflared</code> to give the web view a public <code>trycloudflare.com</code> address (it changes each time the tunnel starts). The access token still protects it.</>}>
          <Toggle checked={tunnel.enabled} disabled={busy || !status.enabled} onChange={on => void run("setTunnel", { enabled: on })} />
        </Row>
        {tunnel.enabled && !status.enabled && <Notice tone="info">Turn on web access to start the tunnel.</Notice>}
        {tunnel.state === "starting" && <Notice tone="info">Starting the tunnel…</Notice>}
        {tunnel.state === "error" && tunnel.error && <Notice tone="error">{tunnel.error}</Notice>}
        {tunnel.state === "running" && tunnel.url && (
          <Row title="Public address" desc={<code>{tunnel.url}</code>}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <button type="button" className="btn-ghost sm" onClick={() => void copyValue("url", tunnel.url)}>{copyLabel("url", "Copy address")}</button>
              <button type="button" className="btn-ghost sm" onClick={() => void copyLink("tunnel", tunnel.url)}>{copyLabel("tunnel", "Copy sign-in link")}</button>
            </div>
          </Row>
        )}
        <Row title="cloudflared" desc={status.cloudflared.path
          ? <>Found <code>{status.cloudflared.path}</code>{status.cloudflared.version ? ` (${status.cloudflared.version})` : ""}.</>
          : <>Not found. Install it (Windows: <code>winget install Cloudflare.cloudflared</code>, macOS: <code>brew install cloudflared</code>) or enter its full path.</>}>
          <CommitInput label="cloudflared path" width={260} placeholder="Find automatically" value={status.cloudflared.configuredPath ?? ""} onCommit={value => void run("setCloudflaredPath", { path: value })} />
        </Row>
      </Group>
    </>
  );
}
