/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Browser > Headers: request/response header override rules (add, edit, delete, reorder, import/export, tester).
import * as React from "react";
import { HTTP_METHODS, RESOURCE_TYPES, type HeaderOp, type HeaderRule } from "@opencursor/core/agent/browser/settings";
import { Select } from "../../../shared/Select";
import { SettingsDialog } from "../SettingsDialog";
import { Toggle } from "../Toggle";
import type { PageProps } from "../BrowserPanel";
import { emptyRule, isForbiddenHeader, moveRule, ruleErrors, upsertRule } from "./model";
import { browserRpc } from "./rpc";
import { Group, Notice } from "./ui";

const describeOps = (r: HeaderRule) => r.ops.map(o => o.op === "remove" ? `remove ${o.header}` : `${o.op} ${o.header}: ${o.value.length > 36 ? o.value.slice(0, 36) + "…" : o.value}`).join("; ");
const describeMatch = (r: HeaderRule) => [r.match.urlPattern, r.match.methods.join("/"), r.match.resourceTypes.join("/")].filter(Boolean).join(" | ");

function RuleEditor({ initial, onSave, onClose }: { initial: HeaderRule; onSave(rule: HeaderRule): void; onClose(): void }) {
  const [rule, setRule] = React.useState<HeaderRule>(initial);
  const [tried, setTried] = React.useState(false);
  const errors = ruleErrors(rule);
  const setOp = (i: number, patch: Partial<HeaderOp>) => setRule(r => ({ ...r, ops: r.ops.map((o, j) => j === i ? { ...o, ...patch } : o) }));
  const toggle = (list: string[], v: string) => list.includes(v) ? list.filter(x => x !== v) : [...list, v];
  return (
    <SettingsDialog title={initial.name === "New rule" && !initial.ops[0]?.header ? "Add header rule" : "Edit header rule"} onClose={onClose} className="computer-full-dialog modal-lg">
      <div className="modal-body">
        <label className="browser-field"><span>Name</span><input type="text" data-dialog-autofocus aria-label="Rule name" value={rule.name} onChange={e => setRule({ ...rule, name: e.target.value })} /></label>
        <div className="browser-field-row">
          <label className="browser-field"><span>Applies to</span>
            <Select value={rule.side} onChange={e => setRule({ ...rule, side: e.target.value as HeaderRule["side"] })}><option value="request">Requests (sent to the site)</option><option value="response">Responses (received)</option></Select>
          </label>
          <label className="browser-field"><span>Pattern type</span>
            <Select value={rule.match.matchType} onChange={e => setRule({ ...rule, match: { ...rule.match, matchType: e.target.value as HeaderRule["match"]["matchType"] } })}><option value="glob">Wildcard (* and **)</option><option value="host">Host name</option><option value="regex">Regular expression</option></Select>
          </label>
        </div>
        <label className="browser-field"><span>URL pattern</span><input type="text" aria-label="URL pattern" value={rule.match.urlPattern} placeholder={rule.match.matchType === "host" ? "*.example.com" : "https://api.example.com/**"} onChange={e => setRule({ ...rule, match: { ...rule.match, urlPattern: e.target.value } })} /></label>
        <fieldset className="browser-field"><span>Methods (none selected = all)</span>
          <div className="browser-field-row">{HTTP_METHODS.map(m => <label key={m}><input type="checkbox" checked={rule.match.methods.includes(m)} onChange={() => setRule({ ...rule, match: { ...rule.match, methods: toggle(rule.match.methods, m) } })} /> {m}</label>)}</div>
        </fieldset>
        <fieldset className="browser-field"><span>Resource types (none selected = all)</span>
          <div className="browser-field-row">{RESOURCE_TYPES.map(t => <label key={t}><input type="checkbox" checked={rule.match.resourceTypes.includes(t)} onChange={() => setRule({ ...rule, match: { ...rule.match, resourceTypes: toggle(rule.match.resourceTypes, t) } })} /> {t}</label>)}</div>
        </fieldset>
        <div className="browser-field"><span>Header actions</span>
          <div className="browser-ops">
            {rule.ops.map((o, i) => (
              <div key={i} className="browser-op">
                <Select value={o.op} onChange={e => setOp(i, { op: e.target.value as HeaderOp["op"] })}><option value="set">Set</option><option value="append">Append</option><option value="remove">Remove</option></Select>
                <input type="text" aria-label={`Header name ${i + 1}`} placeholder="Header-Name" value={o.header} aria-invalid={isForbiddenHeader(o.header) || undefined} onChange={e => setOp(i, { header: e.target.value })} />
                <input type="text" aria-label={`Header value ${i + 1}`} placeholder={o.op === "remove" ? "Only when value matches (optional)" : "Value"} value={o.value} onChange={e => setOp(i, { value: e.target.value })} />
                <button type="button" className="btn-ghost sm" aria-label={`Remove action ${i + 1}`} disabled={rule.ops.length === 1} onClick={() => setRule({ ...rule, ops: rule.ops.filter((_, j) => j !== i) })}>Remove</button>
              </div>
            ))}
          </div>
          <div className="browser-actions"><button type="button" className="btn-ghost sm" disabled={rule.ops.length >= 20} onClick={() => setRule({ ...rule, ops: [...rule.ops, { op: "set", header: "", value: "" }] })}>Add action</button></div>
        </div>
        <label className="browser-field"><span>Description (optional)</span><input type="text" aria-label="Description" value={rule.description} onChange={e => setRule({ ...rule, description: e.target.value })} /></label>
        <label><input type="checkbox" checked={rule.enabled} onChange={e => setRule({ ...rule, enabled: e.target.checked })} /> Enabled</label>
        {tried && errors.length > 0 && <Notice tone="error">{errors.join(". ")}.</Notice>}
        <p className="browser-mini">Host, Content-Length, Transfer-Encoding, Connection and a few other headers are managed by the browser and cannot be changed. Later rules win.</p>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" onClick={() => { if (errors.length) setTried(true); else onSave(rule); }}>Save rule</button>
      </div>
    </SettingsDialog>
  );
}

