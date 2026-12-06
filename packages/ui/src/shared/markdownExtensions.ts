/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { MarkedExtension, Token, TokenizerAndRendererExtension } from "marked";
import { escapeCodeHtml } from "./codeLanguages";

/*
 * Markdown beyond GFM: math ($…$, $$…$$, \(…\), \[…\]) and footnotes ([^id] with [^id]: text).
 * Both only emit placeholders that the sanitizer keeps (classes and data-footnote); the TeX itself is
 * typeset after mounting by markdownRich.ts, so nothing here produces markup that needs trusting.
 */

// ── Footnotes ──────────────────────────────────────────────────────────────────────────────────────
// Numbering follows the order of first reference, so a document that has footnotes is rendered as a whole
// (see `hasFootnotes`) instead of block by block. The state below belongs to one parse.
const footnotes = { defined: new Set<string>(), order: [] as string[], bodies: new Map<string, string>() };

export function resetFootnotes(): void {
  footnotes.defined.clear();
  footnotes.order.length = 0;
  footnotes.bodies.clear();
}

/** True when the lexed tokens contain a footnote definition. */
export function hasFootnotes(tokens: readonly Token[]): boolean {
  return tokens.some((token) => token.type === "footnoteDef");
}

function footnotesSection(html: string): string {
  const items: string[] = [];
  footnotes.order.forEach((id, index) => {
    const body = footnotes.bodies.get(id);
    if (body === undefined) return;
    const number = index + 1;
    const back = `<span class="md-footnote-back" data-footnote="${number}" title="Back to the reference">↩</span>`;
    const text = /<\/p>\s*$/.test(body) ? body.replace(/<\/p>\s*$/, " " + back + "</p>") : body + back;
    items.push(`<li class="md-footnote-item" data-footnote="${number}">${text}</li>`);
  });
  return items.length ? `${html}<div class="md-footnotes"><hr><ol>${items.join("")}</ol></div>\n` : html;
}

const footnoteDef: TokenizerAndRendererExtension = {
  name: "footnoteDef",
  level: "block",
  start(src) {
    const found = /(?:^|\n)( {0,3}\[\^[^\]\s]+\]:)/.exec(src);
    return found ? found.index + found[0].length - found[1].length : undefined;
  },
  tokenizer(src) {
    const match = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?:[ \t]*\n)*(?: {2,}|\t)[^\n]*)*)(?:\n|$)/.exec(src);
    if (!match) return undefined;
    const text = match[2].replace(/\n(?: {1,4}|\t)/g, "\n").trim();
    const tokens: Token[] = [];
    this.lexer.blockTokens(text, tokens);
    footnotes.defined.add(match[1]);
    return { type: "footnoteDef", raw: match[0], id: match[1], text, tokens };
  },
  renderer(token) {
    footnotes.bodies.set(String(token.id), this.parser.parse(token.tokens ?? []));
    return "";
  },
};

const footnoteRef: TokenizerAndRendererExtension = {
  name: "footnoteRef",
  level: "inline",
  start(src) {
    const index = src.indexOf("[^");
    return index < 0 ? undefined : index;
  },
  tokenizer(src) {
    const match = /^\[\^([^\]\s]+)\]/.exec(src);
    if (!match || !footnotes.defined.has(match[1])) return undefined;
    return { type: "footnoteRef", raw: match[0], id: match[1] };
  },
  renderer(token) {
    const id = String(token.id);
    let index = footnotes.order.indexOf(id);
    if (index < 0) index = footnotes.order.push(id) - 1;
    return `<sup class="md-footnote-ref" data-footnote="${index + 1}" title="Go to the note">${index + 1}</sup>`;
  },
};

// ── Math ───────────────────────────────────────────────────────────────────────────────────────────
const mathBlock: TokenizerAndRendererExtension = {
  name: "mathBlock",
  level: "block",
  start(src) {
    const found = /(?:^|\n)( {0,3}(?:\$\$|\\\[))/.exec(src);
    return found ? found.index + found[0].length - found[1].length : undefined;
  },
  tokenizer(src) {
    const match = /^ {0,3}(?:\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$|\\\[[ \t]*\n?([\s\S]+?)\n?[ \t]*\\\])[ \t]*(?:\n|$)/.exec(src);
    if (!match) return undefined;
    return { type: "mathBlock", raw: match[0], text: (match[1] ?? match[2]).trim() };
  },
  renderer(token) {
    return `<div class="md-math md-math-block">${escapeCodeHtml(String(token.text))}</div>\n`;
  },
};

const mathInline: TokenizerAndRendererExtension = {
  name: "mathInline",
  level: "inline",
  start(src) {
    const index = src.search(/\$|\\[([]/);
    return index < 0 ? undefined : index;
  },
  tokenizer(src) {
    const display = /^\$\$((?:\\[\s\S]|[^$\\])+?)\$\$/.exec(src) ?? /^\\\[([\s\S]+?)\\\]/.exec(src);
    if (display && display[1].trim()) return { type: "mathInline", raw: display[0], text: display[1].trim(), display: true };
    const paren = /^\\\(([\s\S]+?)\\\)/.exec(src);
    if (paren && paren[1].trim()) return { type: "mathInline", raw: paren[0], text: paren[1].trim(), display: false };
    // A single $ pair. Opening next to a space, closing after one or before a digit is prose ("$5 and $10"), not math.
    const single = /^\$(?![\s$])((?:\\.|[^$\\\n])+?)\$(?!\d)/.exec(src);
    if (single && !/\s$/.test(single[1])) return { type: "mathInline", raw: single[0], text: single[1], display: false };
    return undefined;
  },
  renderer(token) {
    return `<span class="md-math${token.display ? " md-math-display" : ""}">${escapeCodeHtml(String(token.text))}</span>`;
  },
};

export const richMarkdown: MarkedExtension = {
  extensions: [mathBlock, mathInline, footnoteDef, footnoteRef],
  hooks: {
    preprocess(markdown) { resetFootnotes(); return markdown; },
    postprocess(html) { return footnotesSection(html); },
  },
};
