/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Element picker v2: the in-page script (hover box, click capture, rich element description) and the pure helpers that
// turn its raw result into a BrowserElementPayload. The page script runs in an isolated world of every frame of the tab.
import type { BrowserElementPayload } from "@opencursor/core/agent/browser/types";

export const PICK_LIMITS = { html: 20_000, css: 6144, attr: 500, parents: 8, text: 500 } as const;

/** Function expression `(el, limits) => raw` describing one element. Self-contained so it can be tested in jsdom. */
export const DESCRIBE_SRC = `(function (el, L) {
  const d = el.ownerDocument, w = d.defaultView;
  const esc = s => (w.CSS && w.CSS.escape ? w.CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"));
  const unique = sel => { try { return d.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const cssPath = node => {
    const parts = [];
    for (let n = node; n && n.nodeType === 1 && n !== d.documentElement && parts.length < 10; n = n.parentElement) {
      if (n.id && unique("#" + esc(n.id))) { parts.unshift("#" + esc(n.id)); break; }
      let part = n.tagName.toLowerCase();
      const attr = ["data-testid", "data-test", "data-cy", "name", "aria-label"].find(a => n.getAttribute(a));
      if (attr && unique(part + "[" + attr + '="' + n.getAttribute(attr).replace(/"/g, '\\\\"') + '"]')) { parts.unshift(part + "[" + attr + '="' + n.getAttribute(attr).replace(/"/g, '\\\\"') + '"]'); break; }
      part += [...n.classList].slice(0, 2).map(c => "." + esc(c)).join("");
      const p = n.parentElement;
      if (p) { const same = [...p.children].filter(c => c.tagName === n.tagName); if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(n) + 1) + ")"; }
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  const xpath = node => {
    if (node.id && d.querySelectorAll('[id="' + node.id.replace(/"/g, "") + '"]').length === 1) return '//*[@id="' + node.id + '"]';
    const parts = [];
    for (let n = node; n && n.nodeType === 1; n = n.parentElement) {
      const same = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [n];
      parts.unshift(n.tagName.toLowerCase() + (same.length > 1 ? "[" + (same.indexOf(n) + 1) + "]" : ""));
    }
    return "/" + parts.join("/");
  };
  const ownText = node => [...node.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join(" ").replace(/\\s+/g, " ").trim();
  const fullText = ((el.innerText !== undefined ? el.innerText : el.textContent) || "").replace(/\\s+/g, " ").trim();
  const tag = el.tagName.toLowerCase();
  const implicit = { a: "link", button: "button", select: "combobox", textarea: "textbox", img: "img", nav: "navigation", main: "main", ul: "list", ol: "list", li: "listitem", table: "table", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", form: "form", header: "banner", footer: "contentinfo", dialog: "dialog" };
  const inputRole = { checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", reset: "button", search: "searchbox" };
  const role = el.getAttribute("role") || (tag === "input" ? (inputRole[el.type] || "textbox") : implicit[tag] || "");
  const labelledby = el.getAttribute("aria-labelledby");
  const name = (el.getAttribute("aria-label") || (labelledby && labelledby.split(/\\s+/).map(i => { const t = d.getElementById(i); return t ? t.textContent.trim() : ""; }).join(" ")) || (el.labels && el.labels[0] && el.labels[0].textContent.trim()) || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder") || (tag === "input" && /^(submit|button|reset)$/.test(el.type) ? el.value : "") || fullText).slice(0, 200);
  const states = ["disabled", "checked", "required", "readonly"].filter(s => el[s] === true).concat(["aria-expanded", "aria-selected", "aria-pressed", "aria-checked", "aria-hidden"].filter(a => el.hasAttribute(a)).map(a => a + "=" + el.getAttribute(a)));
  const own = ownText(el);
  const textSel = own && own.length <= 60 ? "text=" + JSON.stringify(own) : "";
  const attributes = {};
  for (const a of [...el.attributes].slice(0, 60)) attributes[a.name] = a.value.slice(0, L.attr);
  const rect = el.getBoundingClientRect();
  const parents = [];
  for (let n = el.parentElement; n && parents.length < L.parents; n = n.parentElement) {
    parents.push({ tag: n.tagName.toLowerCase(), id: n.id || undefined, classes: [...n.classList].slice(0, 4), selector: n === d.documentElement ? "html" : cssPath(n) });
  }
  // Computed style: a curated list always, then everything that differs from an unstyled element of the same tag.
  const cs = w.getComputedStyle(el);
  const curated = ["display","position","top","right","bottom","left","z-index","float","clear","overflow","overflow-x","overflow-y","visibility","opacity","box-sizing","width","height","min-width","max-width","min-height","max-height","margin","padding","border","border-radius","outline","flex","flex-direction","flex-wrap","justify-content","align-items","align-self","gap","grid-template-columns","grid-template-rows","color","background","background-color","background-image","font-family","font-size","font-weight","font-style","line-height","letter-spacing","text-align","text-decoration","text-transform","white-space","word-break","cursor","pointer-events","user-select","transform","transition","animation","box-shadow","filter","backdrop-filter","object-fit","content","list-style","vertical-align","aspect-ratio"];
  const style = {};
  for (const p of curated) { const v = cs.getPropertyValue(p); if (v) style[p] = v; }
  try {
    const probe = d.createElement(tag); const holder = d.createElement("iframe");
    holder.style.cssText = "position:fixed;left:-9999px;width:0;height:0;border:0;visibility:hidden"; d.documentElement.appendChild(holder);
    const idoc = holder.contentDocument; if (idoc && idoc.body) { idoc.body.appendChild(probe); const base = holder.contentWindow.getComputedStyle(probe);
      for (let i = 0; i < cs.length; i++) { const p = cs[i]; if (p in style || p.startsWith("-webkit-") || p.startsWith("--")) continue; const v = cs.getPropertyValue(p); if (v && v !== base.getPropertyValue(p)) style[p] = v; } }
    holder.remove();
  } catch (e) {}
  let total = 0; const limited = {};
  for (const k of Object.keys(style)) { total += k.length + String(style[k]).length + 4; if (total > L.css) break; limited[k] = String(style[k]).slice(0, 300); }
  const html = el.outerHTML;
  let frameName = ""; try { frameName = w.frameElement ? cssPath(w.frameElement) : ""; } catch (e) {}
  return {
    tag, id: el.id || "", classes: [...el.classList].slice(0, 6),
    selectors: { css: cssPath(el), xpath: xpath(el), text: textSel && d.querySelectorAll("*").length < 20000 ? textSel : "", role: role ? { role, name } : null },
    outerHTML: html.slice(0, L.html), outerHTMLTruncated: html.length > L.html,
    computedStyle: limited, attributes,
    box: { x: Math.round(rect.left + w.scrollX), y: Math.round(rect.top + w.scrollY), width: Math.round(rect.width), height: Math.round(rect.height) },
    accessibility: role || name ? { role: role || "generic", name, states } : null,
    parents, text: fullText.slice(0, L.text), frame: frameName,
  };
})`;

