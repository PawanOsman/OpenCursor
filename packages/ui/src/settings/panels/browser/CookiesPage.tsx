/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Browser > Cookies: policy (third-party handling, clear on exit, per-domain rules) and a cookie viewer/editor.
import * as React from "react";
import { Select } from "../../../shared/Select";
import { SettingsDialog } from "../SettingsDialog";
import { Toggle } from "../Toggle";
import type { PageProps } from "../BrowserPanel";
import { cookieGroups, cookieKey, formatExpiry, type CookieRow } from "./model";
import { browserRpc } from "./rpc";
import { CommitLines, Group, Notice, Row } from "./ui";

const blank = (domain = ""): CookieRow => ({ name: "", value: "", domain, path: "/", secure: false, httpOnly: false, expires: 0, session: true });

function CookieEditor({ initial, isNew, onSave, onClose }: { initial: CookieRow; isNew: boolean; onSave(c: CookieRow): Promise<string | undefined>; onClose(): void }) {
  const [c, setC] = React.useState(initial);
  const [error, setError] = React.useState<string>();
  const [expires, setExpires] = React.useState(initial.session ? "" : new Date(initial.expires).toISOString().slice(0, 16));
  const save = async () => {
    const exp = expires ? Date.parse(expires + "Z") : 0;
    setError(await onSave({ ...c, session: !expires, expires: Number.isNaN(exp) ? 0 : exp }));
  };
  return (
    <SettingsDialog className="computer-full-dialog" title={isNew ? "Add cookie" : "Edit cookie"} onClose={onClose}>
      <div className="modal-body">
        <label className="browser-field"><span>Name</span><input type="text" data-dialog-autofocus value={c.name} aria-label="Cookie name" onChange={e => setC({ ...c, name: e.target.value })} /></label>
        <label className="browser-field"><span>Value</span><textarea aria-label="Cookie value" rows={3} value={c.value} onChange={e => setC({ ...c, value: e.target.value })} /></label>
        <div className="browser-field-row">
          <label className="browser-field"><span>Domain</span><input type="text" aria-label="Cookie domain" value={c.domain} placeholder=".example.com" onChange={e => setC({ ...c, domain: e.target.value })} /></label>
          <label className="browser-field"><span>Path</span><input type="text" aria-label="Cookie path" value={c.path} onChange={e => setC({ ...c, path: e.target.value })} /></label>
        </div>
        <label className="browser-field"><span>Expires (UTC, empty = session)</span><input type="datetime-local" aria-label="Cookie expiry" value={expires} onChange={e => setExpires(e.target.value)} /></label>
        <div className="browser-field-row">
          <label><input type="checkbox" checked={c.secure} onChange={e => setC({ ...c, secure: e.target.checked })} /> Secure</label>
          <label><input type="checkbox" checked={c.httpOnly} onChange={e => setC({ ...c, httpOnly: e.target.checked })} /> HttpOnly</label>
          <label className="browser-field-row">SameSite
            <Select value={c.sameSite ?? "unspecified"} onChange={e => setC({ ...c, sameSite: e.target.value })}><option value="unspecified">Unspecified</option><option value="no_restriction">None</option><option value="lax">Lax</option><option value="strict">Strict</option></Select>
          </label>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
      <div className="modal-foot"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!c.name || !c.domain} onClick={() => { void save(); }}>Save cookie</button></div>
    </SettingsDialog>
  );
}

