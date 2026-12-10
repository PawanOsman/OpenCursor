/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The main window's prompt host: the desktop app never opens an OS box or an extra window for a question, it asks here.
// Input boxes, pick lists, confirmations and the read-only text viewer are modal dialogs over the chat, shown one at a
// time. The Settings dialog has its own host (settings/panels/HostPromptHost.tsx) for questions asked while it is open;
// both speak the protocol in shared/hostPrompt.ts.
import { PdfFrame } from "../../components/PdfFrame";
import * as React from "react";
import { DESKTOP_LIMITS, getDesktopApi, type DesktopPromptApi } from "../../../shared/desktopApi";
import { HOST_PROMPT_LIMITS, confirmDefaultIndex, confirmTitle, isDestructiveLabel, parseQuestionMessage, type HostQuestionMessage } from "../../../shared/hostPrompt";
import { Icon } from "../../../shared/icons";
import { MarkdownView } from "../../../shared/MarkdownView";
import { isMarkdownPath } from "../../../shared/markdown";
import { FileActions } from "../../components/FileActions";
import { highlightLines, languageForFile } from "../panes/codeLines";
import { formatBytes } from "../panes/pathUtils";
import { useOverlayLock } from "../overlay";
import "./host-prompt.css";

const DEFAULT_TITLE = "OpenCursor";
/** Longest viewer text that is syntax-highlighted. */
const HIGHLIGHT_VIEW_CHARS = 300_000;
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), a[href], [tabindex="0"]';

/** Modal shell: aria-modal dialog, focus trap, Esc and backdrop dismissal, focus restored to the opener. */
function PromptFrame({ title, onClose, wide, children }: { title: string; onClose(): void; wide?: boolean; children: React.ReactNode }) {
  const card = React.useRef<HTMLDivElement>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  const titleId = React.useId();
  React.useEffect(() => {
    const dialog = card.current!;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const items = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => !item.closest("[hidden]"));
    const initial = () => dialog.querySelector<HTMLElement>("[data-dialog-autofocus]") ?? items()[0] ?? dialog;
    initial().focus({ preventScroll: true });
    // A page that autofocuses after the dialog mounted (a prompt resent after a reload) must not keep the keyboard.
    const retries = [60, 250, 700].map(delay => window.setTimeout(() => { if (!dialog.contains(document.activeElement)) initial().focus({ preventScroll: true }); }, delay));
    // The Settings dialog (an iframe) is inert while a main-window question is up, so it cannot take the keyboard or Esc.
    const frozen = new Set<HTMLElement>();
    const freeze = () => document.querySelectorAll<HTMLElement>(".dk-settings-overlay").forEach(el => { if (!el.hasAttribute("inert")) { el.setAttribute("inert", ""); frozen.add(el); } });
    freeze();
    const watcher = new MutationObserver(freeze);
    watcher.observe(document.body, { childList: true, subtree: true });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(); return; }
      if (event.key !== "Tab") return;
      const list = items();
      const first = list[0] ?? dialog, last = list[list.length - 1] ?? dialog;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog)) { event.preventDefault(); last.focus({ preventScroll: true }); }
      else if (!event.shiftKey && (active === last || active === dialog)) { event.preventDefault(); first.focus({ preventScroll: true }); }
    };
    // Focus never leaves the dialog while it is shown.
    const focusin = (event: FocusEvent) => { if (!dialog.contains(event.target as Node)) initial().focus({ preventScroll: true }); };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin);
    return () => {
      retries.forEach(window.clearTimeout);
      watcher.disconnect();
      frozen.forEach(el => el.removeAttribute("inert"));
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focusin);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  // A drag that starts in the card and ends on the backdrop (selecting text and overshooting) is not a click on the backdrop.
  const pressedBackdrop = React.useRef(false);
  return <div className="modal-overlay dk-prompt-overlay" data-host-prompt
    onMouseDown={event => { pressedBackdrop.current = event.target === event.currentTarget; if (pressedBackdrop.current) event.preventDefault(); }}
    onClick={event => { const direct = pressedBackdrop.current && event.target === event.currentTarget; pressedBackdrop.current = false; if (direct) onClose(); }}>
    <div ref={card} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={"modal-card dk-prompt" + (wide ? " is-wide" : "")}>
      <div className="dk-prompt-head">
        <h2 id={titleId} className="modal-title dk-prompt-title">{title}</h2>
        <button type="button" className="dk-icon-btn" onClick={onClose} aria-label="Close dialog" title="Close"><Icon name="close" size={15} /></button>
      </div>
      {children}
    </div>
  </div>;
}