/** Hover box + click capture. Resolves with the description of the clicked element, or undefined when cancelled (Escape / ended). */
export const PICKER_SCRIPT = `(() => new Promise(resolve => {
  const d = document;
  const describe = ${DESCRIBE_SRC};
  const L = ${JSON.stringify({ html: PICK_LIMITS.html, css: PICK_LIMITS.css, attr: PICK_LIMITS.attr, parents: PICK_LIMITS.parents, text: PICK_LIMITS.text })};
  const box = d.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #4c8dff;background:rgba(76,141,255,.18);box-sizing:border-box;left:0;top:0;width:0;height:0;display:none";
  const tip = d.createElement("div");
  tip.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;font:11px/1.4 ui-monospace,Consolas,monospace;background:#1b2330;color:#e8eefc;padding:2px 6px;border-radius:4px;display:none;max-width:60vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  d.documentElement.appendChild(box); d.documentElement.appendChild(tip);
  const previousCursor = d.documentElement.style.cursor;
  d.documentElement.style.cursor = "default";
  let current = null, done = false;
  const finish = value => {
    if (done) return; done = true;
    for (const [type, fn] of listeners) d.removeEventListener(type, fn, true);
    box.remove(); tip.remove(); d.documentElement.style.cursor = previousCursor;
    window.__ocPickCancel = undefined;
    resolve(value);
  };
  const label = el => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.classList.length ? "." + [...el.classList].slice(0, 2).join(".") : "");
  const move = event => {
    const el = event.target;
    if (!(el instanceof Element) || el === box || el === tip) return;
    current = el;
    const r = el.getBoundingClientRect();
    box.style.display = "block"; box.style.left = r.left + "px"; box.style.top = r.top + "px"; box.style.width = r.width + "px"; box.style.height = r.height + "px";
    tip.textContent = label(el) + "  " + Math.round(r.width) + "x" + Math.round(r.height);
    tip.style.display = "block"; tip.style.left = Math.min(Math.max(0, r.left), innerWidth - 120) + "px"; tip.style.top = (r.top > 22 ? r.top - 22 : r.bottom + 2) + "px";
  };
  const swallow = event => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); };
  const click = event => {
    swallow(event);
    const el = current || event.target;
    if (!(el instanceof Element)) return finish(undefined);
    let result; try { result = describe(el, L); } catch (e) { result = undefined; }
    finish(result);
  };
  const key = event => { if (event.key === "Escape") { swallow(event); finish(undefined); } };
  const listeners = [["mousemove", move], ["mouseover", move], ["mousedown", swallow], ["mouseup", swallow], ["pointerdown", swallow], ["pointerup", swallow], ["auxclick", swallow], ["click", click], ["keydown", key]];
  for (const [type, fn] of listeners) d.addEventListener(type, fn, true);
  window.__ocPickCancel = () => finish(undefined);
}))()`;

