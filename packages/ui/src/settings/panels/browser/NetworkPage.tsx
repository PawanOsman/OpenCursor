/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Select } from "../../../shared/Select";
import type { PageProps } from "../BrowserPanel";
import { NumberBox } from "./BasicPages";
import { browserRpc } from "./rpc";
import { CommitInput, CommitLines, Group, Notice, Row } from "./ui";
import type { ProxyTestResult } from "./model";

function Endpoint({ label, value, onChange }: { label: string; value: { host: string; port: number }; onChange(v: { host: string; port: number }): void }) {
  return (
    <div className="browser-field-row">
      <CommitInput label={`${label} proxy host`} width={220} placeholder="host or IP" value={value.host} onCommit={host => onChange({ host, port: value.port })} />
      <span aria-hidden="true">:</span>
      <NumberBox label={`${label} proxy port`} value={value.port} min={0} max={65535} onCommit={port => onChange({ host: value.host, port })} />
    </div>
  );
}

export function NetworkPage({ info, settings: s, update }: PageProps) {
  const p = s.proxy;
  const [password, setPassword] = React.useState("");
  const [testUrl, setTestUrl] = React.useState("https://example.com");
  const [testing, setTesting] = React.useState(false);
  const [result, setResult] = React.useState<ProxyTestResult>();
  const test = async () => {
    setTesting(true); setResult(undefined);
    try { setResult(await browserRpc<ProxyTestResult>("proxyTest", { url: testUrl }, 20_000)); }
    catch (e) { setResult({ ok: false, message: e instanceof Error ? e.message : String(e) }); }
    finally { setTesting(false); }
  };
  const savePassword = async () => { await update({}, { proxyPassword: password }); setPassword(""); };
  return (
    <>
      <div className="section-label">Proxy</div>
      <p className="browser-mini">Applies to the browser pane and the agent browser only. Chat requests to model providers never go through it.</p>
      <Group>
        <Row title="Proxy" desc="How the browser reaches the internet.">
          <Select value={p.mode} onChange={e => update({ proxy: { mode: e.target.value } })}>
            <option value="none">No proxy</option><option value="system">Use the system proxy</option><option value="manual">Manual (HTTP, HTTPS, SOCKS)</option><option value="pac">Automatic configuration (PAC)</option>
          </Select>
        </Row>
        {p.mode === "manual" && (
          <>
            <Row title="HTTP proxy" desc="For http:// pages." stacked><Endpoint label="HTTP" value={p.http} onChange={v => update({ proxy: { http: v } })} /></Row>
            <Row title="HTTPS proxy" desc="For https:// pages (CONNECT)." stacked><Endpoint label="HTTPS" value={p.https} onChange={v => update({ proxy: { https: v } })} /></Row>
            <Row title="SOCKS proxy" desc="Used for everything when no HTTP/HTTPS proxy is set." stacked>
              <div className="browser-field-row">
                <Endpoint label="SOCKS" value={p.socks} onChange={v => update({ proxy: { socks: v } })} />
                <Select value={String(p.socksVersion)} onChange={e => update({ proxy: { socksVersion: Number(e.target.value) } })}><option value="5">SOCKS5</option><option value="4">SOCKS4</option></Select>
              </div>
            </Row>
            <Row title="Username" desc="Sent when an HTTP or HTTPS proxy asks for credentials. SOCKS logins and PAC or system proxies are not supported."><CommitInput label="Proxy username" value={p.username} onCommit={v => update({ proxy: { username: v } })} /></Row>
            <Row title="Password" desc={p.hasPassword ? `Saved${info.secretsPersistent ? " (encrypted on this computer)" : " for this session only: the system cannot encrypt it"}.` : "Not set."} stacked>
              <div className="browser-field-row">
                <input type="password" aria-label="Proxy password" autoComplete="new-password" placeholder={p.hasPassword ? "••••••••" : "Password"} value={password} onChange={e => setPassword(e.target.value)} />
                <button type="button" className="btn-ghost sm" disabled={!password} onClick={() => { void savePassword(); }}>Save password</button>
                {p.hasPassword && <button type="button" className="btn-ghost sm" onClick={() => { void update({}, { proxyPassword: "" }); }}>Remove</button>}
              </div>
            </Row>
          </>
        )}
        {p.mode === "pac" && <Row title="PAC address" desc="URL of a proxy auto-config script." stacked><CommitInput label="PAC address" width="100%" placeholder="http://host/proxy.pac" value={p.pacUrl} onCommit={v => update({ proxy: { pacUrl: v } })} /></Row>}
        {(p.mode === "manual" || p.mode === "pac") && (
          <Row title="Bypass list" desc="Addresses that skip the proxy, one per line. <local> means plain host names and localhost." stacked><CommitLines label="Proxy bypass list" value={p.bypass} rows={3} placeholder={"<local>\n*.corp.example"} onCommit={list => update({ proxy: { bypass: list } })} /></Row>
        )}
      </Group>
      <div className="section-label">Test</div>
      <Group>
        <Row title="Test the proxy" desc="Sends one HEAD request through the current settings." stacked>
          <div className="browser-field-row">
            <input type="url" aria-label="Address to test" value={testUrl} onChange={e => setTestUrl(e.target.value)} style={{ width: 300 }} />
            <button type="button" className="btn-ghost sm" disabled={testing} onClick={() => { void test(); }}>{testing ? "Testing…" : "Test proxy"}</button>
          </div>
          {result && (
            <div role="status" className={"browser-result" + (result.ok ? " ok" : "")}>
              {result.ok ? "Success" : "Failed"}: {result.message}
              {result.ms !== undefined && ` (${result.ms} ms${result.status ? `, HTTP ${result.status}` : ""})`}
              {result.resolved && <div className="browser-mini">Route: {result.resolved}</div>}
              {result.detail && !result.ok && <div className="browser-mini">{result.detail}</div>}
            </div>
          )}
          {p.mode === "none" && <Notice>No proxy is configured: the test goes out directly.</Notice>}
        </Row>
      </Group>
    </>
  );
}