function ImportExport({ rules, onImport, onClose }: { rules: HeaderRule[]; onImport(text: string, mode: "merge" | "replace"): Promise<string | undefined>; onClose(): void }) {
  const [text, setText] = React.useState("");
  const [exported, setExported] = React.useState<string>();
  const [error, setError] = React.useState<string>();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => { void browserRpc<{ text: string }>("headerRulesExport").then(r => setExported(r.text), () => undefined); }, [rules]);
  const go = async (mode: "merge" | "replace") => { setError(await onImport(text, mode)); };
  return (
    <SettingsDialog className="computer-full-dialog" title="Import or export header rules" onClose={onClose}>
      <div className="modal-body">
        <div className="browser-field"><span>Export ({rules.length} rule{rules.length === 1 ? "" : "s"})</span>
          <textarea className="browser-json" readOnly aria-label="Exported rules" value={exported ?? ""} style={{ minHeight: 110 }} />
          <div className="browser-actions"><button type="button" className="btn-ghost sm" data-dialog-autofocus onClick={() => { void navigator.clipboard?.writeText(exported ?? "").then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }, () => undefined); }}>{copied ? "Copied" : "Copy JSON"}</button></div>
        </div>
        <div className="browser-field"><span>Import</span>
          <textarea className="browser-json" aria-label="Rules JSON to import" placeholder='Paste an array of rules or {"rules": [...]}' value={text} onChange={e => setText(e.target.value)} style={{ minHeight: 110 }} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
        <button type="button" className="btn-ghost" disabled={!text.trim()} onClick={() => { void go("merge"); }}>Add to existing</button>
        <button type="button" className="btn-primary" disabled={!text.trim()} onClick={() => { void go("replace"); }}>Replace all</button>
      </div>
    </SettingsDialog>
  );
}

