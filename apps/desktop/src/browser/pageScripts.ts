/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Source text of the small functions the automation engine runs inside pages (Runtime.callFunctionOn / evaluate).
// Kept as strings so they are self-contained; each is a function expression.

/** Finds elements for a Playwright-like locator string: css | text=... | role=name[name="x"] | xpath=... */
export const LOCATE_FN = `function (selector) {
  const out = [];
  const all = () => Array.from(document.querySelectorAll('*'));
  const visibleText = el => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
  if (selector.startsWith('xpath=') || selector.startsWith('//')) {
    const expr = selector.startsWith('xpath=') ? selector.slice(6) : selector;
    const r = document.evaluate(expr, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < r.snapshotLength && out.length < 50; i++) if (r.snapshotItem(i).nodeType === 1) out.push(r.snapshotItem(i));
  } else if (selector.startsWith('text=')) {
    let t = selector.slice(5); const exact = /^".*"$/.test(t); t = t.replace(/^"|"$/g, '').toLowerCase();
    for (const el of all()) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'HEAD', 'META', 'LINK', 'TITLE'].includes(el.tagName)) continue;
      const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
      const hay = own || (el.children.length === 0 ? visibleText(el).toLowerCase() : '');
      if (hay && (exact ? hay === t : hay.includes(t))) out.push(el);
      if (out.length >= 50) break;
    }
  } else if (selector.startsWith('role=')) {
    const m = /^role=([\\w-]+)(?:\\[name=(?:"([^"]*)"|'([^']*)'|([^\\]]*))\\])?$/.exec(selector);
    if (m) {
      const role = m[1].toLowerCase(); const name = (m[2] ?? m[3] ?? m[4] ?? '').toLowerCase();
      const implicit = { button: 'button,input[type=button],input[type=submit],input[type=reset],summary', link: 'a[href],area[href]', textbox: 'input:not([type]),input[type=text],input[type=email],input[type=search],input[type=tel],input[type=url],input[type=password],textarea', checkbox: 'input[type=checkbox]', radio: 'input[type=radio]', combobox: 'select', heading: 'h1,h2,h3,h4,h5,h6', img: 'img', listitem: 'li', list: 'ul,ol', table: 'table', row: 'tr', cell: 'td', navigation: 'nav', main: 'main', option: 'option', slider: 'input[type=range]', searchbox: 'input[type=search]' };
      const sel = '[role="' + role + '"]' + (implicit[role] ? ',' + implicit[role] : '');
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const label = (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.value && el.tagName !== 'TEXTAREA' && el.type === 'submit' && el.value || el.getAttribute('title') || el.getAttribute('placeholder') || visibleText(el) || el.getAttribute('alt') || '').toLowerCase();
        if (!name || label.includes(name)) out.push(el);
        if (out.length >= 50) break;
      }
    }
  } else {
    const list = document.querySelectorAll(selector);
    for (let i = 0; i < list.length && out.length < 50; i++) out.push(list[i]);
  }
  return out;
}`;

/** `<tag#id.class "text">` for error messages. Runs with this = element. */
export const DESCRIBE_FN = `function () {
  const t = this.tagName ? this.tagName.toLowerCase() : 'node';
  const id = this.id ? '#' + this.id : '';
  const cls = typeof this.className === 'string' && this.className.trim() ? '.' + this.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
  const txt = ((this.innerText || this.value || this.getAttribute && this.getAttribute('aria-label') || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  return '<' + t + id + cls + '>' + (txt ? ' "' + txt + '"' : '');
}`;

/**
 * Actionability probe. this = element; arg = kind ("click" | "hover" | "fill" | "type" | "check" | "select" | "drag").
 * Scrolls into view, measures in top-level viewport coordinates, hit-tests the centre.
 */
