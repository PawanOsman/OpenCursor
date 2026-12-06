/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { DEFAULT_ENGINES, normalizeBrowserSettings } from "@opencursor/core/agent/browser/settings";
import { Select } from "../../../shared/Select";
import { SettingsDialog } from "../SettingsDialog";
import { Toggle } from "../Toggle";
import type { PageProps } from "../BrowserPanel";
import { parseIntIn } from "./model";
import { browserRpc } from "./rpc";
import { CommitInput, CommitLines, Group, Notice, Row } from "./ui";

const isValidUa = (ua: string) => ua.length > 0 && ua.length <= 1000 && !/[\r\n\0]/.test(ua);

export function GeneralPage({ settings: s, update }: PageProps) {
  const engines = [...DEFAULT_ENGINES, ...s.general.engines];
  const custom = !engines.some(e => e.id === s.general.searchEngine.id && e.urlTemplate === s.general.searchEngine.urlTemplate);
  return (
    <>
      <div className="section-label">Pages</div>
      <Group>
        <Row title="Start page" desc="Opened in a new tab when “New tab page” is set to Start page. Leave empty for a blank tab."><CommitInput label="Start page" value={s.general.startPage} placeholder="https://" onCommit={v => update({ general: { startPage: v } })} /></Row>
        <Row title="New tab page" desc="What a new tab shows.">
          <Select value={s.general.newTabPage} onChange={e => update({ general: { newTabPage: e.target.value } })}>
            <option value="blank">Blank, with detected dev servers</option><option value="startPage">Start page</option><option value="servers">Local dev servers</option>
          </Select>
        </Row>
        <Row title="Open page links" desc="Where a link that wants a new window opens.">
          <Select value={s.general.openLinks} onChange={e => update({ general: { openLinks: e.target.value } })}><option value="newTab">In a new tab</option><option value="sameTab">In the same tab</option></Select>
        </Row>
      </Group>
      <div className="section-label">Search</div>
      <Group>
        <Row title="Search engine" desc="Used when the address bar text is not an address.">
          <Select value={custom ? "custom" : s.general.searchEngine.id} onChange={e => {
            const found = engines.find(x => x.id === e.target.value);
            if (found) update({ general: { searchEngine: found } });
            else update({ general: { searchEngine: { id: "custom", name: "Custom", urlTemplate: s.general.searchEngine.urlTemplate } } });
          }}>
            {engines.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="custom">Custom address…</option>
          </Select>
        </Row>
        {custom && <Row title="Custom search address" desc="Use %s where the search words go." stacked><CommitInput label="Custom search address" width="100%" value={s.general.searchEngine.urlTemplate} placeholder="https://example.com/search?q=%s" invalid={!/^https?:\/\/.+%s/i.test(s.general.searchEngine.urlTemplate)}
          onCommit={v => { if (/^https?:\/\/.+%s/i.test(v)) update({ general: { searchEngine: { id: "custom", name: "Custom", urlTemplate: v } } }); }} /></Row>}
      </Group>
    </>
  );
}

export function UserAgentPage({ info, settings: s, update }: PageProps) {
  const ua = s.userAgent;
  const custom = ua.mode === "custom";
  const invalid = custom && ua.custom !== "" && !isValidUa(ua.custom);
  return (
    <>
      <div className="section-label">User agent</div>
      <Group>
        <Row title="User agent" desc="What sites are told about the browser. “Default” is Chrome without the app name.">
          <Select value={ua.mode} onChange={e => update({ userAgent: { mode: e.target.value } })}><option value="default">Default</option><option value="preset">Preset</option><option value="custom">Custom</option></Select>
        </Row>
        {ua.mode === "preset" && (
          <Row title="Preset" desc="Also sends matching client hints for Chromium-based presets.">
            <Select value={ua.presetId} onChange={e => update({ userAgent: { presetId: e.target.value } })}>{info.uaPresets.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
          </Row>
        )}
        {custom && (
          <Row title="Custom user agent" desc={invalid ? "Not valid: use one line, up to 1000 characters." : "Sent with every request of the browser pane."} stacked>
            <CommitInput label="Custom user agent" width="100%" value={ua.custom} invalid={invalid} onCommit={v => update({ userAgent: { custom: v.replace(/[\r\n]/g, "") } })} />
            <div className="browser-actions"><button type="button" className="btn-ghost sm" onClick={() => update({ userAgent: { mode: "default", custom: "" } })}>Reset to default</button></div>
          </Row>
        )}
        <Row title="Hide the app name" desc="Removes Electron/OpenCursor tokens from the default user agent so sites see a plain Chrome."><Toggle checked={ua.hideElectron} onChange={v => update({ userAgent: { hideElectron: v } })} /></Row>
        <Row title="Accept-Language" desc="Languages sent to sites, for example en-US,en;q=0.9. Empty keeps the default." stacked><CommitInput label="Accept-Language" width="100%" value={ua.acceptLanguage} onCommit={v => update({ userAgent: { acceptLanguage: v } })} /></Row>
      </Group>
      <div className="section-label">In effect</div>
      <Group><Row title="Effective user agent" desc={<span className="browser-mono">{info.effectiveUserAgent}</span>} stacked><span /></Row></Group>
      <p className="browser-mini">A single tab can use its own user agent from the Browser pane menu (⋯ → User agent for this tab).</p>
    </>
  );
}

export function DownloadsPage({ info, settings: s, update }: PageProps) {
  const pick = async () => { try { const r = await browserRpc<{ folder?: string }>("pickFolder"); if (r.folder) await update({ downloads: { folder: r.folder } }); } catch { /* cancelled */ } };
  return (
    <>
      <div className="section-label">Downloads</div>
      <Group>
        <Row title="When a page downloads a file" desc="Blocked by default. “Ask” shows a confirmation in the app window.">
          <Select value={s.downloads.mode} onChange={e => update({ downloads: { mode: e.target.value } })}><option value="block">Block</option><option value="ask">Ask each time</option><option value="auto">Save automatically</option></Select>
        </Row>
        <Row title="Download folder" desc={s.downloads.folder || `Default: ${info.downloadsDir}`} stacked>
          <div className="browser-field-row">
            <CommitInput label="Download folder" width={360} value={s.downloads.folder} placeholder={info.downloadsDir} onCommit={v => update({ downloads: { folder: v } })} />
            <button type="button" className="btn-ghost sm" onClick={() => { void pick(); }}>Choose…</button>
            {s.downloads.folder && <button type="button" className="btn-ghost sm" onClick={() => update({ downloads: { folder: "" } })}>Use default</button>}
          </div>
        </Row>
      </Group>
    </>
  );
}

export function AgentPage({ settings: s, update }: PageProps) {
  const a = s.agent;
  return (
    <>
      <div className="section-label">Agent browser</div>
      <Group>
        <Row title="Let the agent use the browser" desc="Turns the Browser tool on or off for every chat. The agent shares the browser pane with you and asks for approval like for other web access."><Toggle checked={a.enabled} onChange={v => update({ agent: { enabled: v } })} /></Row>
        <Row title="Show the browser while the agent works" desc="Opens the Browser pane the first time the agent uses it in a run."><Toggle checked={a.showWhileWorking} onChange={v => update({ agent: { showWhileWorking: v } })} disabled={!a.enabled} /></Row>
        <Row title="Let the agent use the persistent profile" desc="Off by default. The persistent profile keeps cookies and sign-ins between sessions, so turning this on lets the agent open pages that are signed in as you."><Toggle checked={a.allowPersistentProfile} onChange={v => update({ agent: { allowPersistentProfile: v } })} disabled={!a.enabled} /></Row>
      </Group>
      <div className="section-label">Domains</div>
      <Group>
        <Row title="Which sites the agent may open" desc="Applied to navigation, new tabs and every redirect of a tab the agent controls.">
          <Select value={a.mode} onChange={e => update({ agent: { mode: e.target.value } })}>
            <option value="allowAllExceptDenied">Everything except blocked</option><option value="allowedOnly">Only allowed domains</option><option value="askUnlisted">Ask for domains not listed</option>
          </Select>
        </Row>
        <Row title="Allowed domains" desc="One per line: example.com, *.example.com, http://localhost:*, 10.0.0.0/8." stacked><CommitLines label="Allowed domains" value={a.allow} placeholder={"*.example.com\nhttp://localhost:*"} onCommit={list => update({ agent: { allow: list } })} /></Row>
        <Row title="Blocked domains" desc="Always refused, even when allowed above." stacked><CommitLines label="Blocked domains" value={a.deny} placeholder="tracker.example" onCommit={list => update({ agent: { deny: list } })} /></Row>
        <Row title="Private network addresses" desc="192.168.x.x, 10.x.x.x and similar. localhost is always allowed. Checked on the address typed or redirected to, not on what a host name resolves to, so a public name pointing at a private IP is not caught.">
          <Select value={a.privateNetworks} onChange={e => update({ agent: { privateNetworks: e.target.value } })}><option value="allow">Allow</option><option value="ask">Ask</option><option value="deny">Block</option></Select>
        </Row>
      </Group>
      <div className="section-label">Limits</div>
      <Group>
        <Row title="Actions per minute" desc="0 means unlimited."><NumberBox label="Actions per minute" value={a.maxActionsPerMinute} min={0} max={10000} onCommit={v => update({ agent: { maxActionsPerMinute: v } })} /></Row>
        <Row title="Snapshot size (characters)" desc="Longest page snapshot returned to the model."><NumberBox label="Snapshot size" value={a.snapshotMaxChars} min={2000} max={200000} onCommit={v => update({ agent: { snapshotMaxChars: v } })} /></Row>
        <Row title="Action timeout (ms)" desc="How long an action waits for an element to be ready."><NumberBox label="Action timeout" value={a.actionTimeoutMs} min={500} max={120000} onCommit={v => update({ agent: { actionTimeoutMs: v } })} /></Row>
      </Group>
    </>
  );
}

export function NumberBox({ value, min, max, onCommit, label }: { value: number; min: number; max: number; onCommit(v: number): void; label: string }) {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  const commit = () => { const n = parseIntIn(text, min, max); if (n === undefined) setText(String(value)); else { setText(String(n)); if (n !== value) onCommit(n); } };
  return <input type="number" aria-label={label} min={min} max={max} value={text} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") commit(); }} />;
}

export function AdvancedPage({ settings: s, update, reload }: PageProps) {
  const [confirm, setConfirm] = React.useState<"reset" | "restart" | undefined>();
  const [json, setJson] = React.useState<string>();
  const [importText, setImportText] = React.useState("");
  const [importError, setImportError] = React.useState<string>();
  const sections = ["general", "userAgent", "proxy", "headers", "cookies", "site", "certificates", "downloads", "locale", "network", "privacy", "agent"];
  const run = async () => {
    if (confirm === "restart") { setConfirm(undefined); await browserRpc("restart").catch(() => undefined); return; }
    setConfirm(undefined);
    await browserRpc("reset", {}); await reload();
  };
  const doImport = async () => {
    try {
      const parsed = JSON.parse(importText);
      const normalized = normalizeBrowserSettings(parsed);
      await browserRpc("replaceAll", { settings: { ...normalized, proxy: { ...normalized.proxy, hasPassword: false } } });
      setImportError(undefined); setImportText(""); await reload();
    } catch (e) { setImportError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <>
      <div className="section-label">DNS overrides</div>
      <Group>
        <Row title="Host to IP overrides" desc="Resolve a name to a fixed address (like a hosts file). Applies to the whole app and needs a restart." stacked>
          <DnsEditor value={s.network.dnsOverrides} onChange={list => update({ network: { dnsOverrides: list } })} />
          <div className="browser-actions"><span className="browser-badge is-warn">Restart required</span><button type="button" className="btn-ghost sm" onClick={() => setConfirm("restart")}>Restart now</button></div>
        </Row>
      </Group>
      <div className="section-label">Settings file</div>
      <Group>
        <Row title="Export or import all settings" desc="The proxy password is never included." stacked>
          <div className="browser-actions">
            <button type="button" className="btn-ghost sm" onClick={async () => { const r = await browserRpc<{ settings: unknown }>("get"); setJson(JSON.stringify(r.settings, null, 2)); }}>Show JSON</button>
            {json && <button type="button" className="btn-ghost sm" onClick={() => setJson(undefined)}>Hide</button>}
          </div>
          {json && <textarea className="browser-json" readOnly aria-label="Settings JSON" value={json} />}
          <textarea className="browser-json" aria-label="Paste settings JSON to import" placeholder="Paste exported settings JSON here" value={importText} onChange={e => setImportText(e.target.value)} style={{ minHeight: 90 }} />
          {importError && <Notice tone="error">{importError}</Notice>}
          <div className="browser-actions"><button type="button" className="btn-ghost sm" disabled={!importText.trim()} onClick={() => { void doImport(); }}>Import (replaces everything)</button></div>
        </Row>
        <Row title="Reset" desc="Restore every Browser setting to its default."><button type="button" className="btn-ghost sm" onClick={() => setConfirm("reset")}>Reset all…</button></Row>
      </Group>
      {confirm && (
        <SettingsDialog className="computer-full-dialog" title={confirm === "reset" ? "Reset Browser settings?" : "Restart OpenCursor?"} onClose={() => setConfirm(undefined)}>
          <p className="row-desc">{confirm === "reset" ? `All ${sections.length} groups of Browser settings return to their defaults. Cookies and site data are kept.` : "The app closes and starts again. Running agents are stopped."}</p>
          <div className="modal-foot"><button type="button" className="btn-ghost" onClick={() => setConfirm(undefined)}>Cancel</button><button type="button" className="btn-primary" data-dialog-autofocus onClick={() => { void run(); }}>{confirm === "reset" ? "Reset" : "Restart"}</button></div>
        </SettingsDialog>
      )}
    </>
  );
}

export function DnsEditor({ value, onChange }: { value: { host: string; ip: string }[]; onChange(list: { host: string; ip: string }[]): void }) {
  const [host, setHost] = React.useState(""); const [ip, setIp] = React.useState("");
  const ok = /^[a-z0-9*.-]+$/i.test(host) && (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || (ip.includes(":") && /^[0-9a-f:]+$/i.test(ip)));
  return (
    <div>
      {value.length > 0 && <table className="browser-table"><tbody>{value.map((o, i) => <tr key={i}><td className="mono">{o.host}</td><td className="mono">{o.ip}</td><td><button type="button" className="btn-ghost sm" aria-label={`Remove ${o.host}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>Remove</button></td></tr>)}</tbody></table>}
      <div className="browser-field-row" style={{ marginTop: 8 }}>
        <input type="text" aria-label="Host name" placeholder="example.test" value={host} onChange={e => setHost(e.target.value)} />
        <input type="text" aria-label="IP address" placeholder="127.0.0.1" value={ip} onChange={e => setIp(e.target.value)} />
        <button type="button" className="btn-ghost sm" disabled={!ok} onClick={() => { onChange([...value, { host: host.toLowerCase(), ip }]); setHost(""); setIp(""); }}>Add</button>
      </div>
    </div>
  );
}
