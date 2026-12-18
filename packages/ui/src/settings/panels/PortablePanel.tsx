/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Portable data (OpenCursor Desktop only): keys, logins and browser sign-ins travel with the data folder. Choose
// whether the folder's key is protected by a passphrase. Page -> core SettingsPanel ("portableKeysRpc") -> PortableController.
import * as React from "react";
import type { PortableKeysStatus } from "@opencursor/core/shared/portableKeysHost";
import { vscode } from "../../shared/vscode";
import { Group, Notice, Row } from "./browser/ui";

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>();
let listening = false;
let counter = 0;

function portableRpc<T = unknown>(op: string, args?: unknown, timeoutMs = 60_000): Promise<T> {
  if (!listening) {
    listening = true;
    window.addEventListener("message", event => {
      const m = event.data as { type?: string; requestId?: string; result?: unknown; error?: string } | undefined;
      if (m?.type !== "portableKeysRpcResult" || !m.requestId) return;
      const p = pending.get(m.requestId);
      if (!p) return;
      pending.delete(m.requestId);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
    });
  }
  const requestId = `pk-${Date.now().toString(36)}-${++counter}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error("OpenCursor did not answer in time.")); }, timeoutMs);
    pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
    vscode.postMessage({ type: "portableKeysRpc", requestId, op, args });
  });
}

const MIN = 8;

function Secret({ label, value, onChange, autoComplete = "new-password" }: { label: string; value: string; onChange(v: string): void; autoComplete?: string }) {
  return <input type="password" aria-label={label} placeholder={label} autoComplete={autoComplete} value={value} onChange={e => onChange(e.target.value)} style={{ width: "min(240px, 100%)" }} />;
}

export function PortablePanel() {
  const [status, setStatus] = React.useState<PortableKeysStatus>();
  const [error, setError] = React.useState<string>();
  const [done, setDone] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [restarting, setRestarting] = React.useState(false);

  React.useEffect(() => {
    portableRpc<PortableKeysStatus>("status").then(setStatus, e => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const run = async (op: string, args: unknown, message: string) => {
    setBusy(true); setError(undefined); setDone(undefined);
    try {
      const result = await portableRpc<PortableKeysStatus & { restarting?: boolean }>(op, args);
      setStatus(result);
      setCurrent(""); setNext(""); setConfirm("");
      if (result.restarting) setRestarting(true); else setDone(message);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  // The key of a new folder is recorded a few seconds after the first start: look again until it is, so the form unlocks by itself.
  const pendingKey = !!status && status.portable && status.supported && !status.locked && status.mode === "none" && !status.bound;
  React.useEffect(() => {
    if (!pendingKey) return;
    const timer = setInterval(() => { portableRpc<PortableKeysStatus>("status").then(setStatus, () => undefined); }, 2000);
    return () => clearInterval(timer);
  }, [pendingKey]);

  const title = <h1 className="page-title">Portable data</h1>;
  if (!status) return <>{title}{error ? <Notice tone="error">{error}</Notice> : <div className="row-desc">Loading…</div>}</>;
  if (!status.portable) {
    return (
      <>
        {title}
        <div className="row-desc">
          OpenCursor is not running from a portable data folder. The portable build keeps everything — settings, chats, API keys, logins and browser
          sign-ins — in a <code>data</code> folder beside the app, so you can carry it on a USB drive and use it on any PC.
        </div>
      </>
    );
  }

  const mismatch = next.length > 0 && confirm.length > 0 && next !== confirm;
  const newOk = next.length >= MIN && next === confirm;
  const protectedMode = status.mode === "passphrase";
  // A new folder is "bound": reported as mode "none" plus bound. Only a folder whose key is not recorded yet has to wait.
  const waiting = status.mode === "none" && !status.bound;

  return (
    <>
      {title}
      <div className="row-desc" style={{ marginBottom: 12 }}>
        API keys, provider logins, MCP and remote-access tokens and the in-app browser's sign-ins are kept in this data folder
        {status.dataFolder ? <> (<code>{status.dataFolder}</code>)</> : null} and work on any PC you carry it to.
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="info">{done}</Notice>}
      {!status.supported && <Notice tone="warn">Carrying keys between computers works on Windows only. Here they stay tied to this computer.</Notice>}
      {status.unrecoverable && (
        <Notice tone="warn">
          This folder was set up on another computer by an older version of OpenCursor, which did not save its key. Keys and logins saved there
          cannot be read here: add them again once. From now on they travel with the folder.
        </Notice>
      )}

      {status.supported && status.locked && (
        <>
          <div className="section-label">Unlock</div>
          <Group label="Unlock">
            <Row title="Passphrase" desc={restarting ? "Unlocked. OpenCursor is restarting…" : "Keys and sign-ins are locked on this computer. Enter the passphrase once; this computer remembers it."}>
              <form style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }} onSubmit={e => { e.preventDefault(); if (current) void run("unlock", { passphrase: current }, "Unlocked."); }}>
                <Secret label="Passphrase" value={current} onChange={setCurrent} autoComplete="current-password" />
                <button type="submit" className="btn-primary sm" disabled={busy || restarting || !current}>Unlock</button>
              </form>
            </Row>
          </Group>
        </>
      )}

      {status.supported && !status.locked && (
        <>
          <div className="section-label">Protection</div>
          <Group label="Protection">
            <Row title={protectedMode ? "Passphrase" : "No passphrase"} desc={protectedMode
              ? `The folder's key is sealed with your passphrase. Each new computer asks for it once, then remembers it.${status.computers ? ` Unlocked on ${status.computers} computer${status.computers === 1 ? "" : "s"}.` : ""} A lost drive does not reveal your keys.`
              : status.bound
                ? "The folder's key is tied to this Windows user on this computer. Moving the folder to another computer will not unlock it unless you set a passphrase here first."
                : status.mode === "none"
                  ? "The folder's key is recorded a few seconds after the first start. Until then, keys saved on this computer stay here."
                  : "Works on any computer with no prompt. Anyone who gets the folder can read every API key, login and sign-in in it."}>
              <span />
            </Row>
          </Group>

          <div className="section-label">{protectedMode ? "Change passphrase" : "Set a passphrase"}</div>
          <Group label={protectedMode ? "Change passphrase" : "Set a passphrase"}>
            <form onSubmit={e => { e.preventDefault(); if (newOk) void run("setPassphrase", { passphrase: next, current: protectedMode ? current : undefined }, protectedMode ? "Passphrase changed." : "Passphrase set. Other computers will ask for it once."); }}>
              {protectedMode && (
                <Row title="Current passphrase">
                  <Secret label="Current passphrase" value={current} onChange={setCurrent} autoComplete="current-password" />
                </Row>
              )}
              <Row title="New passphrase" desc={`At least ${MIN} characters. It cannot be recovered: without it, keys in this folder cannot be used on a new computer.`}>
                <Secret label="New passphrase" value={next} onChange={setNext} />
              </Row>
              <Row title="Confirm" desc={mismatch ? "The passphrases do not match." : undefined}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <Secret label="Confirm new passphrase" value={confirm} onChange={setConfirm} />
                  <button type="submit" className="btn-primary sm" disabled={busy || !newOk || (protectedMode && !current) || waiting}>
                    {protectedMode ? "Change" : "Set passphrase"}
                  </button>
                </div>
              </Row>
            </form>
          </Group>

          {protectedMode && (
            <>
              <div className="section-label">Remove passphrase</div>
              <Group label="Remove passphrase">
                <Row title="Remove passphrase" desc="Ties the folder's key to this Windows user on this computer again. Other computers will no longer be able to use the keys in it. Enter the current passphrase above.">
                  <button type="button" className="btn-ghost sm" disabled={busy || !current} onClick={() => void run("removePassphrase", { current }, "Passphrase removed.")}>Remove</button>
                </Row>
              </Group>
            </>
          )}
        </>
      )}
    </>
  );
}
