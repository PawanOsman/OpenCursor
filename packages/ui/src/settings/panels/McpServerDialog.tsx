/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { SettingsDialog } from "./SettingsDialog";
import { Icon } from "../../shared/icons";
import { Select } from "../../shared/Select";
import { Toggle } from "./Toggle";
import type { McpServerConfig } from "../features";
import { commandLine, draftFromConfig, emptyDraft, isSecretKey, rowId, splitCommandLine, validateDraft, type KeyValueRow, type McpAuthMode, type McpDraft } from "../mcpDraft";
import { exportMcpJson, parseMcpImport, type ImportedServer } from "../mcpConfigFormat";
import { McpTestPane, windowMcpTestApi, type McpTestApi, type TestOutcome } from "./McpTestPane";
import { randomId } from "../skillUpload";

type Tab = "server" | "import" | "test";
export interface McpSaveRequest { config: McpServerConfig; originalName?: string; originalScope?: "user" | "project"; extras: McpServerConfig[]; }

/**
 * Add / edit dialog for one MCP server: transports, env and headers editors with masked secrets, JSON import and
 * export, validation, and a live "Test connection" that runs in core.
 */
export function McpServerDialog({ server, initialTab = "server", existingNames, hasFolder, onClose, onSave, api = windowMcpTestApi, onCopy = (text) => void navigator.clipboard?.writeText(text) }: {
  /** The server being edited; undefined adds a new one. */
  server?: McpServerConfig;
  initialTab?: Tab;
  /** Names of every other server (user and project). */
  existingNames: string[];
  hasFolder: boolean;
  onClose: () => void;
  onSave: (request: McpSaveRequest) => void;
  api?: McpTestApi;
  onCopy?: (text: string) => void;
}) {
  const isNew = !server;
  const original = server?.name;
  const [draft, setDraft] = React.useState<McpDraft>(() => (server ? draftFromConfig(server) : emptyDraft()));
  const [tab, setTab] = React.useState<Tab>(initialTab);
  const [touched, setTouched] = React.useState(false);
  const [outcome, setOutcome] = React.useState<TestOutcome>("untested");
  const [autoStart, setAutoStart] = React.useState(initialTab === "test");
  const [revealed, setRevealed] = React.useState<Set<string>>(new Set());
  const testId = React.useMemo(() => randomId("mcptest"), []);
  const set = (patch: Partial<McpDraft>) => { setDraft((current) => ({ ...current, ...patch })); setTouched(true); };

  const validation = React.useMemo(() => validateDraft(draft, { existingNames: existingNames.filter((name) => name !== original), original, hasFolder }), [draft, existingNames, original, hasFolder]);
  const errors = touched || !isNew ? validation.errors : {};
  const [extras, setExtras] = React.useState<ImportedServer[]>([]);
  const [extraSelected, setExtraSelected] = React.useState<Set<string>>(new Set());

  const close = () => { api.cancel(testId); onClose(); };
  const save = () => {
    setTouched(true);
    if (!validation.ok || !validation.config) { setTab("server"); return; }
    const config: McpServerConfig = { ...validation.config, scope: draft.scope, enabled: draft.enabled };
    api.cancel(testId);
    onSave({ config, originalName: original, originalScope: server?.scope ?? "user", extras: extras.filter((item) => extraSelected.has(item.config.name)).map((item) => item.config) });
  };
  const test = () => {
    setTouched(true);
    setTab("test");
    if (validation.ok) setAutoStart(true);
  };
  const toggleReveal = (id: string) => setRevealed((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const applyImported = (item: ImportedServer, rest: ImportedServer[]) => {
    setDraft({ ...draftFromConfig(item.config), scope: draft.scope });
    setExtras(rest);
    setExtraSelected(new Set(rest.map((entry) => entry.config.name)));
    setTouched(true);
    setTab("server");
  };

  const tabs: { id: Tab; label: string }[] = [{ id: "server", label: "Server" }, { id: "import", label: "Paste JSON / import" }, { id: "test", label: "Test" }];
  const hasErrors = !validation.ok;
  const saveLabel = outcome === "failed" ? "Save anyway" : "Save";

  return (
    <SettingsDialog title={isNew ? "Add MCP server" : "Edit MCP server"} onClose={close} className="modal-lg ext-dialog mcp-dialog">
      <div className="mcp-tabs" role="tablist" aria-label="MCP server sections">
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" id={`mcp-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`mcp-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
            className={`mcp-tab${tab === item.id ? " is-active" : ""}`} onClick={() => setTab(item.id)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
              event.preventDefault();
              const index = tabs.findIndex((candidate) => candidate.id === item.id);
              const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length].id;
              setTab(next);
              requestAnimationFrame(() => document.getElementById(`mcp-tab-${next}`)?.focus());
            }}>
            {item.label}{item.id === "test" && outcome !== "untested" && <span className={`mcp-dot is-${outcome}`} aria-label={outcome} />}
          </button>
        ))}
      </div>
      <div className="modal-body mcp-body">
        <div role="tabpanel" id="mcp-panel-server" aria-labelledby="mcp-tab-server" hidden={tab !== "server"} className="mcp-form">
          <Field label="Name" error={errors.name} id="mcp-name">
            <input id="mcp-name" data-dialog-autofocus value={draft.name} onChange={(event) => set({ name: event.target.value })} placeholder="my-server" aria-invalid={!!errors.name} aria-describedby={errors.name ? "mcp-name-err" : undefined} maxLength={64} />
          </Field>
          <Field label="Description (optional)" id="mcp-desc"><input id="mcp-desc" value={draft.description} onChange={(event) => set({ description: event.target.value })} maxLength={500} /></Field>
          <div className="mcp-row2">
            <Field label="Scope" error={errors.scope} id="mcp-scope">
              <Select id="mcp-scope" value={draft.scope} onChange={(event) => set({ scope: event.target.value as McpDraft["scope"] })}>
                <option value="user">User (all chats)</option>
                <option value="project" disabled={!hasFolder}>{hasFolder ? "Project (this folder)" : "Project (open a folder first)"}</option>
              </Select>
            </Field>
            <div className="fc-field"><span>Enabled</span><Toggle label="Enabled" checked={draft.enabled} onChange={(enabled) => set({ enabled })} /></div>
          </div>
          {draft.scope === "project" && (draft.bearer.trim() || [...draft.env, ...draft.headers].some((row) => row.value.trim() && isSecretKey(row.key))) && (
            <p className="ext-warning" role="note">Project servers are saved in <code>.opencursor/mcp.json</code> inside the folder, including these secret values, and that file is often committed. Use the User scope for secrets, or add the file to <code>.gitignore</code>.</p>
          )}
          <div className="fc-field">
            <span id="mcp-transport-label">Transport</span>
            <div className="mcp-seg" role="radiogroup" aria-labelledby="mcp-transport-label">
              {([["stdio", "Local process (stdio)"], ["http", "Streamable HTTP"], ["sse", "SSE (legacy)"]] as const).map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={draft.transport === value} className={`mcp-seg-btn${draft.transport === value ? " is-active" : ""}`} onClick={() => set({ transport: value })}>{label}</button>
              ))}
            </div>
          </div>

          {draft.transport === "stdio" ? <>
            <Field label="Command" error={errors.command} id="mcp-command">
              <input id="mcp-command" value={draft.command} placeholder="npx" aria-invalid={!!errors.command} aria-describedby="mcp-command-help"
                onChange={(event) => set({ command: event.target.value })}
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text");
                  if (!/\s/.test(text.trim()) || draft.command || draft.args.length) return;
                  event.preventDefault();
                  const words = splitCommandLine(text);
                  set({ command: words[0] ?? "", args: words.slice(1).map((value) => ({ id: rowId(), key: "", value })) });
                }} />
              <span id="mcp-command-help" className="fc-help">Paste a whole command line here to split it into command and arguments.</span>
            </Field>
            <RowsEditor label="Arguments" addLabel="Add argument" rows={draft.args} keyless placeholderValue="argument" error={errors.args}
              onChange={(args) => set({ args })} />
            <Field label="Working directory (optional)" error={errors.cwd} id="mcp-cwd"><input id="mcp-cwd" value={draft.cwd} onChange={(event) => set({ cwd: event.target.value })} placeholder="Defaults to the open folder" /></Field>
            <RowsEditor label="Environment variables" addLabel="Add variable" rows={draft.env} secretByKey revealed={revealed} onReveal={toggleReveal} placeholderKey="NAME" placeholderValue="value" error={errors.env}
              onChange={(env) => set({ env })} />
          </> : <>
            <Field label="Server URL" error={errors.url} id="mcp-url"><input id="mcp-url" value={draft.url} onChange={(event) => set({ url: event.target.value })} placeholder="https://example.com/mcp" aria-invalid={!!errors.url} /></Field>
            <div className="fc-field">
              <span id="mcp-auth-label">Authentication</span>
              <div className="mcp-seg" role="radiogroup" aria-labelledby="mcp-auth-label">
                {(["none", "bearer", "headers", "oauth"] as McpAuthMode[]).map((mode) => (
                  <button key={mode} type="button" role="radio" aria-checked={draft.auth === mode} className={`mcp-seg-btn${draft.auth === mode ? " is-active" : ""}`} onClick={() => set({ auth: mode })}>
                    {{ none: "None", bearer: "Bearer token", headers: "Custom headers", oauth: "OAuth" }[mode]}
                  </button>
                ))}
              </div>
            </div>
            {draft.auth === "bearer" && <Field label="Token" error={errors.bearer} id="mcp-bearer">
              <span className="mcp-secret"><input id="mcp-bearer" type={revealed.has("bearer") ? "text" : "password"} autoComplete="off" value={draft.bearer} onChange={(event) => set({ bearer: event.target.value })} placeholder="token" aria-invalid={!!errors.bearer} />
                <button type="button" className="icon-btn" onClick={() => toggleReveal("bearer")} aria-pressed={revealed.has("bearer")} aria-label={revealed.has("bearer") ? "Hide token" : "Show token"} title={revealed.has("bearer") ? "Hide" : "Show"}>{revealed.has("bearer") ? "Hide" : "Show"}</button></span>
              <span className="fc-help">Sent as <code>Authorization: Bearer ...</code>.</span>
            </Field>}
            {(draft.auth === "headers" || draft.auth === "oauth") && <RowsEditor label="Headers" addLabel="Add header" rows={draft.headers} secretByKey revealed={revealed} onReveal={toggleReveal} placeholderKey="Header-Name" placeholderValue="value" error={errors.headers} onChange={(headers) => set({ headers })} />}
            {draft.auth === "oauth" && <>
              <Field label="Client ID (optional)" id="mcp-cid"><input id="mcp-cid" value={draft.oauthClientId} onChange={(event) => set({ oauthClientId: event.target.value })} placeholder="Use server registration when supported" /></Field>
              <Field label="Scopes (space-separated)" id="mcp-scopes"><input id="mcp-scopes" value={draft.oauthScopes} onChange={(event) => set({ oauthScopes: event.target.value })} /></Field>
              <p className="panel-hint">Save the server, then use Sign in on its card to authorize it in your browser, then test again.</p>
            </>}
          </>}
          <Field label="Connection timeout (ms)" error={errors.timeoutMs} id="mcp-timeout">
            <input id="mcp-timeout" inputMode="numeric" value={draft.timeoutMs} onChange={(event) => set({ timeoutMs: event.target.value.replace(/[^\d]/g, "") })} placeholder="15000" aria-invalid={!!errors.timeoutMs} />
          </Field>
          {extras.length > 0 && <fieldset className="ext-fieldset">
            <legend>Other servers found in the pasted JSON</legend>
            {extras.map((item) => <label className="fc-inline" key={item.config.name}>
              <input type="checkbox" checked={extraSelected.has(item.config.name)} onChange={(event) => setExtraSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(item.config.name); else next.delete(item.config.name); return next; })} /> Also add <strong>{item.config.name}</strong> on Save
            </label>)}
          </fieldset>}
        </div>

        <div role="tabpanel" id="mcp-panel-import" aria-labelledby="mcp-tab-import" hidden={tab !== "import"}>
          <ImportTab draft={draft} validConfig={validation.config} onApply={applyImported} onCopy={onCopy} />
        </div>

        <div role="tabpanel" id="mcp-panel-test" aria-labelledby="mcp-tab-test" hidden={tab !== "test"}>
          <McpTestPane config={validation.config ? { ...validation.config, scope: draft.scope } : undefined} scope={draft.scope} api={api} testId={testId} autoStart={autoStart} onOutcome={setOutcome} onCopy={onCopy} />
        </div>
      </div>
      <div className="modal-foot">
        <span className="ext-foot-note" role="status">{hasErrors ? "Fix the highlighted fields to save." : outcome === "ok" ? "Tested: connected." : outcome === "failed" ? "The last test failed." : outcome === "running" ? "Testing..." : "Not tested."}</span>
        <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
        <button type="button" className="btn-secondary" onClick={test} disabled={outcome === "running" && tab === "test"}>Test connection</button>
        <button type="button" className="btn-primary" disabled={hasErrors} onClick={save}>{saveLabel}</button>
      </div>
    </SettingsDialog>
  );
}

