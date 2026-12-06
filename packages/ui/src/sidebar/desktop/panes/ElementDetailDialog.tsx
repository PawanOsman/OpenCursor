/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// In-window viewer for a page element attached to the chat (opened from its chip). aria-modal, focus trap, Esc, backdrop,
// focus restore. Data comes from desktop.browser.getElement(id).
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { errorText, getDesktopApi, type BrowserElementData } from "../../../shared/desktopApi";
import "./browser-annotate.css";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function filterStyle(style: Record<string, string>, query: string): [string, string][] {
  const q = query.trim().toLowerCase();
  const rows = Object.entries(style);
  return q ? rows.filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q)) : rows;
}

function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="dk-el-section">
      <header className="dk-el-section-head"><h3>{title}</h3>{actions}</header>
      {children}
    </section>
  );
}

export function ElementDetailDialog({ elementId, onClose, onFocusTab }: { elementId: string; onClose(): void; onFocusTab?(tabId: string): void }) {
  const [element, setElement] = React.useState<BrowserElementData | null | undefined>(undefined);
  const [error, setError] = React.useState<string>();
  const [query, setQuery] = React.useState("");
  const [copied, setCopied] = React.useState("");
  const card = React.useRef<HTMLDivElement>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  const titleId = React.useId();

  React.useEffect(() => {
    let live = true;
    const api = getDesktopApi()?.browser;
    if (!api) { setElement(null); return; }
    api.getElement(elementId).then(e => { if (live) setElement(e ?? null); }, e => { if (live) { setError(errorText(e)); setElement(null); } });
    return () => { live = false; };
  }, [elementId]);

  React.useEffect(() => {
    const dialog = card.current!;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const items = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
    (dialog.querySelector<HTMLElement>("[data-dialog-autofocus]") ?? items()[0] ?? dialog).focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(); return; }
      if (event.key !== "Tab") return;
      const list = items();
      const first = list[0] ?? dialog, last = list[list.length - 1] ?? dialog;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { event.preventDefault(); first.focus(); }
    };
    const focusin = (event: FocusEvent) => { if (!dialog.contains(event.target as Node)) (items()[0] ?? dialog).focus({ preventScroll: true }); };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focusin);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const copy = (label: string, text: string) => {
    void getDesktopApi()?.system.copyText(text).then(() => { setCopied(label); setTimeout(() => setCopied(c => c === label ? "" : c), 1200); }, () => undefined);
  };
  const pressed = React.useRef(false);
  const CopyButton = ({ label, text }: { label: string; text: string }) => (
    <button type="button" className="btn-ghost dk-el-copy" onClick={() => copy(label, text)} aria-label={`Copy ${label}`}>{copied === label ? "Copied" : "Copy"}</button>
  );

  return (
    <div className="modal-overlay dk-prompt-overlay" data-host-prompt
      onMouseDown={event => { pressed.current = event.target === event.currentTarget; }}
      onClick={event => { const direct = pressed.current && event.target === event.currentTarget; pressed.current = false; if (direct) onClose(); }}>
      <div ref={card} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="modal-card dk-prompt is-wide dk-el-card">
        <div className="dk-prompt-head">
          <h2 id={titleId} className="modal-title dk-prompt-title">{element ? `Page element: ${element.label}` : "Page element"}</h2>
          <button type="button" data-dialog-autofocus className="dk-icon-btn" onClick={onClose} aria-label="Close dialog" title="Close"><Icon name="close" size={15} /></button>
        </div>
        <div className="dk-el-body">
          {element === undefined && <p className="dk-muted">Loading…</p>}
          {element === null && <p className="dk-muted" role="alert">{error ?? "This element is no longer stored (it was removed or comes from another machine). Pick it again in the Browser pane."}</p>}
          {element && (
            <>
              <Section title="Summary">
                <dl className="dk-el-kv">
                  <dt>Tag</dt><dd>&lt;{element.tag}&gt;</dd>
                  <dt>Text</dt><dd>{element.text || "(none)"}</dd>
                  <dt>Size</dt><dd>{Math.round(element.box.width)} × {Math.round(element.box.height)} at ({Math.round(element.box.x)}, {Math.round(element.box.y)})</dd>
                </dl>
              </Section>
              <Section title="Selectors">
                <dl className="dk-el-kv">
                  <dt>CSS</dt><dd><code>{element.selectors.css}</code> <CopyButton label="css" text={element.selectors.css} /></dd>
                  <dt>XPath</dt><dd><code>{element.selectors.xpath}</code> <CopyButton label="xpath" text={element.selectors.xpath} /></dd>
                  {element.selectors.text && <><dt>Text</dt><dd><code>{element.selectors.text}</code> <CopyButton label="text" text={element.selectors.text} /></dd></>}
                  {element.selectors.role && <><dt>Role</dt><dd><code>{element.selectors.role.role} “{element.selectors.role.name}”</code></dd></>}
                  {element.frames.length > 0 && <><dt>Frames</dt><dd><code>{element.frames.join(" > ")}</code></dd></>}
                </dl>
              </Section>
              <Section title="HTML" actions={<CopyButton label="html" text={element.outerHTML} />}>
                <pre className="dk-el-code" tabIndex={0} aria-label="Outer HTML">{element.outerHTML}</pre>
                {element.outerHTMLTruncated && <p className="dk-muted">Cut at 20,000 characters.</p>}
              </Section>
              <Section title={`Computed CSS (${Object.keys(element.computedStyle).length})`}>
                <input type="search" className="dk-el-search" placeholder="Filter properties" aria-label="Filter computed CSS" value={query} onChange={e => setQuery(e.target.value)} />
                <table className="dk-el-table"><tbody>
                  {filterStyle(element.computedStyle, query).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}
                </tbody></table>
              </Section>
              <Section title="Attributes">
                {Object.keys(element.attributes).length === 0 ? <p className="dk-muted">None</p> : (
                  <table className="dk-el-table"><tbody>{Object.entries(element.attributes).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table>
                )}
              </Section>
              <Section title="Accessibility">
                {element.accessibility ? <p>{element.accessibility.role} “{element.accessibility.name}”{element.accessibility.states?.length ? ` (${element.accessibility.states.join(", ")})` : ""}</p> : <p className="dk-muted">No accessible role.</p>}
              </Section>
              <Section title="Parents">
                <ol className="dk-el-parents">{element.parents.map((p, i) => <li key={i}><code>{p.selector}</code></li>)}</ol>
              </Section>
              <Section title="Page and tab">
                <dl className="dk-el-kv">
                  <dt>URL</dt><dd>{element.url}</dd>
                  <dt>Title</dt><dd>{element.title}</dd>
                  <dt>Tab</dt><dd><code>{element.tabId}</code> {onFocusTab && <button type="button" className="btn-ghost dk-el-copy" onClick={() => onFocusTab(element.tabId)}>Focus tab</button>}</dd>
                  <dt>Id</dt><dd><code>{element.id}</code> — the agent can reach this element later with <code>Browser use_element</code>.</dd>
                </dl>
              </Section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