/** `button#save.primary.big` trimmed to `max` characters, never containing angle brackets. */
export function chipLabel(tag: string, id: string, classes: readonly string[], max = 28): string {
  const clean = (v: string) => v.replace(/[^\w:.#-]/g, "");
  let label = clean(tag.toLowerCase()) || "element";
  if (id) label += `#${clean(id)}`;
  for (const c of classes.slice(0, 2)) { const x = clean(c); if (x) label += `.${x}`; }
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

const str = (v: unknown, max: number): string => typeof v === "string" ? v.slice(0, max) : "";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Validates the raw page result (it comes from a page, so it is untrusted) into a payload with the identity fields filled in. */
export function toPayload(raw: unknown, ctx: { id: string; tabId: string; url: string; title: string; frames?: string[]; now?: number }): BrowserElementPayload | undefined {
  if (!isObj(raw) || typeof raw.tag !== "string") return undefined;
  const sel = isObj(raw.selectors) ? raw.selectors : {};
  const role = isObj(sel.role) ? { role: str(sel.role.role, 40), name: str(sel.role.name, 200) } : undefined;
  const attrs: Record<string, string> = {};
  if (isObj(raw.attributes)) for (const [k, v] of Object.entries(raw.attributes).slice(0, 60)) if (typeof v === "string") attrs[k.slice(0, 80)] = v.slice(0, PICK_LIMITS.attr);
  const style: Record<string, string> = {};
  let total = 0;
  if (isObj(raw.computedStyle)) for (const [k, v] of Object.entries(raw.computedStyle)) { if (typeof v !== "string") continue; total += k.length + v.length + 4; if (total > PICK_LIMITS.css) break; style[k.slice(0, 80)] = v.slice(0, 300); }
  const box = isObj(raw.box) ? raw.box : {};
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : 0;
  const ax = isObj(raw.accessibility) ? raw.accessibility : undefined;
  const classes = Array.isArray(raw.classes) ? raw.classes.filter((c): c is string => typeof c === "string") : [];
  const frames = [...(ctx.frames ?? [])];
  const frame = str(raw.frame, 300);
  if (frame) frames.push(frame);
  return {
    id: ctx.id, tabId: ctx.tabId, url: ctx.url.slice(0, 2048), title: ctx.title.slice(0, 300),
    label: chipLabel(raw.tag, str(raw.id, 80), classes), tag: str(raw.tag, 40),
    selectors: { css: str(sel.css, 1000), xpath: str(sel.xpath, 1000), ...(str(sel.text, 200) ? { text: str(sel.text, 200) } : {}), ...(role ? { role } : {}) },
    frames, outerHTML: str(raw.outerHTML, PICK_LIMITS.html), outerHTMLTruncated: raw.outerHTMLTruncated === true,
    computedStyle: style, attributes: attrs, box: { x: num(box.x), y: num(box.y), width: num(box.width), height: num(box.height) },
    ...(ax ? { accessibility: { role: str(ax.role, 40), name: str(ax.name, 200), ...(Array.isArray(ax.states) ? { states: ax.states.filter((s): s is string => typeof s === "string").slice(0, 10) } : {}) } } : {}),
    parents: (Array.isArray(raw.parents) ? raw.parents.slice(0, PICK_LIMITS.parents) : []).filter(isObj).map(p => ({ tag: str(p.tag, 40), ...(str(p.id, 80) ? { id: str(p.id, 80) } : {}), classes: Array.isArray(p.classes) ? p.classes.filter((c): c is string => typeof c === "string").slice(0, 4) : [], selector: str(p.selector, 500) })),
    text: str(raw.text, PICK_LIMITS.text), pickedAt: ctx.now ?? Date.now(),
  };
}
