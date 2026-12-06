/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Line-level helpers for the read-only code viewer. highlightCode() returns one
// HTML string made of escaped text and <span class="code-token-*"> wrappers; a
// viewer with line numbers needs it per line, so spans that cross a newline are
// closed and reopened at the break.
import { getCodeLanguage, highlightCode } from "../../../shared/codeLanguages";
import { baseName, fileExtension } from "./pathUtils";

const NAME_LANGUAGES: Record<string, string> = {
  dockerfile: "dockerfile", makefile: "makefile", ".bashrc": "bash", ".zshrc": "bash", ".gitignore": "plaintext", ".env": "ini",
};
const EXTENSION_LANGUAGES: Record<string, string> = {
  mjs: "javascript", cjs: "javascript", jsx: "javascript", mts: "typescript", cts: "typescript", tsx: "typescript", yml: "yaml",
  htm: "html", svg: "xml", vue: "html", svelte: "html", sh: "bash", zsh: "bash", ps1: "powershell", psm1: "powershell",
  md: "markdown", mdx: "markdown", jsonc: "json", rs: "rust", py: "python", rb: "ruby", kt: "kotlin", cs: "csharp", h: "c", hpp: "cpp", cc: "cpp",
};

/** Language id for a file name; unknown files render as plain text rather than guessing. */
export function languageForFile(path: string): string {
  const name = baseName(path).toLowerCase();
  const byName = NAME_LANGUAGES[name];
  if (byName) return getCodeLanguage("", byName).id;
  const ext = fileExtension(name);
  if (!ext) return "plaintext";
  const id = getCodeLanguage("", EXTENSION_LANGUAGES[ext] ?? ext).id;
  return id;
}

export function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  const marks = /<span[^>]*>|<\/span>|\n/g;
  let current = "", last = 0;
  for (let match = marks.exec(html); match; match = marks.exec(html)) {
    current += html.slice(last, match.index);
    last = match.index + match[0].length;
    if (match[0] === "\n") {
      lines.push(current + "</span>".repeat(open.length));
      current = open.join("");
    } else if (match[0] === "</span>") {
      open.pop();
      current += match[0];
    } else {
      open.push(match[0]);
      current += match[0];
    }
  }
  lines.push(current + html.slice(last));
  return lines;
}

/** Highlighted HTML for each line of `text` (a trailing newline does not add an empty last line). */
export function highlightLines(text: string, language: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  const html = language === "plaintext" ? escapeText(normalized) : highlightCode(normalized, language);
  const lines = splitHighlightedLines(html);
  if (lines.length > 1 && normalized.endsWith("\n")) lines.pop();
  return lines;
}

function escapeText(value: string): string {
  return value.replace(/[&<>]/g, ch => ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;");
}

/** Wraps spaces and tabs of already-escaped line HTML in spans a stylesheet can draw (the characters stay selectable and copyable). */
export function markWhitespace(lineHtml: string): string {
  return lineHtml.split(/(<[^>]*>)/).map(part => part.startsWith("<") ? part
    : part.replace(/[ \t]/g, ch => ch === " " ? '<span class="dk-ws-s"> </span>' : '<span class="dk-ws-t">\t</span>')).join("");
}

/** Plain text of a line's HTML (for searching inside the viewer). */
export function lineTexts(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Indexes of the lines that contain `query` (case-insensitive); empty query matches nothing. */
export function findLineMatches(lines: readonly string[], query: string, limit = 5000): number[] {
  if (!query) return [];
  const needle = query.toLowerCase();
  const hits: number[] = [];
  for (let i = 0; i < lines.length && hits.length < limit; i++) if (lines[i].toLowerCase().includes(needle)) hits.push(i);
  return hits;
}
