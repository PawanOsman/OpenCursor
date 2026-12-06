/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Read-only code viewer: line numbers, our token highlighting
// (shared/codeLanguages + code-highlighting.css), wrap, Ctrl+F find and
// jump-to-line. The HTML per line comes from highlightLines(), which only emits
// escaped text and fixed <span class="code-token-*"> wrappers.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { findLineMatches, highlightLines, languageForFile, lineTexts, markWhitespace } from "./codeLines";

export interface CodeViewProps {
  text: string;
  path: string;
  wrap: boolean;
  tabSize: number;
  whitespace: boolean;
  /** 1-based line to reveal; `jumpNonce` re-triggers the jump for the same line. */
  line?: number;
  jumpNonce?: number;
}

const Line = React.memo(function Line({ html, no, match, current, flash }: { html: string; no: number; match: boolean; current: boolean; flash: boolean }) {
  return (
    <div className="dk-code-line" data-line={no} data-match={match || undefined} data-current={current || undefined} data-flash={flash || undefined}>
      <span className="dk-code-no" aria-hidden="true">{no}</span>
      <span className="dk-code-text" dangerouslySetInnerHTML={{ __html: html || "&#8203;" }} />
    </div>
  );
});

export function CodeView({ text, path, wrap, tabSize, whitespace, line, jumpNonce }: CodeViewProps) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const findRef = React.useRef<HTMLInputElement>(null);
  const language = React.useMemo(() => languageForFile(path), [path]);
  const html = React.useMemo(() => {
    const lines = highlightLines(text, language);
    return whitespace ? lines.map(markWhitespace) : lines;
  }, [text, language, whitespace]);
  const plain = React.useMemo(() => lineTexts(text), [text]);

  const [findOpen, setFindOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [cursor, setCursor] = React.useState(0);
  const matches = React.useMemo(() => findLineMatches(plain, query), [plain, query]);
  const matchSet = React.useMemo(() => new Set(matches), [matches]);
  const currentLine = matches.length ? matches[((cursor % matches.length) + matches.length) % matches.length] : -1;
  const [flash, setFlash] = React.useState<number | null>(null);

  const reveal = React.useCallback((index: number) => {
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-line="${index + 1}"]`);
    el?.scrollIntoView({ block: "center" });
  }, []);

  // Jump to the requested line once the lines exist.
  React.useEffect(() => {
    if (!line || line < 1) return;
    const target = Math.min(line, html.length) - 1;
    setFlash(target);
    const frame = requestAnimationFrame(() => reveal(target));
    const timer = setTimeout(() => setFlash(null), 1800);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [line, jumpNonce, html.length, reveal]);

  React.useEffect(() => { if (currentLine >= 0) reveal(currentLine); }, [currentLine, reveal]);
  React.useEffect(() => { setCursor(0); }, [query, text]);
  // A different file starts without a stale search.
  React.useEffect(() => { setFindOpen(false); setQuery(""); }, [path]);

  const openFind = () => {
    setFindOpen(true);
    const selected = window.getSelection()?.toString();
    if (selected && !selected.includes("\n") && selected.length < 200) setQuery(selected);
    requestAnimationFrame(() => { findRef.current?.focus(); findRef.current?.select(); });
  };
  const closeFind = () => { setFindOpen(false); rootRef.current?.focus({ preventScroll: true }); };
  const step = (delta: number) => setCursor(value => value + delta);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
      event.preventDefault(); event.stopPropagation(); openFind();
    } else if (event.key === "F3" && findOpen) {
      event.preventDefault(); step(event.shiftKey ? -1 : 1);
    }
  };
  const onFindKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeFind(); }
  };

  const digits = Math.max(2, String(html.length).length);
  const status = !query ? "" : matches.length ? `${((cursor % matches.length) + matches.length) % matches.length + 1} of ${matches.length}` : "No results";

  return (
    <div className="dk-code" data-wrap={wrap || undefined} onKeyDown={onKeyDown}>
      {findOpen && (
        <div className="dk-code-find" role="search">
          <input ref={findRef} className="dk-field" type="text" value={query} placeholder="Find in file" aria-label="Find in file"
            spellCheck={false} aria-invalid={!!query && matches.length === 0 || undefined}
            onChange={event => setQuery(event.target.value)} onKeyDown={onFindKeyDown} />
          <span className="dk-code-find-count dk-muted" aria-live="polite">{status}</span>
          <button type="button" className="dk-icon-btn" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}><Icon name="chevU" size={14} /></button>
          <button type="button" className="dk-icon-btn" title="Next match (Enter)" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}><Icon name="chevD" size={14} /></button>
          <button type="button" className="dk-icon-btn" title="Close (Esc)" aria-label="Close find" onClick={closeFind}><Icon name="close" size={14} /></button>
        </div>
      )}
      <div ref={rootRef} className="dk-code-scroll" tabIndex={0} role="region" aria-label={`Contents of ${path}`}
        style={{ "--dk-tab": tabSize, "--dk-gutter": `${digits}ch` } as React.CSSProperties}>
        <div className="dk-code-lines">
          {html.map((lineHtml, index) => (
            <Line key={index} html={lineHtml} no={index + 1} match={matchSet.has(index)} current={index === currentLine} flash={index === flash} />
          ))}
        </div>
      </div>
    </div>
  );
}