function Viewer({ info }: Pick<PageProps, "info">) {
  const [partition, setPartition] = React.useState(info.partitions[0]?.id ?? "");
  const [filter, setFilter] = React.useState("");
  const [rows, setRows] = React.useState<CookieRow[]>([]);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string>();
  const [editing, setEditing] = React.useState<{ cookie: CookieRow; isNew: boolean }>();
  const [confirm, setConfirm] = React.useState<{ kind: "one"; cookie: CookieRow } | { kind: "domain"; domain: string } | { kind: "all" }>();
  const load = React.useCallback(async () => {
    try { const r = await browserRpc<{ total: number; cookies: CookieRow[] }>("cookiesList", { partition, filter }); setRows(r.cookies); setTotal(r.total); setError(undefined); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [partition, filter]);
  React.useEffect(() => { const t = setTimeout(() => { void load(); }, 200); return () => clearTimeout(t); }, [load]);
  const groups = React.useMemo(() => cookieGroups(rows), [rows]);

  const saveCookie = async (c: CookieRow): Promise<string | undefined> => {
    try {
      if (editing && !editing.isNew && cookieKey(editing.cookie) !== cookieKey(c)) await browserRpc("cookieDelete", { partition, name: editing.cookie.name, domain: editing.cookie.domain, path: editing.cookie.path, secure: editing.cookie.secure });
      const r = await browserRpc<{ error?: string }>("cookieSet", { partition, cookie: c });
      if (r.error) return r.error;
      setEditing(undefined); await load(); return undefined;
    } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const doDelete = async () => {
    const what = confirm; setConfirm(undefined);
    if (!what) return;
    if (what.kind === "one") await browserRpc("cookieDelete", { partition, name: what.cookie.name, domain: what.cookie.domain, path: what.cookie.path, secure: what.cookie.secure });
    else await browserRpc("cookiesClear", { partition, ...(what.kind === "domain" ? { domain: what.domain } : {}) });
    await load();
  };
  return (
    <>
      <div className="browser-actions">
        <Select value={partition} onChange={e => setPartition(e.target.value)} aria-label="Storage">{info.partitions.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
        <input type="search" aria-label="Filter cookies" placeholder="Filter by name or domain" value={filter} onChange={e => setFilter(e.target.value)} />
        <button type="button" className="btn-ghost sm" onClick={() => { void load(); }}>Refresh</button>
        <button type="button" className="btn-ghost sm" onClick={() => setEditing({ cookie: blank(), isNew: true })}>Add cookie</button>
        <button type="button" className="btn-ghost sm" disabled={total === 0} onClick={() => setConfirm({ kind: "all" })}>Clear all…</button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <p className="browser-mini" role="status">{rows.length === total ? `${total} cookie${total === 1 ? "" : "s"}` : `${rows.length} of ${total} cookies`}</p>
      {groups.map(g => (
        <details key={g.domain} className="browser-cookie-group">
          <summary>{g.domain} <span className="browser-mini">({g.cookies.length})</span></summary>
          <table className="browser-table" aria-label={`Cookies for ${g.domain}`}>
            <thead><tr><th>Name</th><th>Value</th><th>Path</th><th>Expires</th><th>Flags</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {g.cookies.map(c => (
                <tr key={cookieKey(c)}>
                  <td className="mono">{c.name}</td><td className="mono">{c.value.length > 60 ? c.value.slice(0, 60) + "…" : c.value}</td><td className="mono">{c.path}</td><td>{formatExpiry(c)}</td>
                  <td>{[c.secure && "Secure", c.httpOnly && "HttpOnly", c.sameSite && c.sameSite !== "unspecified" && c.sameSite].filter(Boolean).join(", ")}</td>
                  <td><div className="browser-field-row"><button type="button" className="btn-ghost sm" onClick={() => setEditing({ cookie: c, isNew: false })}>Edit</button><button type="button" className="btn-ghost sm" onClick={() => setConfirm({ kind: "one", cookie: c })}>Delete</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="browser-actions"><button type="button" className="btn-ghost sm" onClick={() => setConfirm({ kind: "domain", domain: g.domain })}>Delete all for {g.domain}…</button></div>
        </details>
      ))}
      {editing && <CookieEditor initial={editing.cookie} isNew={editing.isNew} onSave={saveCookie} onClose={() => setEditing(undefined)} />}
      {confirm && (
        <SettingsDialog className="computer-full-dialog" title="Delete cookies?" onClose={() => setConfirm(undefined)}>
          <p className="row-desc">{confirm.kind === "one" ? `Delete the cookie “${confirm.cookie.name}” of ${confirm.cookie.domain}?` : confirm.kind === "domain" ? `Delete every cookie of ${confirm.domain}?` : `Delete all ${total} cookies in this storage? You will be signed out of sites.`}</p>
          <div className="modal-foot"><button type="button" className="btn-ghost" data-dialog-autofocus onClick={() => setConfirm(undefined)}>Cancel</button><button type="button" className="btn-primary" onClick={() => { void doDelete(); }}>Delete</button></div>
        </SettingsDialog>
      )}
    </>
  );
}

export function CookiesPage({ info, settings: s, update }: PageProps) {
  const c = s.cookies;
  const rulesText = c.perDomain.map(r => `${r.mode} ${r.pattern}`);
  return (
    <>
      <div className="section-label">Policy</div>
      <Group>
        <Row title="Third-party cookies" desc="Cookies set or sent by a site other than the page you are on.">
          <Select value={c.thirdParty} onChange={e => update({ cookies: { thirdParty: e.target.value } })}><option value="allow">Allow</option><option value="blockTracking">Block known trackers</option><option value="block">Block all</option></Select>
        </Row>
        <Row title="Clear cookies when the app closes" desc="Removes cookies from every browser storage on quit."><Toggle checked={c.clearOnExit} onChange={v => update({ cookies: { clearOnExit: v } })} /></Row>
        {c.clearOnExit && <Row title="Keep these on exit" desc="Domains that are not cleared, one per line." stacked><CommitLines label="Domains kept on exit" value={c.clearOnExitExceptions} rows={3} onCommit={list => update({ cookies: { clearOnExitExceptions: list } })} /></Row>}
        <Row title="Per-domain rules" desc="One per line: “allow example.com”, “block *.ads.test” or “session news.example”." stacked>
          <CommitLines label="Per-domain cookie rules" value={rulesText} rows={3} placeholder={"allow example.com\nblock *.ads.test"}
            onCommit={list => update({ cookies: { perDomain: list.map(l => { const m = /^(allow|session|block)\s+(\S+)$/i.exec(l); return m ? { mode: m[1].toLowerCase(), pattern: m[2] } : undefined; }).filter(Boolean) } })} />
        </Row>
      </Group>
      <div className="section-label">Cookies</div>
      <Viewer info={info} />
    </>
  );
}
