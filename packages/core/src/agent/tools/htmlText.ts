/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// HTML to readable text for WebFetch. The page is untrusted and can be megabytes long, and it is converted on the host
// thread, so every pass here is a single forward scan with indexOf. The lazy regexes this replaces (/<script[\s\S]*?<\/script>/
// and the like) rescan the rest of the document from every opening tag that has no closing tag: a crafted 640 KB page
// kept the host busy for a minute, and a regex cannot be interrupted.

/** Lower-cases ASCII letters only, so every index in the result is an index in the original. */
const asciiLower = (text: string): string => text.replace(/[A-Z]+/g, (run) => run.toLowerCase());

const TAG_END = new Set([" ", "\t", "\n", "\r", "\f", ">", "/"]);

/** Index of the next `<name` (or `</name` when closing) that is a whole tag name, at or after `from`. */
function findTag(lower: string, name: string, from: number, closing = false): number {
  const needle = (closing ? "</" : "<") + name;
  for (let at = lower.indexOf(needle, from); at >= 0; at = lower.indexOf(needle, at + 1)) {
    const next = lower[at + needle.length];
    if (next === undefined || TAG_END.has(next)) return at;
  }
  return -1;
}

/**
 * Replaces each `<name ...>inner</name>` with `map(inner, attributes)`. An opening tag with no closing tag after it ends
 * the scan (no later one can have a closing tag either) and the rest is kept as it is.
 */
export function mapElements(html: string, name: string, map: (inner: string, attributes: string) => string): string {
  const lower = asciiLower(html);
  let out = "";
  let at = 0;
  for (;;) {
    const open = findTag(lower, name, at);
    if (open < 0) break;
    const openEnd = html.indexOf(">", open);
    if (openEnd < 0) break;
    const close = findTag(lower, name, openEnd + 1, true);
    if (close < 0) break;
    const closeEnd = html.indexOf(">", close);
    if (closeEnd < 0) break;
    out += html.slice(at, open) + map(html.slice(openEnd + 1, close), html.slice(open + name.length + 1, openEnd));
    at = closeEnd + 1;
  }
  return at === 0 ? html : out + html.slice(at);
}

/** Removes everything from each `open` marker to the next `close` marker; an unclosed one is removed to the end. */
export function dropBetween(html: string, open: string, close: string): string {
  const lower = asciiLower(html);
  let out = "";
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start < 0) break;
    out += html.slice(at, start);
    const end = lower.indexOf(close, start + open.length);
    if (end < 0) { at = html.length; break; }
    at = end + close.length;
  }
  return at === 0 ? html : out + html.slice(at);
}

/** Replaces every tag (`<` up to the next `>`) with `map(name, closing)`. Text after a `<` that is never closed is kept. */
export function mapTags(html: string, map: (name: string, closing: boolean) => string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    const end = html.indexOf(">", open + 1);
    if (end < 0) break;
    if (end === open + 1) { out += html.slice(at, end + 1); at = end + 1; continue; } // "<>" is text
    const closing = html[open + 1] === "/";
    let stop = open + (closing ? 2 : 1);
    while (stop < end && /[A-Za-z0-9]/.test(html[stop])) stop++;
    out += html.slice(at, open) + map(html.slice(open + (closing ? 2 : 1), stop).toLowerCase(), closing);
    at = end + 1;
  }
  return at === 0 ? html : out + html.slice(at);
}

/** Text of an HTML fragment: tags removed, the common entities decoded, whitespace collapsed. */
export function decodeEntities(text: string): string {
  return mapTags(text, () => "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x2F;/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

const BLOCK_TAGS = new Set(["p", "div", "section", "article", "tr", "br", "hr"]);

/** Convert an HTML document into compact, readable markdown. */
export function htmlToMarkdown(html: string): string {
  // Prefer the <body>; drop non-content elements entirely.
  let s = html;
  const lower = asciiLower(s);
  const body = findTag(lower, "body", 0);
  const bodyEnd = body < 0 ? -1 : s.indexOf(">", body);
  const bodyClose = lower.indexOf("</body>", Math.max(0, bodyEnd));
  if (bodyEnd >= 0) s = s.slice(bodyEnd + 1, bodyClose < 0 ? undefined : bodyClose);
  else if (bodyClose >= 0) s = s.slice(0, bodyClose);
  for (const name of ["script", "style", "noscript", "head"]) s = dropBetween(s, "<" + name, "</" + name + ">");
  s = dropBetween(s, "<!--", "-->");

  // Structural elements -> markdown.
  s = mapElements(s, "h1", (text) => `\n\n# ${text}\n\n`);
  s = mapElements(s, "h2", (text) => `\n\n## ${text}\n\n`);
  s = mapElements(s, "h3", (text) => `\n\n### ${text}\n\n`);
  for (const name of ["h4", "h5", "h6"]) s = mapElements(s, name, (text) => `\n\n#### ${text}\n\n`);
  s = mapElements(s, "li", (text) => `\n- ${text}`);
  s = mapElements(s, "a", (inner, attributes) => {
    const href = /\bhref="([^"]*)"/i.exec(attributes.slice(0, 4000))?.[1];
    if (href === undefined) return inner;
    const text = decodeEntities(inner);
    return href && !href.startsWith("#") && text ? `[${text}](${href})` : text;
  });
  for (const name of ["strong", "b"]) s = mapElements(s, name, (text) => `**${text}**`);
  for (const name of ["em", "i"]) s = mapElements(s, name, (text) => `*${text}*`);
  s = mapElements(s, "code", (text) => `\`${decodeEntities(text)}\``);

  // Block tags break the line; whatever other tags remain become a space. Then decode entities and normalise whitespace.
  return mapTags(s, (name, closing) => !closing && BLOCK_TAGS.has(name) ? "\n" : " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \t]+/gm, "")
    .trim();
}