export const ACTIONABLE_FN = `function (kind, force) {
  const el = this;
  if (!el.isConnected) return { state: 'detached' };
  const needs = { enabled: kind === 'click' || kind === 'fill' || kind === 'type' || kind === 'check' || kind === 'select', editable: kind === 'fill' || kind === 'type' };
  let rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const hiddenStyle = style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0' && false;
  if (!force && (rect.width === 0 || rect.height === 0 || hiddenStyle)) return { state: 'notVisible', detail: hiddenStyle ? 'visibility:hidden or display:none' : 'zero size' };
  const vh = window.innerHeight, vw = window.innerWidth;
  if (rect.top < 0 || rect.left < 0 || rect.bottom > vh || rect.right > vw) { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); rect = el.getBoundingClientRect(); }
  if (!force && needs.enabled) {
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true' || !!el.closest('fieldset[disabled]');
    if (disabled) return { state: 'disabled' };
  }
  if (!force && needs.editable) {
    const ok = el.isContentEditable || (/^(INPUT|TEXTAREA)$/.test(el.tagName) && !el.readOnly) || el.tagName === 'SELECT';
    if (!ok) return { state: 'notEditable' };
  }
  let ox = 0, oy = 0, w = window;
  try { while (w !== w.parent && w.frameElement) { const r = w.frameElement.getBoundingClientRect(); ox += r.left + w.frameElement.clientLeft; oy += r.top + w.frameElement.clientTop; w = w.parent; } } catch (e) {}
  const cx = Math.min(Math.max(rect.left + rect.width / 2, rect.left + 1), rect.right - 1), cy = Math.min(Math.max(rect.top + rect.height / 2, rect.top + 1), rect.bottom - 1);
  const result = { state: 'ok', x: cx + ox, y: cy + oy, box: [Math.round(rect.left + ox), Math.round(rect.top + oy), Math.round(rect.width), Math.round(rect.height)] };
  if (!force && (kind === 'click' || kind === 'hover' || kind === 'drag')) {
    let hit = document.elementFromPoint(cx, cy);
    while (hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint) { const inner = hit.shadowRoot.elementFromPoint(cx, cy); if (!inner || inner === hit) break; hit = inner; }
    const same = hit && (hit === el || el.contains(hit) || (hit.getRootNode && hit.getRootNode().host && el.contains(hit.getRootNode().host)) || hit.closest && hit.closest('label') && hit.closest('label').control === el);
    if (!same && hit) {
      const t = hit.tagName.toLowerCase(), id = hit.id ? '#' + hit.id : '', cls = typeof hit.className === 'string' && hit.className.trim() ? '.' + hit.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
      return { state: 'covered', cover: '<' + t + id + cls + '>', x: result.x, y: result.y, box: result.box };
    }
  }
  return result;
}`;

/** Sets text into the focused editable. this = element. Selects the old content so insertText replaces it. */
export const FOCUS_SELECT_FN = `function () {
  this.focus();
  if (typeof this.select === 'function' && /^(INPUT|TEXTAREA)$/.test(this.tagName) && !/^(checkbox|radio|range|color|file|date|time|month|week|datetime-local)$/.test(this.type)) { try { this.select(); } catch (e) {} }
  else if (this.isContentEditable) { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  return this.tagName.toLowerCase() + ':' + (this.type || '');
}`;

export const FIRE_CHANGE_FN = `function () { this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true })); return true; }`;

/** Direct value assignment for inputs that cannot take typed text (date, range, color...). */
export const SET_VALUE_FN = `function (value) {
  const proto = Object.getPrototypeOf(this); const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(this, value); else this.value = value;
  this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true }));
  return this.value;
}`;

export const SELECT_OPTION_FN = `function (wanted) {
  if (this.tagName !== 'SELECT') return { error: 'not a <select> element' };
  const opts = Array.from(this.options); const picked = [];
  const matches = wanted.map(w => opts.find(o => o.value === w) || opts.find(o => o.label === w || o.textContent.trim() === w) || (/^\\d+$/.test(w) ? opts[Number(w)] : undefined));
  if (matches.some(m => !m)) return { error: 'no option matches ' + JSON.stringify(wanted.filter((w, i) => !matches[i])) + '; available: ' + JSON.stringify(opts.slice(0, 30).map(o => o.label || o.value)) };
  for (const o of opts) o.selected = false;
  for (const m of matches) { m.selected = true; picked.push(m.label || m.value); if (!this.multiple) break; }
  this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true }));
  return { picked };
}`;

export const CHECKED_FN = `function () { return this.checked === true || this.getAttribute('aria-checked') === 'true'; }`;
export const TEXT_FN = `function (max) { return ((this.innerText !== undefined ? this.innerText : this.textContent) || '').slice(0, max); }`;
export const HTML_FN = `function (outer, max) { return (outer ? this.outerHTML : this.innerHTML).slice(0, max); }`;
export const SCROLL_INTO_VIEW_FN = `function () { this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); const r = this.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; }`;

/** Condition probe for wait_for. */
export const WAIT_PROBE = `(function (text, gone, selector) {
  const body = document.body ? document.body.innerText : '';
  const res = {};
  if (text) res.text = body.includes(text) || (document.documentElement.innerText || '').includes(text);
  if (gone) res.gone = !body.includes(gone);
  if (selector) { try { const el = document.querySelector(selector); res.selector = !!el && (el.getClientRects().length > 0); } catch (e) { res.selectorError = String(e); } }
  res.ready = document.readyState;
  return res;
})`;

export const STORAGE_FN = `(function (kind, op, key, value) {
  const s = kind === 'session' ? sessionStorage : localStorage;
  if (op === 'get') { if (key) return s.getItem(key); const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k).slice(0, 500); } return o; }
  if (op === 'set') { s.setItem(key, value); return 'ok'; }
  if (op === 'remove') { s.removeItem(key); return 'ok'; }
  if (op === 'clear') { s.clear(); return 'ok'; }
  throw new Error('unknown storage op ' + op);
})`;
