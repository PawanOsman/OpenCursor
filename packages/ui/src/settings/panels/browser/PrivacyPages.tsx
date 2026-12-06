/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Browser > Site permissions and Privacy & security.
import * as React from "react";
import { PERMISSION_NAMES, type PermissionMode, type PermissionName, type SiteOverrides } from "@opencursor/core/agent/browser/settings";
import { Select } from "../../../shared/Select";
import { SettingsDialog } from "../SettingsDialog";
import { Toggle } from "../Toggle";
import type { PageProps } from "../BrowserPanel";
import { NumberBox } from "./BasicPages";
import { formatBytes } from "./model";
import { browserRpc } from "./rpc";
import { CommitInput, CommitLines, Group, Row } from "./ui";

const PERM_LABEL: Record<PermissionName, string> = { geolocation: "Location", camera: "Camera", microphone: "Microphone", notifications: "Notifications", clipboardRead: "Clipboard (read)", fullscreen: "Full screen", midi: "MIDI devices", pointerLock: "Pointer lock" };
const MODES = <><option value="block">Block</option><option value="ask">Ask</option><option value="allow">Allow</option></>;

type SiteRule = { pattern: string } & SiteOverrides;

function SiteRuleEditor({ initial, isNew, onSave, onClose }: { initial: SiteRule; isNew: boolean; onSave(rule: SiteRule): void; onClose(): void }) {
  const [r, setR] = React.useState<SiteRule>(initial);
  const tri = (v: boolean | undefined) => v === undefined ? "default" : v ? "on" : "off";
  const fromTri = (v: string): boolean | undefined => v === "default" ? undefined : v === "on";
  const clean = (): SiteRule => {
    const out: SiteRule = { pattern: r.pattern.trim() };
    if (r.javascript !== undefined) out.javascript = r.javascript;
    if (r.images !== undefined) out.images = r.images;
    if (r.popups) out.popups = r.popups;
    if (r.permissions && Object.keys(r.permissions).length) out.permissions = r.permissions;
    return out;
  };
  return (
    <SettingsDialog className="computer-full-dialog" title={isNew ? "Add site rule" : "Edit site rule"} onClose={onClose}>
      <div className="modal-body">
        <label className="browser-field"><span>Site pattern</span><input type="text" data-dialog-autofocus aria-label="Site pattern" placeholder="example.com or *.example.com" value={r.pattern} onChange={e => setR({ ...r, pattern: e.target.value })} /></label>
        <div className="browser-field-row">
          <label className="browser-field"><span>JavaScript</span><Select value={tri(r.javascript)} onChange={e => setR({ ...r, javascript: fromTri(e.target.value) })}><option value="default">Default</option><option value="on">On</option><option value="off">Off</option></Select></label>
          <label className="browser-field"><span>Images</span><Select value={tri(r.images)} onChange={e => setR({ ...r, images: fromTri(e.target.value) })}><option value="default">Default</option><option value="on">On</option><option value="off">Off</option></Select></label>
          <label className="browser-field"><span>Pop-ups</span><Select value={r.popups ?? "default"} onChange={e => setR({ ...r, popups: e.target.value === "default" ? undefined : e.target.value as SiteOverrides["popups"] })}><option value="default">Default</option><option value="block">Block</option><option value="userGesture">After a click</option><option value="allow">Allow</option></Select></label>
        </div>
        <div className="browser-field"><span>Permissions</span>
          {PERMISSION_NAMES.map(n => (
            <div key={n} className="browser-field-row"><span style={{ width: 150 }}>{PERM_LABEL[n]}</span>
              <Select value={r.permissions?.[n] ?? "default"} onChange={e => { const next = { ...(r.permissions ?? {}) }; if (e.target.value === "default") delete next[n]; else next[n] = e.target.value as PermissionMode; setR({ ...r, permissions: next }); }}>
                <option value="default">Default</option>{MODES}
              </Select>
            </div>
          ))}
        </div>
      </div>
      <div className="modal-foot"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!r.pattern.trim()} onClick={() => onSave(clean())}>Save</button></div>
    </SettingsDialog>
  );
}