function Field({ label, error, id, children }: { label: string; error?: string; id: string; children: React.ReactNode }) {
  return <div className="fc-field"><label htmlFor={id}><span>{label}</span></label>{children}{error && <span className="fc-error" id={`${id}-err`} role="alert">{error}</span>}</div>;
}

function RowsEditor({ label, addLabel, rows, onChange, keyless, secretByKey, revealed, onReveal, placeholderKey, placeholderValue, error }: {
  label: string; addLabel: string; rows: KeyValueRow[]; onChange: (rows: KeyValueRow[]) => void; keyless?: boolean; secretByKey?: boolean;
  revealed?: Set<string>; onReveal?: (id: string) => void; placeholderKey?: string; placeholderValue?: string; error?: string;
}) {
  const update = (id: string, patch: Partial<KeyValueRow>) => onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const move = (index: number, delta: number) => { const next = [...rows]; const [item] = next.splice(index, 1); next.splice(index + delta, 0, item); onChange(next); };
  return (
    <fieldset className="mcp-rows">
      <legend>{label}</legend>
      {rows.map((row, index) => {
        const secret = secretByKey && isSecretKey(row.key);
        const shown = !secret || revealed?.has(row.id);
        return (
          <div className="mcp-row" key={row.id}>
            {!keyless && <input aria-label={`${label} name ${index + 1}`} className="mcp-key" value={row.key} placeholder={placeholderKey} onChange={(event) => update(row.id, { key: event.target.value })} />}
            <input aria-label={`${label} ${keyless ? "" : "value "}${index + 1}`.replace("  ", " ")} className="mcp-val" type={shown ? "text" : "password"} autoComplete="off" value={row.value} placeholder={placeholderValue} onChange={(event) => update(row.id, { value: event.target.value })} />
            {secret && <button type="button" className="icon-btn" onClick={() => onReveal?.(row.id)} aria-pressed={!!revealed?.has(row.id)} aria-label={`${revealed?.has(row.id) ? "Hide" : "Show"} value ${index + 1}`}>{revealed?.has(row.id) ? "Hide" : "Show"}</button>}
            {keyless && <><button type="button" className="icon-btn" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move argument ${index + 1} up`}><Icon name="arrowUp" size={12} /></button>
              <button type="button" className="icon-btn" disabled={index === rows.length - 1} onClick={() => move(index, 1)} aria-label={`Move argument ${index + 1} down`}><Icon name="arrowDown" size={12} /></button></>}
            <button type="button" className="icon-btn" onClick={() => onChange(rows.filter((candidate) => candidate.id !== row.id))} aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}><Icon name="trash" size={12} /></button>
          </div>
        );
      })}
      <button type="button" className="btn-ghost sm" onClick={() => onChange([...rows, { id: rowId(), key: "", value: "" }])}><Icon name="plus" size={12} /> {addLabel}</button>
      {error && <span className="fc-error" role="alert">{error}</span>}
    </fieldset>
  );
}

function ImportTab({ draft, validConfig, onApply, onCopy }: { draft: McpDraft; validConfig?: McpServerConfig; onApply: (first: ImportedServer, rest: ImportedServer[]) => void; onCopy: (text: string) => void }) {
  const [text, setText] = React.useState("");
  const [format, setFormat] = React.useState<"claude" | "vscode">("claude");
  const [secrets, setSecrets] = React.useState(false);
  const result = React.useMemo(() => (text.trim() ? parseMcpImport(text) : undefined), [text]);
  const exportText = React.useMemo(() => (validConfig ? exportMcpJson([validConfig], format, secrets) : ""), [validConfig, format, secrets]);
  return (
    <div className="mcp-import">
      <label className="fc-field">
        <span>Paste a config (Claude Desktop, Cursor, VS Code mcp.json, a single server, or a command line)</span>
        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={7} spellCheck={false} placeholder={'{ "mcpServers": { "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] } } }'} />
      </label>
      {result?.error && <div className="fc-error" role="alert">{result.error}</div>}
      {result?.warnings.map((warning, index) => <div className="ext-warning" key={index}>{warning}</div>)}
      {result && result.servers.length > 0 && <>
        <ul className="mcp-found">
          {result.servers.map((item) => <li key={item.config.name}><strong>{item.config.name}</strong> <span className="ext-meta">{item.config.transport === "stdio" ? commandLine(item.config.command ?? "", item.config.args ?? []) : item.config.url}</span>
            {item.warnings.map((warning, index) => <div className="ext-warning" key={index}>{warning}</div>)}</li>)}
        </ul>
        <button type="button" className="btn-primary" onClick={() => onApply(result.servers[0], result.servers.slice(1))}>
          {result.servers.length === 1 ? "Use in form" : `Import ${result.servers.length} servers`}
        </button>
        {result.servers.length > 1 && <span className="fc-help">The first server fills the form; the others can be added when you save.</span>}
        <span className="fc-help">Nothing runs until you press Test connection.</span>
      </>}
      <div className="mcp-export">
        <div className="mcp-log-head"><span>Copy as JSON</span></div>
        {!validConfig ? <div className="row-desc">Complete the Server tab to export {draft.name || "this server"}.</div> : <>
          <div className="mcp-row2">
            <Select aria-label="Format" value={format} onChange={(event) => setFormat(event.target.value as "claude" | "vscode")}><option value="claude">Claude Desktop / Cursor (mcpServers)</option><option value="vscode">VS Code (servers)</option></Select>
            <label className="fc-inline"><input type="checkbox" checked={secrets} onChange={(event) => setSecrets(event.target.checked)} /> Include secrets</label>
          </div>
          <pre className="mcp-schema" aria-label="Exported JSON">{exportText}</pre>
          <button type="button" className="btn-ghost sm" onClick={() => onCopy(exportText)}><Icon name="copy" size={12} /> Copy</button>
        </>}
      </div>
    </div>
  );
}