type Of<K extends HostQuestionMessage["kind"]> = Extract<HostQuestionMessage, { kind: K }>;

function InputDialog({ question, done }: { question: Of<"input">; done(value: string | undefined): void }) {
  const [value, setValue] = React.useState(question.value ?? "");
  const label = question.prompt || question.placeholder || "Value";
  return <PromptFrame title={question.title || DEFAULT_TITLE} onClose={() => done(undefined)}>
    <form className="dk-prompt-form" onSubmit={event => { event.preventDefault(); done(value); }}>
      <label className="dk-prompt-field"><span>{label}</span>
        <input data-dialog-autofocus aria-label={label} className="dk-prompt-input" type={question.password ? "password" : "text"} value={value} placeholder={question.placeholder}
          autoComplete="off" spellCheck={false} onChange={event => setValue(event.target.value)} /></label>
      {question.error && <div className="dk-prompt-error" role="alert">{question.error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={() => done(undefined)}>Cancel</button>
        <button type="submit" className="btn-primary">OK</button>
      </div>
    </form>
  </PromptFrame>;
}

function PickDialog({ question, done }: { question: Of<"pick">; done(value: number[] | undefined): void }) {
  const [chosen, setChosen] = React.useState<number[]>(() => question.many || !question.items.length ? [] : [0]);
  const toggle = (index: number) => setChosen(previous => question.many ? (previous.includes(index) ? previous.filter(item => item !== index) : [...previous, index]) : [index]);
  const title = question.title || question.placeholder || DEFAULT_TITLE;
  return <PromptFrame title={title} onClose={() => done(undefined)}>
    <form className="dk-prompt-form" onSubmit={event => { event.preventDefault(); if (chosen.length) done(chosen); }}>
      {question.title && question.placeholder && <p className="dk-prompt-hint">{question.placeholder}</p>}
      <div className="dk-prompt-list" role={question.many ? "group" : "radiogroup"} aria-label={title}>
        {question.items.map((item, index) => <label key={index} className={"dk-prompt-item" + (chosen.includes(index) ? " selected" : "")}
          onDoubleClick={() => { if (!question.many) done([index]); }}>
          <input type={question.many ? "checkbox" : "radio"} name="dk-prompt-pick" data-dialog-autofocus={index === 0 || undefined} checked={chosen.includes(index)} onChange={() => toggle(index)} />
          <span className="dk-prompt-text">
            <span>{item.label}</span>
            {item.description && <span className="dk-prompt-desc">{item.description}</span>}
            {item.detail && <span className="dk-prompt-desc">{item.detail}</span>}
          </span>
        </label>)}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={() => done(undefined)}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={!chosen.length}>OK</button>
      </div>
    </form>
  </PromptFrame>;
}

function ConfirmView({ question, done }: { question: Of<"confirm">; done(value: string | undefined): void }) {
  const buttons = question.buttons;
  // Cancel starts out focused unless the one choice is harmless: a stray Enter never picks a destructive or persistent choice.
  const defaultIndex = confirmDefaultIndex(buttons);
  return <PromptFrame title={confirmTitle(question.level)} onClose={() => done(undefined)}>
    <div className="dk-prompt-body" role="document">
      <p className={"dk-prompt-message" + (question.level === "error" ? " is-error" : "")}>{question.message}</p>
      {question.detail && <p className="dk-prompt-hint">{question.detail}</p>}
    </div>
    <div className={"modal-actions" + (buttons.length > 3 ? " is-stacked" : "")}>
      {buttons.length > 0 && <button type="button" className="btn-ghost" data-dialog-autofocus={defaultIndex < 0 || undefined} onClick={() => done(undefined)}>Cancel</button>}
      {buttons.map((label, index) => <button key={index} type="button" data-dialog-autofocus={index === defaultIndex || undefined}
        className={isDestructiveLabel(label) ? "btn-ghost dk-danger" : "btn-primary"} onClick={() => done(label)}>{label}</button>)}
      {buttons.length === 0 && <button type="button" data-dialog-autofocus className="btn-primary" onClick={() => done(undefined)}>OK</button>}
    </div>
  </PromptFrame>;
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back to the host clipboard */ }
  const api = getDesktopApi();
  if (!api) return false;
  try { await api.system.copyText(text); return true; } catch { return false; }
}

/** Read-only text viewer: file name as the title, monospace text with line numbers, the revealed range highlighted, copy button. */
export function TextViewer({ question, done }: { question: Of<"view">; done(): void }) {
  const lines = React.useMemo(() => question.text.split(/\r?\n/).length, [question.text]);
  const first = question.firstLine ?? 0;
  const total = question.totalLines ?? lines;
  const scroller = React.useRef<HTMLDivElement>(null);
  const [copied, setCopied] = React.useState(false);
  // The requested line, relative to the text that was kept (a long text is cut around it).
  const target = question.line === undefined ? undefined : question.line - first;
  const pastEnd = question.line !== undefined && question.line >= total;
  const marked = target !== undefined && target >= 0 && target < lines ? { top: target, count: Math.min(lines - target, (question.endLine ?? question.line!) - question.line! + 1) } : undefined;
  React.useEffect(() => {
    const box = scroller.current;
    if (!box || !marked) return;
    const probe = box.querySelector<HTMLElement>(".dk-viewer-code");
    const lineHeight = probe ? parseFloat(getComputedStyle(probe).lineHeight) || 18 : 18;
    box.scrollTop = Math.max(0, marked.top * lineHeight - box.clientHeight / 2);
  }, [marked?.top]);
  // Highlighted by file name, like the Files pane (very large files stay plain).
  const codeHtml = React.useMemo(() => {
    if (question.media || question.binary) return "";
    const language = question.path || question.title ? languageForFile(question.path || question.title) : "plaintext";
    return highlightLines(question.text, question.text.length > HIGHLIGHT_VIEW_CHARS ? "plaintext" : language).join("\n");
  }, [question.text, question.path, question.title, question.media, question.binary]);
  const numbers = React.useMemo(() => Array.from({ length: lines }, (_, index) => index + 1 + first).join("\n"), [lines, first]);
  const cutBefore = first > 0, cutAfter = !!question.truncated && first + lines < total;
  const note = question.truncated
    ? `Showing lines ${(first + 1).toLocaleString()} to ${(first + lines).toLocaleString()} of ${total.toLocaleString()}${cutBefore || cutAfter ? " (the file is large: the rest is not shown)" : ""}${pastEnd ? `. Line ${(question.line! + 1).toLocaleString()} is past the end.` : ""}`
    : `${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}${pastEnd ? `. Line ${(question.line! + 1).toLocaleString()} is past the end.` : ""}`;
  const markdown = !question.media && !question.binary && isMarkdownPath(question.path || question.title);
  const [mode, setMode] = React.useState<"preview" | "source">("preview");
  // Markdown opens formatted; Source shows the raw text.
  const showRendered = markdown && mode === "preview";
  const isMedia = !!question.media, isBinary = !!question.binary && !isMedia;
  const [actionNote, setActionNote] = React.useState("");
  return <PromptFrame title={question.title || DEFAULT_TITLE} wide onClose={done}>
    <div className="dk-viewer-meta">
      <span>{showRendered ? "Formatted" : isMedia || isBinary ? (question.size !== undefined ? formatBytes(question.size) : "") : note}{actionNote && ` · ${actionNote}`}</span>
      <span className="dk-viewer-tools">
        {markdown && <button type="button" className="btn-ghost" aria-pressed={!showRendered} onClick={() => setMode(showRendered ? "source" : "preview")}>{showRendered ? "Source" : "Preview"}</button>}
        {question.path && <FileActions path={question.path} onNote={setActionNote} />}
        {!isMedia && !isBinary && <button type="button" className="btn-ghost" onClick={() => { void copyText(question.text).then(ok => { setCopied(ok); if (ok) window.setTimeout(() => setCopied(false), 1500); }); }}>{copied ? "Copied" : "Copy"}</button>}
      </span>
    </div>
    {isMedia ? <div className="dk-viewer-media" data-dialog-autofocus tabIndex={0}>
      {question.media!.mime.startsWith("video/") ? <video src={question.media!.dataUrl} controls preload="metadata" aria-label={question.title} />
        : question.media!.mime.startsWith("audio/") ? <audio src={question.media!.dataUrl} controls preload="metadata" aria-label={question.title} />
        : question.media!.mime === "application/pdf" ? <PdfFrame title={question.title} dataUrl={question.media!.dataUrl} />
        : <img src={question.media!.dataUrl} alt={question.title} />}
    </div> : isBinary ? <div className="dk-viewer-media dk-viewer-binary" data-dialog-autofocus tabIndex={0}>
      <div>This file can&rsquo;t be previewed here{question.size !== undefined && question.size > DESKTOP_LIMITS.fsPreviewBytes ? " because it is too large" : ""}.</div>
      <div className="dk-muted">Use Open to view it in its own app, or Download to save a copy.</div>
    </div> : showRendered ? <div className="dk-viewer-scroll dk-viewer-md" tabIndex={0} role="region" aria-label={`Contents of ${question.title}`} data-dialog-autofocus><MarkdownView text={question.text} /></div>
    : <div ref={scroller} className="dk-viewer-scroll" tabIndex={0} role="region" aria-label={`Contents of ${question.title}`} data-dialog-autofocus>
      <div className="dk-viewer-body">
        {marked && <div className="dk-viewer-mark" aria-hidden="true" data-viewer-mark style={{ top: `calc(var(--sp-3) + ${marked.top * 18}px)`, height: marked.count * 18 }} />}
        <pre className="dk-viewer-gutter" aria-hidden="true">{numbers}</pre>
        <pre className="dk-viewer-code" dangerouslySetInnerHTML={{ __html: codeHtml }} />
      </div>
    </div>}
    <div className="modal-actions"><button type="button" className="btn-primary" onClick={done}>Close</button></div>
  </PromptFrame>;
}

/** Mounted once in the desktop layout. Questions queue and are shown one at a time; a withdrawn question disappears. */
export function HostPromptHost({ api = getDesktopApi()?.prompt }: { api?: DesktopPromptApi }) {
  const [queue, setQueue] = React.useState<HostQuestionMessage[]>([]);
  React.useEffect(() => {
    if (!api) return;
    const offQuestion = api.onQuestion(raw => {
      const question = parseQuestionMessage(raw);
      if (!question) return;
      setQueue(previous => {
        if (previous.some(item => item.id === question.id)) return previous;
        // A priority question (the quit confirmation) is shown first and is never refused for lack of room.
        if (question.priority === true) return [question, ...previous];
        if (previous.length >= HOST_PROMPT_LIMITS.pending) return previous;
        if (question.kind === "view" && previous.filter(item => item.kind === "view").length >= HOST_PROMPT_LIMITS.views) return previous;
        return [...previous, question];
      });
    });
    const offCancel = api.onCancel(event => setQueue(previous => event?.id ? previous.filter(item => item.id !== event.id) : []));
    api.ready();
    return () => { offQuestion(); offCancel(); };
  }, [api]);
  const current = queue[0];
  useOverlayLock(!!current);
  if (!api || !current) return null;
  const done = (value: unknown) => { api.answer(current.id, value); setQueue(previous => previous.filter(item => item.id !== current.id)); };
  // Keyed by id so each question starts with fresh field state.
  switch (current.kind) {
    case "input": return <InputDialog key={current.id} question={current} done={done} />;
    case "pick": return <PickDialog key={current.id} question={current} done={done} />;
    case "view": return <TextViewer key={current.id} question={current} done={() => done(undefined)} />;
    default: return <ConfirmView key={current.id} question={current} done={done} />;
  }
}