export function SitesPage({ settings: s, update }: PageProps) {
  const d = s.site.defaults;
  const [editing, setEditing] = React.useState<{ index: number; rule: SiteRule }>();
  const rules = s.site.rules;
  return (
    <>
      <div className="section-label">Defaults for every site</div>
      <Group>
        <Row title="JavaScript" desc="Turning it off breaks most modern pages."><Toggle checked={d.javascript} onChange={v => update({ site: { defaults: { ...d, javascript: v } } })} /></Row>
        <Row title="Images" desc="Off blocks image requests."><Toggle checked={d.images} onChange={v => update({ site: { defaults: { ...d, images: v } } })} /></Row>
        <Row title="Pop-ups and new windows" desc="Always open as a tab in the pane.">
          <Select value={d.popups} onChange={e => update({ site: { defaults: { ...d, popups: e.target.value } } })}><option value="block">Block</option><option value="userGesture">Allow after a click</option><option value="allow">Allow</option></Select>
        </Row>
        {PERMISSION_NAMES.map(n => (
          <Row key={n} title={PERM_LABEL[n]} desc={n === "geolocation" ? "Uses the position set under Privacy & security when allowed." : "What a page may do without being blocked."}>
            <Select value={d.permissions[n]} onChange={e => update({ site: { defaults: { ...d, permissions: { ...d.permissions, [n]: e.target.value } } } })}>{MODES}</Select>
          </Row>
        ))}
      </Group>
      <div className="section-label">Per-site rules</div>
      <div className="browser-actions"><button type="button" className="btn-primary" onClick={() => setEditing({ index: -1, rule: { pattern: "" } })}>Add site rule</button></div>
      <Group>
        {rules.length === 0 ? <div className="row"><div className="row-text"><div className="row-desc">No site rules.</div></div></div> : (
          <table className="browser-table" aria-label="Site rules">
            <thead><tr><th>Site</th><th>Overrides</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{rules.map((r, i) => (
              <tr key={`${r.pattern}-${i}`}>
                <td className="mono">{r.pattern}</td>
                <td>{[r.javascript !== undefined && `JS ${r.javascript ? "on" : "off"}`, r.images !== undefined && `images ${r.images ? "on" : "off"}`, r.popups && `pop-ups ${r.popups}`, ...Object.entries(r.permissions ?? {}).map(([k, v]) => `${PERM_LABEL[k as PermissionName]} ${v}`)].filter(Boolean).join(", ") || "none"}</td>
                <td><div className="browser-field-row"><button type="button" className="btn-ghost sm" onClick={() => setEditing({ index: i, rule: r })}>Edit</button><button type="button" className="btn-ghost sm" onClick={() => update({ site: { rules: rules.filter((_, j) => j !== i) } })}>Delete</button></div></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Group>
      {editing && <SiteRuleEditor initial={editing.rule} isNew={editing.index < 0} onClose={() => setEditing(undefined)} onSave={rule => { void update({ site: { rules: editing.index < 0 ? [...rules, rule] : rules.map((x, j) => j === editing.index ? rule : x) } }); setEditing(undefined); }} />}
    </>
  );
}

export function PrivacyPage({ info, settings: s, update, reload }: PageProps) {
  const [cacheBytes, setCacheBytes] = React.useState<number>();
  const [clearing, setClearing] = React.useState(false);
  const [clearPartition, setClearPartition] = React.useState(info.partitions[0]?.id ?? "");
  const [what, setWhat] = React.useState({ cache: true, cookies: true, storage: true });
  const [newProfile, setNewProfile] = React.useState("");
  const [deleting, setDeleting] = React.useState<string>();
  const geo = s.locale.geolocation;
  React.useEffect(() => { void browserRpc<{ bytes: number }>("cacheSize", { partition: clearPartition }).then(r => setCacheBytes(r.bytes), () => setCacheBytes(undefined)); }, [clearPartition, clearing]);
  const clear = async () => {
    setClearing(true);
    try { await browserRpc("clearData", { partition: clearPartition, what: Object.entries(what).filter(([, on]) => on).map(([k]) => k) }); }
    finally { setClearing(false); }
  };
  const profileValid = /^[a-z0-9-]{1,24}$/.test(newProfile) && !s.privacy.profiles.some(p => p.name === newProfile);
  return (
    <>
      <div className="section-label">Storage</div>
      <Group>
        <Row title="Default storage" desc="Private keeps cookies in memory only; Persistent keeps sign-ins between runs.">
          <Select value={s.privacy.defaultStorage} onChange={e => update({ privacy: { defaultStorage: e.target.value } })}><option value="ephemeral">Private (forgotten on quit)</option><option value="persistent">Persistent</option></Select>
        </Row>
        <Row title="Profiles" desc="Named persistent storages. Turn on “Agent may use” to let the agent reuse a signed-in profile." stacked>
          {s.privacy.profiles.map(p => (
            <div key={p.name} className="browser-field-row"><span className="browser-mono" style={{ width: 160 }}>{p.name}</span>
              <label><Toggle checked={p.agentAccess} label={`Agent may use ${p.name}`} onChange={v => update({ privacy: { profiles: s.privacy.profiles.map(x => x.name === p.name ? { ...x, agentAccess: v } : x) } })} /> Agent may use</label>
              <button type="button" className="btn-ghost sm" onClick={() => setDeleting(p.name)}>Remove…</button>
            </div>
          ))}
          <div className="browser-field-row">
            <input type="text" aria-label="New profile name" placeholder="work (a-z, 0-9, -)" value={newProfile} onChange={e => setNewProfile(e.target.value.toLowerCase())} />
            <button type="button" className="btn-ghost sm" disabled={!profileValid || s.privacy.profiles.length >= 12} onClick={() => { void update({ privacy: { profiles: [...s.privacy.profiles, { name: newProfile, agentAccess: false }] } }); setNewProfile(""); }}>Add profile</button>
          </div>
        </Row>
      </Group>
      <div className="section-label">Security</div>
      <Group>
        <Row title="Certificate errors" desc="Sites with an invalid certificate. Local development servers are usually self-signed.">
          <Select value={s.certificates.policy} onChange={e => update({ certificates: { policy: e.target.value } })}><option value="allowLocalhost">Block, except localhost</option><option value="block">Block everything</option><option value="warn">Block and note the host</option></Select>
        </Row>
        <Row title="Allowed hosts" desc="Hosts whose certificate errors are ignored, one per line (*.dev.test)." stacked><CommitLines label="Hosts with allowed certificate errors" value={s.certificates.allowHosts} rows={3} onCommit={list => update({ certificates: { allowHosts: list } })} /></Row>
        <Row title="WebRTC IP handling" desc="Stops pages from learning your local network addresses.">
          <Select value={s.network.webrtc} onChange={e => update({ network: { webrtc: e.target.value } })}><option value="default">Default</option><option value="publicOnly">Public interface only</option><option value="proxied">Only through the proxy</option><option value="disabled">Disable non-proxied UDP</option></Select>
        </Row>
        <Row title="Send Do Not Track" desc="Adds the DNT: 1 header."><Toggle checked={s.locale.dnt} onChange={v => update({ locale: { dnt: v } })} /></Row>
        <Row title="Send Global Privacy Control" desc="Adds the Sec-GPC: 1 header."><Toggle checked={s.locale.gpc} onChange={v => update({ locale: { gpc: v } })} /></Row>
        <Row title="Developer tools" desc="Allow opening DevTools for a tab (docked inside the pane)."><Toggle checked={s.privacy.devtools} onChange={v => update({ privacy: { devtools: v } })} /></Row>
      </Group>
      <div className="section-label">Language, time zone and position</div>
      <Group>
        <Row title="Languages" desc="Overrides Accept-Language when the user agent page leaves it empty."><CommitInput label="Languages" value={s.locale.languages} placeholder="en-US,en" onCommit={v => update({ locale: { languages: v } })} /></Row>
        <Row title="Time zone" desc="IANA name such as Europe/Berlin. Empty uses the system time zone."><CommitInput label="Time zone" value={s.locale.timezone} placeholder="Europe/Berlin" onCommit={v => update({ locale: { timezone: v } })} /></Row>
        <Row title="Fake position" desc="Latitude and longitude reported to pages that are allowed to ask for location." stacked>
          <div className="browser-field-row">
            <label>Latitude <NumberBox label="Latitude" value={geo?.lat ?? 0} min={-90} max={90} onCommit={v => update({ locale: { geolocation: { lat: v, lon: geo?.lon ?? 0, accuracy: geo?.accuracy ?? 100 } } })} /></label>
            <label>Longitude <NumberBox label="Longitude" value={geo?.lon ?? 0} min={-180} max={180} onCommit={v => update({ locale: { geolocation: { lat: geo?.lat ?? 0, lon: v, accuracy: geo?.accuracy ?? 100 } } })} /></label>
            {geo && <button type="button" className="btn-ghost sm" onClick={() => update({ locale: { geolocation: null } })}>Remove</button>}
          </div>
        </Row>
      </Group>
      <div className="section-label">Browsing data</div>
      <Group>
        <Row title="Clear browsing data" desc={`Cache size: ${cacheBytes === undefined ? "…" : formatBytes(cacheBytes)}`} stacked>
          <div className="browser-field-row">
            <Select value={clearPartition} onChange={e => setClearPartition(e.target.value)} aria-label="Storage to clear">{info.partitions.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
            {(["cache", "cookies", "storage"] as const).map(k => <label key={k}><input type="checkbox" checked={what[k]} onChange={e => setWhat({ ...what, [k]: e.target.checked })} /> {k === "storage" ? "Site data" : k[0].toUpperCase() + k.slice(1)}</label>)}
            <button type="button" className="btn-ghost sm" disabled={clearing || !Object.values(what).some(Boolean)} onClick={() => { void clear(); }}>{clearing ? "Clearing…" : "Clear now"}</button>
          </div>
        </Row>
        <Row title="Cache size limit (MB)" desc="0 uses the default. Applies after a restart."><NumberBox label="Cache size limit" value={s.network.cacheSizeMB} min={0} max={20000} onCommit={v => update({ network: { cacheSizeMB: v } })} /></Row>
      </Group>
      {deleting && (
        <SettingsDialog className="computer-full-dialog" title={`Remove profile “${deleting}”?`} onClose={() => setDeleting(undefined)}>
          <p className="row-desc">Its sign-ins and site data are deleted.</p>
          <div className="modal-foot"><button type="button" className="btn-ghost" data-dialog-autofocus onClick={() => setDeleting(undefined)}>Cancel</button>
            <button type="button" className="btn-primary" onClick={() => { const name = deleting; setDeleting(undefined); void (async () => { await browserRpc("clearData", { partition: `persist:opencursor-browser-${name}`, what: ["cache", "cookies", "storage"] }).catch(() => undefined); await update({ privacy: { profiles: s.privacy.profiles.filter(p => p.name !== name) } }); await reload(); })(); }}>Remove</button></div>
        </SettingsDialog>
      )}
    </>
  );
}
