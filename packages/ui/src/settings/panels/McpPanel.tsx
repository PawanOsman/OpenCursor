/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Icon } from "../../shared/icons";
import { FeatureConfig, McpServerConfig, McpStatus } from "../features";
import { Toggle } from "./Toggle";
import { vscode } from "../../shared/vscode";
import { McpServerDialog, type McpSaveRequest } from "./McpServerDialog";
import type { ProjectMcpServerInfo } from "../extensibility";
import { exportMcpJson } from "../mcpConfigFormat";
import { randomId } from "../skillUpload";

interface Editing { server?: McpServerConfig; tab: "server" | "test"; }

const projectToConfig = (server: ProjectMcpServerInfo): McpServerConfig => ({
  name: server.name, transport: server.transport, command: server.command, args: server.args, env: server.env, cwd: server.cwd, url: server.url,
  headers: server.headers, oauth: server.oauth, timeoutMs: server.timeoutMs, description: server.description, enabled: server.enabled, scope: "project",
});

export function McpPanel({
  features,
  setFeatures,
  status,
  onSync,
  projectServers = [],
  workspaceRoot,
  post = (message: unknown) => vscode.postMessage(message),
}: {
  features: FeatureConfig;
  setFeatures: (f: Partial<FeatureConfig>) => void;
  status: McpStatus[];
  onSync: () => void;
  projectServers?: ProjectMcpServerInfo[];
  workspaceRoot?: string;
  post?: (message: unknown) => void;
}) {
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [authError, setAuthError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  React.useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.data?.type === "mcpAuthError") setAuthError(event.data.error || "Authentication failed.");
      if (event.data?.type === "mcpProjectResult" && !event.data.ok) setNotice(event.data.error || "Could not update the project server.");
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const hasFolder = !!workspaceRoot;
  const allNames = [...features.mcpServers.map((server) => server.name), ...projectServers.map((server) => server.name)];
  const sync = () => setTimeout(onSync, 0);
  const projectCall = (message: Record<string, unknown>) => post({ requestId: randomId("proj"), ...message });

  const removeUser = (i: number) => { setFeatures({ mcpServers: features.mcpServers.filter((_, idx) => idx !== i) }); sync(); };
  const toggleUser = (i: number, enabled: boolean) => { setFeatures({ mcpServers: features.mcpServers.map((s, idx) => (idx === i ? { ...s, enabled } : s)) }); sync(); };

  const save = (request: McpSaveRequest) => {
    const { config, originalName, originalScope, extras } = request;
    const incoming = [config, ...extras.filter((extra) => !allNames.some((name) => name.toLowerCase() === extra.name.toLowerCase()) && extra.name.toLowerCase() !== config.name.toLowerCase())];
    let users = features.mcpServers;
    // Remove the original from wherever it lived, then place the new definition by scope.
    if (originalName) {
      if (originalScope === "project" && config.scope !== "project") projectCall({ type: "mcpProjectDelete", name: originalName });
      else if (originalScope !== "project" && config.scope === "project") users = users.filter((server) => server.name !== originalName);
    }
    for (const item of incoming) {
      if (item.scope === "project") projectCall({ type: "mcpProjectSave", server: item, originalName: originalScope === "project" && item === config ? originalName : undefined });
      else if (originalName && originalScope !== "project" && item === config && users.some((server) => server.name === originalName)) users = users.map((server) => (server.name === originalName ? { ...item, scope: undefined } : server));
      else users = [...users, { ...item, scope: undefined }];
    }
    // Moving a project server to user scope must not leave the project copy behind: handled above via mcpProjectDelete.
    if (users !== features.mcpServers) setFeatures({ mcpServers: users });
    setEditing(null);
    sync();
  };

  const statusFor = (name: string) => status.find((s) => s.name === name);
  const copyJson = (config: McpServerConfig) => void navigator.clipboard?.writeText(exportMcpJson([config], "claude", false));

  const renderCard = (srv: McpServerConfig, key: string, options: { project?: ProjectMcpServerInfo; onToggle?: (enabled: boolean) => void; onRemove?: () => void }) => {
    const st = statusFor(srv.name);
    const tools = st?.tools ?? [];
    const project = options.project;
    return (
      <div className="feature-card" key={key}>
        <div className="fc-head">
          <div className="fc-title-input" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="link" size={14} />
            <span>{srv.name || "(unnamed)"}</span>
            <span className={"mcp-status " + (st?.connected ? "ok" : st?.error ? "err" : "idle")}>
              {st?.connected ? `${st.toolCount} tools` : st?.error ? "error" : "idle"}
            </span>
            <span className={`badge-tag ext-origin ${project ? "ext-origin-project" : "ext-origin-data"}`}>{project ? "Project" : "User"}</span>
          </div>
          {options.onToggle && <Toggle label={`Enable ${srv.name}`} checked={srv.enabled} onChange={options.onToggle} />}
          {project && !project.trusted && <button className="btn-ghost sm" title={`Declared in ${project.sourceFile}. It runs commands from the repository, so it stays off until you trust it.`} onClick={() => projectCall({ type: "mcpProjectTrust", name: srv.name, hash: project.hash })}>Trust and enable</button>}
          {srv.transport !== "stdio" && srv.oauth && <button className="btn-ghost sm" disabled={st?.authState === "authorizing"} onClick={() => {
            setAuthError(""); vscode.postMessage({ type: st?.authState === "authenticated" ? "mcpLogout" : "mcpLogin", name: srv.name });
          }}>{st?.authState === "authorizing" ? "Signing in…" : st?.authState === "authenticated" ? "Sign out" : "Sign in"}</button>}
          <button className="btn-ghost sm" onClick={() => setEditing({ server: srv, tab: "test" })} title="Test the connection and try its tools">Test</button>
          <button className="btn-ghost sm" onClick={() => setEditing({ server: srv, tab: "server" })}>
            <Icon name="settings" size={13} /> Edit
          </button>
          <button className="icon-btn" onClick={() => copyJson(srv)} title="Copy as JSON (secrets redacted)" aria-label={`Copy ${srv.name} as JSON`}><Icon name="copy" size={13} /></button>
          {options.onRemove && <button className="icon-btn" onClick={options.onRemove} title="Remove" aria-label={`Remove ${srv.name}`}>
            <Icon name="trash" size={14} />
          </button>}
        </div>
        <div className="fc-body">
          <div className="row-desc">{srv.transport === "stdio" ? `Local command: ${srv.command || ""}` : `${srv.transport === "http" ? "Streamable HTTP" : "SSE"}: ${srv.url || ""}`}{st?.authState && st.authState !== "none" ? ` · ${st.authState}` : ""}{project?.foreign ? ` · from ${project.sourceFile}` : ""}</div>
          {st?.failure ? (
            <div className="fc-error" role="alert"><strong>{st.failure.title}.</strong> {st.failure.hint}{st.error && st.error !== st.failure.title ? <details><summary>Details</summary><pre className="mcp-failure-detail">{st.error}</pre></details> : null}</div>
          ) : st?.error ? (
            <div className="fc-error">{st.error}</div>
          ) : tools.length === 0 ? (
            <div className="row-desc">{st?.connected ? "No tools exposed." : project && !project.trusted ? "Not trusted yet." : "Not connected — enable and Reconnect."}</div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {tools.map((t) => (
                <span className="badge-tag glob" key={t}>{t}</span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <h1 className="page-title">Tools &amp; MCPs</h1>

      <div className="section-label">MCP Servers</div>
      <p className="panel-hint">Connected Model Context Protocol servers and the tools they expose. User servers apply to every chat; project servers live in <code>.opencursor/mcp.json</code> of the open folder.</p>
      {authError && <div className="fc-error" role="alert">{authError}</div>}
      {notice && <div className="fc-error" role="alert">{notice}</div>}
      {features.mcpServers.length === 0 && projectServers.length === 0 && (
        <div className="empty-card">No MCP servers yet. Add one to get started.</div>
      )}
      {features.mcpServers.map((srv, i) => renderCard(srv, `u${i}-${srv.name}`, { onToggle: (enabled) => toggleUser(i, enabled), onRemove: () => removeUser(i) }))}
      {projectServers.map((srv) => renderCard(projectToConfig(srv), `p-${srv.name}`, {
        project: srv,
        onToggle: srv.foreign ? undefined : (enabled) => projectCall({ type: "mcpProjectSave", server: { ...projectToConfig(srv), enabled, scope: "project" }, originalName: srv.name }),
        onRemove: srv.foreign ? undefined : () => projectCall({ type: "mcpProjectDelete", name: srv.name }),
      }))}
      <div className="panel-actions">
        <button className="btn-ghost" onClick={() => setEditing({ tab: "server" })}>
          <Icon name="plus" size={14} /> Add MCP Server
        </button>
        <button className="btn-ghost" onClick={onSync}>
          Reconnect
        </button>
      </div>

      {editing && (
        <McpServerDialog
          server={editing.server}
          initialTab={editing.tab}
          existingNames={allNames}
          hasFolder={hasFolder}
          onClose={() => setEditing(null)}
          onSave={save}
        />
      )}
    </>
  );
}
