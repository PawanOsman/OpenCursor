/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import type { ConnectionState, SavedSshHost, SshHostSummary } from "@opencursor/core/remote/types";
import type { SshReply, SshRequest, SshSettings, SshTestResult } from "@opencursor/core/remote/messages";
import { Icon } from "../../shared/icons";
import { Select } from "../../shared/Select";
import { vscode } from "../../shared/vscode";
import { SettingsDialog } from "./SettingsDialog";
import { Toggle } from "./Toggle";
import { PHASES, draftFromHost, emptyDraft, hostFromDraft, hostTitle, previewCommand, statusLabel, validateDraft, type HostDraft } from "./sshModel";
import "./ssh.css";

type HostsData = Extract<SshReply, { type: "sshHostsData" }>;
const post = (message: SshRequest) => vscode.postMessage(message);
let counter = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++counter}`;

/** Listens to host replies of the SSH protocol. */
function useSshMessages(handler: (reply: SshReply) => void) {
  const ref = React.useRef(handler);
  ref.current = handler;
  React.useEffect(() => {
    const on = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | undefined;
      if (data && typeof data.type === "string" && data.type.startsWith("ssh")) ref.current(event.data as SshReply);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
}

// ------------------------------------------------------------------ live test

interface TestState { running: boolean; requestId?: string; lines: string[]; phase?: string; result?: SshTestResult }

function useSshTest() {
  const [state, setState] = React.useState<TestState>({ running: false, lines: [] });
  const active = React.useRef<string | undefined>(undefined);
  useSshMessages((reply) => {
    if (reply.type !== "sshTestEvent" || reply.requestId !== active.current) return;
    if (reply.phase === "log" && reply.line !== undefined) setState((s) => ({ ...s, lines: s.lines.length > 600 ? [...s.lines.slice(-500), reply.line!] : [...s.lines, reply.line!] }));
    else if (reply.phase === "phase" && reply.name) setState((s) => ({ ...s, phase: reply.name }));
    else if (reply.phase === "done") { active.current = undefined; setState((s) => ({ ...s, running: false, result: reply.result })); }
  });
  const start = React.useCallback((payload: { id?: string; host?: Partial<SavedSshHost> }) => {
    const requestId = nextId("ssh-test");
    active.current = requestId;
    setState({ running: true, requestId, lines: [], phase: "resolve" });
    post({ type: "sshTest", requestId, ...payload });
  }, []);
  const cancel = React.useCallback(() => { if (active.current) post({ type: "sshTestCancel", requestId: active.current }); }, []);
  React.useEffect(() => () => { if (active.current) post({ type: "sshTestCancel", requestId: active.current }); }, []);
  return { state, start, cancel };
}

/** One-line outcome shown next to the Test button, so it is visible even when the dialog body is scrolled. */
function TestSummary({ state }: { state: TestState }) {
  const result = state.result;
  if (state.running) return <span className="ssh-test-summary" role="status" data-state="running"><span className="llama-spinner" /> Testing the connection...</span>;
  if (!result) return null;
  return (
    <span className={"ssh-test-summary " + (result.ok ? "ok" : "bad")} role="status" data-state={result.ok ? "ok" : "failed"}>
      {result.ok ? `Connected${result.latencyMs !== undefined ? ` in ${result.latencyMs} ms` : ""}` : (result.error?.message ?? "The connection failed.")}
    </span>
  );
}

function TestLog({ state }: { state: TestState }) {
  const box = React.useRef<HTMLPreElement>(null);
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [state.lines.length]);
  // The dialog body scrolls: bring the log (while running) and the verdict (when done) into view.
  React.useEffect(() => { root.current?.scrollIntoView?.({ block: "nearest" }); }, [state.running, !!state.result]);
  const reached = PHASES.findIndex((p) => p.id === state.phase);
  const result = state.result;
  return (
    <div ref={root} className="ssh-test" aria-live="polite">
      <ol className="ssh-phases" aria-label="Connection steps">
        {PHASES.map((p, i) => {
          const done = result ? (result.ok || i < Math.max(reached, 0)) : i < reached;
          const current = !result && i === reached;
          const failed = !!result && !result.ok && i === Math.max(reached, 0);
          return <li key={p.id} className={(done ? "done " : "") + (current ? "current " : "") + (failed ? "failed" : "")}>{p.label}</li>;
        })}
      </ol>
      <pre ref={box} className="ssh-log" tabIndex={0} aria-label="Connection log">{state.lines.length ? state.lines.join("\n") : state.running ? "Starting..." : "The log appears here while the test runs."}</pre>
      {state.running && <div className="fc-help"><span className="llama-spinner" /> Testing the connection. Questions about the host key or password appear as dialogs.</div>}
      {result && (
        <div className={"computer-note " + (result.ok ? "ok" : "bad")} role="status">
          {result.ok ? (
            <>
              <strong>Connected</strong>{result.latencyMs !== undefined ? ` in ${result.latencyMs} ms` : ""}.
              {result.serverInfo && <div className="ssh-facts">{result.serverInfo.os} - shell {result.serverInfo.shell} - home {result.serverInfo.home} - git {result.serverInfo.caps.git ? "yes" : "no"} - ripgrep {result.serverInfo.caps.rg ? "yes" : "no"}</div>}
            </>
          ) : (
            <>
              <strong>{result.error?.message ?? "The connection failed."}</strong>
              {result.error?.hint && <div>{result.error.hint}</div>}
              {result.fingerprint && <div className="ssh-facts">Host key fingerprint: {result.fingerprint}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ dialogs

function Field({ label, error, hint, children, wide }: { label: string; error?: string; hint?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label className={"ssh-field" + (wide ? " wide" : "")}>
      <span className="ssh-field-label">{label}</span>
      {children}
      {error ? <span className="ssh-field-error" role="alert">{error}</span> : hint ? <span className="fc-help">{hint}</span> : null}
    </label>
  );
}

export function SshHostDialog({ initial, saved, configAliases, onClose, onSaved }: {
  initial: HostDraft; saved: SavedSshHost[]; configAliases: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<HostDraft>(initial);
  const [submitted, setSubmitted] = React.useState(false);
  const [serverError, setServerError] = React.useState<{ field?: string; message: string }>();
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const [saving, setSaving] = React.useState<string>();
  const [copied, setCopied] = React.useState(false);
  const test = useSshTest();
  const keyRequest = React.useRef<string | undefined>(undefined);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const errors = validateDraft(draft, { saved, configAliases });
  const valid = Object.keys(errors).length === 0;
  const set = <K extends keyof HostDraft>(key: K, value: HostDraft[K]) => { setDraft((d) => ({ ...d, [key]: value })); setServerError(undefined); };
  const show = (key: keyof HostDraft) => (submitted || draft[key] !== initial[key]) ? errors[key] ?? (serverError?.field === key ? serverError.message : undefined) : undefined;

  useSshMessages((reply) => {
    if (reply.type === "sshSaved" && reply.requestId === saving) { setSaving(undefined); onSaved(); }
    else if (reply.type === "sshError" && reply.requestId === saving) { setSaving(undefined); setServerError({ field: reply.field, message: reply.message }); }
    else if (reply.type === "sshKeyPicked" && reply.kind === "key" && reply.requestId === keyRequest.current) { keyRequest.current = undefined; if (reply.path) set("identityFile", reply.path); }
  });

  const requestClose = () => { if (dirty && !confirmDiscard) setConfirmDiscard(true); else onClose(); };
  const save = () => {
    setSubmitted(true);
    if (!valid || saving) return;
    const requestId = nextId("ssh-save");
    setSaving(requestId);
    post({ type: "sshSaveHost", host: hostFromDraft(draft), requestId });
  };
  const preview = previewCommand(draft);

  return (
    <SettingsDialog title={initial.id ? `Edit host ${initial.alias}` : "Add SSH host"} onClose={requestClose} className="ssh-dialog">
      <div className="modal-body" onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}>
        <div className="ssh-grid">
          <Field label="Alias" error={show("alias")} hint="The name shown in OpenCursor and passed to ssh.">
            <input type="text" data-dialog-autofocus value={draft.alias} onChange={(e) => set("alias", e.target.value)} aria-label="Alias" spellCheck={false} />
          </Field>
          <Field label="Host name or IP" error={show("hostName")}>
            <input type="text" value={draft.hostName} onChange={(e) => set("hostName", e.target.value)} aria-label="Host name or IP" spellCheck={false} placeholder="server.example.com" />
          </Field>
          <Field label="Port" error={show("port")}>
            <input type="text" inputMode="numeric" value={draft.port} onChange={(e) => set("port", e.target.value)} aria-label="Port" placeholder="22" />
          </Field>
          <Field label="User" error={show("user")}>
            <input type="text" value={draft.user} onChange={(e) => set("user", e.target.value)} aria-label="User" spellCheck={false} placeholder="your remote user" />
          </Field>
        </div>

        <fieldset className="ssh-auth">
          <legend>Authentication</legend>
          {([["key", "Key file", "Uses your private key (the file is only referenced, never copied)."], ["agent", "SSH agent", "Uses keys loaded in ssh-agent / Pageant / 1Password."], ["password", "Ask for a password", "Asked when connecting in a dialog. Never saved to disk."]] as const).map(([value, label, help]) => (
            <label key={value} className="ssh-radio">
              <input type="radio" name="ssh-auth" checked={draft.auth === value} onChange={() => set("auth", value)} />
              <span><strong>{label}</strong><span className="fc-help"> {help}</span></span>
            </label>
          ))}
          {draft.auth !== "password" && (
            <Field label="Identity file" error={show("identityFile")} hint={draft.auth === "agent" ? "Optional: pins which agent key to offer." : "Leave empty to use your default keys and ssh config."} wide>
              <span className="ssh-inline">
                <input type="text" value={draft.identityFile} onChange={(e) => set("identityFile", e.target.value)} aria-label="Identity file" spellCheck={false} placeholder="~/.ssh/id_ed25519" />
                <button type="button" className="btn-ghost sm" onClick={() => { keyRequest.current = nextId("ssh-key"); post({ type: "sshPickKey", requestId: keyRequest.current }); }}>Browse...</button>
              </span>
            </Field>
          )}
        </fieldset>

        <div className="ssh-grid">
          <Field label="Jump host (ProxyJump)" error={show("proxyJump")} hint="Optional: [user@]host[:port], comma separated.">
            <input type="text" value={draft.proxyJump} onChange={(e) => set("proxyJump", e.target.value)} aria-label="Jump host" list="ssh-jump-hosts" spellCheck={false} />
            <datalist id="ssh-jump-hosts">{[...configAliases, ...saved.map((h) => h.alias)].map((a) => <option key={a} value={a} />)}</datalist>
          </Field>
          <Field label="Default remote folder" error={show("defaultFolder")} hint="Where the folder browser starts.">
            <input type="text" value={draft.defaultFolder} onChange={(e) => set("defaultFolder", e.target.value)} aria-label="Default remote folder" spellCheck={false} placeholder="/home/you/projects" />
          </Field>
          <Field label="Unknown host keys">
            <Select value={draft.hostKeyPolicy} onChange={(e) => set("hostKeyPolicy", e.target.value as HostDraft["hostKeyPolicy"])} aria-label="Host key policy">
              <option value="ask">Ask me to confirm the fingerprint</option>
              <option value="strict">Refuse (only already trusted hosts)</option>
            </Select>
          </Field>
          <Field label="Trusted keys are stored in">
            <Select value={draft.knownHostsMode} onChange={(e) => set("knownHostsMode", e.target.value as HostDraft["knownHostsMode"])} aria-label="known_hosts location">
              <option value="user">My ~/.ssh/known_hosts</option>
              <option value="app">An OpenCursor-only file in the data folder</option>
            </Select>
          </Field>
        </div>

        <details className="ssh-advanced">
          <summary>Advanced</summary>
          <div className="ssh-grid">
            <Field label="Connect timeout (seconds)" error={show("connectTimeoutSec")}><input type="text" inputMode="numeric" value={draft.connectTimeoutSec} onChange={(e) => set("connectTimeoutSec", e.target.value)} aria-label="Connect timeout" placeholder="15" /></Field>
            <Field label="Keepalive interval (seconds)" error={show("serverAliveInterval")}><input type="text" inputMode="numeric" value={draft.serverAliveInterval} onChange={(e) => set("serverAliveInterval", e.target.value)} aria-label="Keepalive interval" placeholder="15" /></Field>
          </div>
          <label className="ssh-check"><input type="checkbox" checked={draft.identitiesOnly} onChange={(e) => set("identitiesOnly", e.target.checked)} /> Only offer the identity file above (IdentitiesOnly)</label>
          <label className="ssh-check"><input type="checkbox" checked={draft.compression} onChange={(e) => set("compression", e.target.checked)} /> Compress traffic (slow links)</label>
        </details>

        <div className="ssh-preview">
          <span className="ssh-field-label">Equivalent command</span>
          <code aria-label="Equivalent ssh command">{preview}</code>
          <button type="button" className="btn-ghost sm" onClick={() => { void navigator.clipboard?.writeText(preview); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy"}</button>
        </div>

        <div className="ssh-test-bar">
          {test.state.running
            ? <button type="button" className="btn-ghost" onClick={test.cancel}>Cancel test</button>
            : <button type="button" className="btn-ghost" disabled={!valid} onClick={() => test.start({ host: hostFromDraft(draft) })}>Test connection</button>}
          <TestSummary state={test.state} />
          {!test.state.result && !test.state.running && <span className="fc-help">Optional, but it checks keys, host key and the remote shell before you save.</span>}
        </div>
        {(test.state.running || test.state.result || test.state.lines.length > 0) && <TestLog state={test.state} />}
        {serverError && !serverError.field && <div className="computer-note bad" role="alert">{serverError.message}</div>}
      </div>
      <div className="modal-foot">
        {confirmDiscard ? (
          <>
            <span className="fc-help ssh-foot-note">Discard your changes?</span>
            <button type="button" className="btn-ghost" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
            <button type="button" className="btn-danger" onClick={onClose}>Discard</button>
          </>
        ) : (
          <>
            <button type="button" className="btn-ghost" onClick={requestClose}>Cancel</button>
            <button type="button" className="btn-save" disabled={!!saving} onClick={save} title="Ctrl+Enter">{saving ? "Saving..." : "Save"}</button>
          </>
        )}
      </div>
    </SettingsDialog>
  );
}

function TestDialog({ title, payload, onClose }: { title: string; payload: { id?: string; host?: Partial<SavedSshHost> }; onClose: () => void }) {
  const test = useSshTest();
  const started = React.useRef(false);
  React.useEffect(() => { if (!started.current) { started.current = true; test.start(payload); } }, []);
  return (
    <SettingsDialog title={`Test ${title}`} onClose={onClose} className="ssh-dialog narrow">
      <div className="modal-body"><TestLog state={test.state} /></div>
      <div className="modal-foot">
        {test.state.running ? <button type="button" className="btn-ghost" onClick={test.cancel}>Cancel test</button> : <button type="button" className="btn-ghost" onClick={() => test.start(payload)}>Run again</button>}
        <button type="button" className="btn-save" data-dialog-autofocus onClick={onClose}>Close</button>
      </div>
    </SettingsDialog>
  );
}

function RemoveDialog({ host, onClose, onConfirm }: { host: SavedSshHost; onClose: () => void; onConfirm: () => void }) {
  return (
    <SettingsDialog title="Remove host" onClose={onClose} className="ssh-dialog narrow">
      <div className="modal-body">
        <p>Remove <strong>{host.alias}</strong> from OpenCursor? Sessions that used it keep their history but cannot run until you add the host again.</p>
        <p className="fc-help">Your SSH config and known_hosts are not changed.</p>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" data-dialog-autofocus onClick={onClose}>Cancel</button>
        <button type="button" className="btn-danger" onClick={onConfirm}>Remove</button>
      </div>
    </SettingsDialog>
  );
}

// ------------------------------------------------------------------ page

function StatusPill({ state }: { state?: ConnectionState }) {
  const s = statusLabel(state);
  return <span className={"computer-pill " + (s.tone === "ok" ? "ok" : s.tone === "bad" ? "bad" : s.tone === "warn" ? "warn" : "")} title={state?.error?.message}>{s.text}</span>;
}

export function SshPanel() {
  const [data, setData] = React.useState<HostsData>();
  const [unavailable, setUnavailable] = React.useState<string>();
  const [error, setError] = React.useState<string>();
  const [notice, setNotice] = React.useState<string>();
  const [filter, setFilter] = React.useState("");
  const [dialog, setDialog] = React.useState<{ kind: "edit"; draft: HostDraft } | { kind: "test"; title: string; payload: { id?: string; host?: Partial<SavedSshHost> } } | { kind: "remove"; host: SavedSshHost } | undefined>();
  const [binaryDraft, setBinaryDraft] = React.useState<string>();
  const [forget, setForget] = React.useState<SavedSshHost>();
  const pick = React.useRef<string | undefined>(undefined);

  useSshMessages((reply) => {
    switch (reply.type) {
      case "sshHostsData": setData(reply); setError(undefined); break;
      case "sshStatus": setData((d) => d && { ...d, status: { ...d.status, [reply.hostId]: reply.state } }); break;
      case "sshUnavailable": setUnavailable(reply.reason); break;
      case "sshError": if (!reply.requestId) setError(reply.message); break;
      case "sshKeyPicked": if (reply.kind === "binary" && reply.requestId === pick.current && reply.path) { pick.current = undefined; setBinaryDraft(reply.path); } break;
      case "sshForgotten": setNotice(reply.message); setForget(undefined); break;
    }
  });
  React.useEffect(() => { post({ type: "sshHosts" }); }, []);

  if (unavailable) return <><h1 className="page-title">Remote / SSH</h1><div className="computer-note warn" role="status">{unavailable}</div></>;
  if (!data) return <><h1 className="page-title">Remote / SSH</h1><div className="fc-help" role="status"><span className="llama-spinner" /> Reading your SSH setup...</div></>;

  const q = filter.trim().toLowerCase();
  const match = (h: { alias: string; hostName?: string; user?: string }) => !q || `${h.alias} ${h.hostName ?? ""} ${h.user ?? ""}`.toLowerCase().includes(q);
  const config = data.config.filter(match);
  const saved = data.saved.filter(match);
  const configAliases = data.config.map((h) => h.alias);
  const setting = <K extends keyof SshSettings>(key: K, value: SshSettings[K]) => post({ type: "sshSetSettings", settings: { [key]: value } as Partial<SshSettings> });
  const connect = (id: string) => post({ type: "sshConnect", id });
  const disconnect = (id: string) => post({ type: "sshDisconnect", id });
  const binaryText = binaryDraft ?? data.settings.binaryPath ?? "";

  const hostRow = (h: SshHostSummary | SavedSshHost, source: "config" | "saved") => {
    const id = h.id;
    const state = data.status[id];
    const conn = state?.status === "connected" || state?.status === "reconnecting";
    const s = source === "saved" ? (h as SavedSshHost) : undefined;
    const c = source === "config" ? (h as SshHostSummary) : undefined;
    return (
      <tr key={id}>
        <td><strong>{h.alias}</strong>{c?.system && <span className="fc-help"> (system config)</span>}{c?.warn && <div className="fc-help ssh-warn">{c.warn}</div>}</td>
        <td>{s ? hostTitle({ alias: s.alias, user: s.user, hostName: s.hostName }) + (s.port ? `:${s.port}` : "") : hostTitle({ alias: c!.alias, user: c!.user, hostName: c!.hostName }) + (c!.port && c!.port !== 22 ? `:${c!.port}` : "")}</td>
        <td className="ssh-muted">{s?.proxyJump ?? c?.proxyJump ?? ""}{(s?.identityFile ?? c?.identityFile) ? <div title={s?.identityFile ?? c?.identityFile}>{(s?.identityFile ?? c?.identityFile)!.split(/[\\/]/).pop()}</div> : null}</td>
        <td className="ssh-muted" title={c ? `${c.sourceFile}:${c.line}` : undefined}>{c ? `${(c.sourceFile ?? "").split(/[\\/]/).pop()}:${c.line}` : "Saved in OpenCursor"}</td>
        <td><StatusPill state={state} /></td>
        <td className="ssh-actions">
          <button type="button" className="btn-ghost sm" onClick={() => setDialog({ kind: "test", title: h.alias, payload: { id } })}>Test</button>
          {conn ? <button type="button" className="btn-ghost sm" onClick={() => disconnect(id)}>Disconnect</button> : <button type="button" className="btn-ghost sm" onClick={() => connect(id)}>Connect</button>}
          {s ? (
            <>
              <button type="button" className="btn-ghost sm" onClick={() => setDialog({ kind: "edit", draft: draftFromHost(s) })}>Edit</button>
              <button type="button" className="btn-ghost sm" onClick={() => setDialog({ kind: "edit", draft: { ...draftFromHost(s), id: undefined, alias: `${s.alias}-copy` } })}>Duplicate</button>
              <button type="button" className="btn-ghost sm" onClick={() => setForget(s)}>Forget key</button>
              <button type="button" className="btn-ghost sm" onClick={() => setDialog({ kind: "remove", host: s })}>Remove</button>
            </>
          ) : <button type="button" className="btn-ghost sm" title="Create an editable copy in OpenCursor" onClick={() => post({ type: "sshImportConfigHost", alias: h.alias })}>Copy to saved</button>}
        </td>
      </tr>
    );
  };
  const table = (rows: React.ReactNode[], empty: string) => rows.length
    ? <div className="ssh-table-wrap"><table className="cfg-table ssh-table"><thead><tr><th>Host</th><th>Connects to</th><th>Jump / key</th><th>Defined in</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rows}</tbody></table></div>
    : <div className="fc-help">{empty}</div>;

  return (
    <>
      <h1 className="page-title">Remote / SSH</h1>
      <p className="fc-help ssh-intro">Work on a server as if it were a folder on this computer. OpenCursor uses your system's OpenSSH client, so your <code>~/.ssh/config</code> (Include, ProxyJump, keys, agent, known_hosts) is honoured. Passwords and passphrases are asked for in a dialog and never saved.</p>
      {error && <div className="computer-note bad" role="alert">{error}</div>}
      {notice && <div className="computer-note ok" role="status">{notice}</div>}

      <div className="feature-card" role="region" aria-label="SSH program">
        <div className="fc-head"><div className="fc-title-input">SSH program</div>
          {data.binary ? <span className="computer-pill ok">Found</span> : <span className="computer-pill bad">Not found</span>}
          <button type="button" className="btn-ghost sm" onClick={() => post({ type: "sshHosts", refresh: true })}>Detect again</button>
        </div>
        <div className="fc-body">
          {data.binary
            ? <div className="ssh-facts"><code>{data.binary.path}</code> {data.binary.version && <span className="ssh-muted">({data.binary.version})</span>}{data.binary.override && <span className="computer-pill">custom</span>}</div>
            : <div className="computer-note warn">The OpenSSH client was not found. On Windows install it from Settings &gt; Optional features &gt; OpenSSH Client; on macOS and Linux install the openssh-client package. Or choose a custom ssh program below.</div>}
          <div className="ssh-inline">
            <input type="text" aria-label="Custom ssh program path" value={binaryText} placeholder="Use the system ssh (leave empty)" onChange={(e) => setBinaryDraft(e.target.value)} spellCheck={false} />
            <button type="button" className="btn-ghost sm" onClick={() => { pick.current = nextId("ssh-bin"); post({ type: "sshPickBinary", requestId: pick.current }); }}>Browse...</button>
            <button type="button" className="btn-ghost sm" disabled={binaryDraft === undefined} onClick={() => { setting("binaryPath", (binaryDraft ?? "").trim() || undefined); setBinaryDraft(undefined); }}>Apply</button>
          </div>
          <div className="fc-help">SSH config read from <code>{data.configPath}</code></div>
        </div>
      </div>

      <div className="ssh-toolbar">
        <input type="search" aria-label="Filter hosts" placeholder="Filter hosts" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button type="button" className="btn-ghost" onClick={() => post({ type: "sshHosts", refresh: true })}>Rescan config</button>
        <button type="button" className="btn-save" onClick={() => setDialog({ kind: "edit", draft: emptyDraft() })}><Icon name="plus" size={14} /> Add host</button>
      </div>

      <div className="feature-card" role="region" aria-label="Saved hosts">
        <div className="fc-head"><div className="fc-title-input">Saved in OpenCursor</div></div>
        <div className="fc-body">{table(saved.map((h) => hostRow(h, "saved")), q ? "No saved host matches." : "No saved hosts yet. Add a host here, or use one from your SSH config below.")}</div>
      </div>
      <div className="feature-card" role="region" aria-label="SSH config hosts">
        <div className="fc-head"><div className="fc-title-input">From your SSH config</div></div>
        <div className="fc-body">{table(config.map((h) => hostRow(h, "config")), q ? "No config host matches." : "No concrete Host entries were found in your SSH config (wildcard patterns are not listed).")}
          <div className="fc-help">Read only. Edit the config file itself to change these; use Copy to saved for an editable copy.</div></div>
      </div>

      <div className="feature-card" role="region" aria-label="Connection policy">
        <div className="fc-head"><div className="fc-title-input">Connection policy</div></div>
        <div className="fc-body">
          <div className="row stacked"><div className="row-text"><div className="row-title">Remember passphrases and passwords for this session</div><div className="row-desc">Kept in memory only so background commands do not ask again. Cleared on disconnect and when OpenCursor closes. Never written to disk.</div></div>
            <div className="row-control"><Toggle checked={data.settings.rememberPassphrase} onChange={(v) => setting("rememberPassphrase", v)} label="Remember passphrases and passwords for this session" /></div></div>
          <div className="row"><div className="row-text"><div className="row-title">Default for unknown host keys</div></div>
            <div className="row-control"><Select aria-label="Default host key mode" value={data.settings.defaultHostKeyMode} onChange={(e) => setting("defaultHostKeyMode", e.target.value as SshSettings["defaultHostKeyMode"])}><option value="ask">Ask to confirm</option><option value="strict">Refuse</option></Select></div></div>
          <div className="row"><div className="row-text"><div className="row-title">Parallel commands per host</div><div className="row-desc">More run at once, fewer wait. 1 to 16.</div></div>
            <div className="row-control"><input type="number" min={1} max={16} aria-label="Parallel commands per host" value={data.settings.maxConcurrent} onChange={(e) => setting("maxConcurrent", Number(e.target.value))} /></div></div>
          {data.platform !== "win32" && <div className="row"><div className="row-text"><div className="row-title">Keep connections open (minutes)</div><div className="row-desc">ControlPersist: later commands reuse one connection. Not available with Windows OpenSSH, which opens a connection per command.</div></div>
            <div className="row-control"><input type="number" min={1} max={600} aria-label="Keep connections open" value={data.settings.controlPersistMin} onChange={(e) => setting("controlPersistMin", Number(e.target.value))} /></div></div>}
        </div>
      </div>

      {dialog?.kind === "edit" && <SshHostDialog initial={dialog.draft} saved={data.saved} configAliases={configAliases} onClose={() => setDialog(undefined)} onSaved={() => setDialog(undefined)} />}
      {dialog?.kind === "test" && <TestDialog title={dialog.title} payload={dialog.payload} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === "remove" && <RemoveDialog host={dialog.host} onClose={() => setDialog(undefined)} onConfirm={() => { post({ type: "sshDeleteHost", id: dialog.host.id }); setDialog(undefined); }} />}
      {forget && (
        <SettingsDialog title="Forget host key" onClose={() => setForget(undefined)} className="ssh-dialog narrow">
          <div className="modal-body"><p>Remove the trusted key of <strong>{forget.hostName}</strong> from {forget.knownHostsMode === "app" ? "OpenCursor's known_hosts" : "your ~/.ssh/known_hosts"}? You will be asked to confirm the fingerprint again on the next connection.</p></div>
          <div className="modal-foot">
            <button type="button" className="btn-ghost" data-dialog-autofocus onClick={() => setForget(undefined)}>Cancel</button>
            <button type="button" className="btn-danger" onClick={() => post({ type: "sshForgetHostKey", id: forget.id })}>Forget key</button>
          </div>
        </SettingsDialog>
      )}
    </>
  );
}