function Tester() {
  const [url, setUrl] = React.useState("https://example.com/api");
  const [method, setMethod] = React.useState("GET");
  const [type, setType] = React.useState("xhr");
  const [out, setOut] = React.useState<{ request: Record<string, string | string[]>; response: Record<string, string | string[]> }>();
  const run = () => { void browserRpc<NonNullable<typeof out>>("headerRulesTest", { url, method, resourceType: type }).then(setOut, () => setOut(undefined)); };
  const show = (h: Record<string, string | string[]>) => Object.entries(h).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join("\n");
  return (
    <div>
      <div className="browser-field-row">
        <input type="text" aria-label="Test URL" value={url} onChange={e => setUrl(e.target.value)} style={{ width: 300 }} />
        <Select value={method} onChange={e => setMethod(e.target.value)}>{HTTP_METHODS.map(m => <option key={m} value={m}>{m}</option>)}</Select>
        <Select value={type} onChange={e => setType(e.target.value)}>{RESOURCE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</Select>
        <button type="button" className="btn-ghost sm" onClick={run}>Test</button>
      </div>
      {out && <div className="browser-field-row" style={{ alignItems: "flex-start", marginTop: 8 }}>
        <div><div className="browser-mini">Request headers (sample input: User-Agent, Accept)</div><pre className="browser-mono" aria-label="Resulting request headers">{show(out.request)}</pre></div>
        <div><div className="browser-mini">Response headers (sample input: content-type)</div><pre className="browser-mono" aria-label="Resulting response headers">{show(out.response)}</pre></div>
      </div>}
    </div>
  );
}

export function HeadersPage({ settings: s, update }: PageProps) {
  const rules = s.headers;
  const [editing, setEditing] = React.useState<HeaderRule>();
  const [deleting, setDeleting] = React.useState<HeaderRule>();
  const [io, setIo] = React.useState(false);
  const save = (next: HeaderRule[]) => update({ headers: next });
  const importRules = async (text: string, mode: "merge" | "replace"): Promise<string | undefined> => {
    try {
      const r = await browserRpc<{ error?: string; imported?: number; dropped?: number }>("headerRulesImport", { text, mode });
      if (r.error) return r.error;
      setIo(false);
      await update({});
      return undefined;
    } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  return (
    <>
      <div className="section-label">Header overrides</div>
      <p className="browser-mini">Rules rewrite headers of requests sent by the browser pane and the agent browser, or of the responses it receives. Rules run top to bottom; later rules win.</p>
      <div className="browser-actions">
        <button type="button" className="btn-primary" onClick={() => setEditing(emptyRule())}>Add rule</button>
        <button type="button" className="btn-ghost" onClick={() => setIo(true)}>Import / export…</button>
      </div>
      <Group>
        {rules.length === 0 ? <div className="row"><div className="row-text"><div className="row-desc">No rules yet.</div></div></div> : (
          <table className="browser-table" aria-label="Header rules">
            <thead><tr><th>On</th><th>Name</th><th>Side</th><th>Match</th><th>Actions</th><th><span className="sr-only">Controls</span></th></tr></thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={r.id}>
                  <td><Toggle checked={r.enabled} label={`Enable ${r.name}`} onChange={v => save(rules.map(x => x.id === r.id ? { ...x, enabled: v } : x))} /></td>
                  <td>{r.name}{r.description && <div className="browser-mini">{r.description}</div>}</td>
                  <td><span className="browser-badge">{r.side}</span></td>
                  <td className="mono">{describeMatch(r)}</td>
                  <td className="mono">{describeOps(r)}</td>
                  <td>
                    <div className="browser-field-row">
                      <button type="button" className="btn-ghost sm" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => save(moveRule(rules, i, -1))}>↑</button>
                      <button type="button" className="btn-ghost sm" aria-label={`Move ${r.name} down`} disabled={i === rules.length - 1} onClick={() => save(moveRule(rules, i, 1))}>↓</button>
                      <button type="button" className="btn-ghost sm" onClick={() => setEditing(r)}>Edit</button>
                      <button type="button" className="btn-ghost sm" onClick={() => setDeleting(r)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Group>
      <div className="section-label">Try it</div>
      <Tester />
      {editing && <RuleEditor initial={editing} onClose={() => setEditing(undefined)} onSave={rule => { void save(upsertRule(rules, rule)); setEditing(undefined); }} />}
      {io && <ImportExport rules={rules} onImport={importRules} onClose={() => setIo(false)} />}
      {deleting && (
        <SettingsDialog className="computer-full-dialog" title="Delete header rule?" onClose={() => setDeleting(undefined)}>
          <p className="row-desc">“{deleting.name}” will be removed.</p>
          <div className="modal-foot"><button type="button" className="btn-ghost" data-dialog-autofocus onClick={() => setDeleting(undefined)}>Cancel</button><button type="button" className="btn-primary" onClick={() => { void save(rules.filter(r => r.id !== deleting.id)); setDeleting(undefined); }}>Delete</button></div>
        </SettingsDialog>
      )}
    </>
  );
}
