/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { renderMarkdownBlocks } from "./markdown";
import { typesetRichContent } from "./markdownRich";

interface MountedBlock { html: string; nodes: ChildNode[] }

const COPY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

/** Adds a copy button to each code block of freshly mounted nodes. The button holds only an icon, so a block's text content stays the code. */
function addCopyButtons(nodes: readonly ChildNode[]): void {
  for (const node of nodes) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    const blocks = element.localName === "pre" ? [element] : Array.from(element.querySelectorAll("pre"));
    for (const pre of blocks) {
      if (pre.querySelector(":scope > .code-copy") || !pre.querySelector("code")) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy";
      button.title = "Copy code";
      button.setAttribute("aria-label", "Copy code");
      button.innerHTML = COPY_ICON;
      const lang = SHELL_LANGUAGE.exec(pre.querySelector("code")?.className ?? "")?.[1];
      if (lang) {
        const run = document.createElement("button");
        run.type = "button";
        run.className = "code-run";
        run.title = "Run in terminal";
        run.setAttribute("aria-label", "Run in terminal");
        run.innerHTML = RUN_ICON;
        pre.append(run);
      }
      pre.append(button);
    }
  }
}

const RUN_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.5 2.8v10.4a.6.6 0 0 0 .9.5l8.2-5.2a.6.6 0 0 0 0-1L5.4 2.3a.6.6 0 0 0-.9.5z"/></svg>';
const SHELL_LANGUAGE = /(?:^|\s)language-(bash|powershell)(?:\s|$)/;

/** Asks the host window to run a code block's command in a terminal (the desktop layout and the VS Code sidebar each listen for this). */
export function runInTerminal(command: string, cwd: string | undefined, shell: "bash" | "powershell"): void {
  const body = command.replace(/s+$/, "").slice(0, 8000);
  if (body.trim()) window.dispatchEvent(new CustomEvent("dk-run-in-terminal", { detail: { command: body, cwd, shell } }));
}

function copyText(text: string): Promise<boolean> {
  const fallback = () => {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  };
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true, () => fallback());
  return Promise.resolve(fallback());
}

/** A footnote reference scrolls to its note and the note's back arrow scrolls to the reference. Returns whether the click was one of those. */
function jumpToFootnote(event: React.MouseEvent<HTMLElement>): boolean {
  const target = (event.target as Element | null)?.closest?.(".md-footnote-ref, .md-footnote-back") as HTMLElement | null;
  if (!target || !event.currentTarget.contains(target)) return false;
  const number = target.dataset.footnote;
  const goal = target.classList.contains("md-footnote-ref") ? ".md-footnote-item" : ".md-footnote-ref";
  const found = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(goal)).find((element) => element.dataset.footnote === number);
  if (!found) return false;
  event.preventDefault();
  found.scrollIntoView?.({ block: "center", behavior: "smooth" });
  found.classList.add("md-footnote-flash");
  setTimeout(() => found.classList.remove("md-footnote-flash"), 1200);
  return true;
}

/** Click handler for the copy buttons of a markdown view (one delegated listener, since blocks are re-created while streaming). */
export function onMarkdownClick(event: React.MouseEvent<HTMLElement>): void {
  if (jumpToFootnote(event)) return;
  const run = (event.target as Element | null)?.closest?.(".code-run") as HTMLButtonElement | null;
  if (run && event.currentTarget.contains(run)) {
    event.preventDefault();
    const pre = run.parentElement as HTMLElement | null;
    const lang = SHELL_LANGUAGE.exec(pre?.querySelector("code")?.className ?? "")?.[1] as "bash" | "powershell" | undefined;
    if (pre && lang) runInTerminal(pre.querySelector("code")?.textContent ?? "", pre.dataset.cwd || undefined, lang);
    return;
  }
  const button = (event.target as Element | null)?.closest?.(".code-copy") as HTMLButtonElement | null;
  if (!button || !event.currentTarget.contains(button)) return;
  event.preventDefault();
  const code = button.parentElement?.querySelector("code")?.textContent ?? "";
  void copyText(code).then((ok) => {
    if (!ok) return;
    button.classList.add("copied");
    button.title = "Copied";
    button.setAttribute("aria-label", "Copied");
    button.innerHTML = CHECK_ICON;
    setTimeout(() => {
      if (!button.isConnected) return;
      button.classList.remove("copied");
      button.title = "Copy code";
      button.setAttribute("aria-label", "Copy code");
      button.innerHTML = COPY_ICON;
    }, 1500);
  });
}

/**
 * Keep `root`'s children in sync with `blocks`, touching only blocks that
 * changed. Streaming appends to the trailing block, so earlier blocks keep
 * their DOM (no re-layout, and text selections inside them survive).
 */
export function patchMarkdownBlocks(root: HTMLElement, mounted: MountedBlock[], blocks: readonly string[]): void {
  let same = 0;
  while (same < mounted.length && same < blocks.length && mounted[same].html === blocks[same]) same++;
  for (let index = same; index < mounted.length; index++) for (const node of mounted[index].nodes) node.remove();
  mounted.length = same;
  for (let index = same; index < blocks.length; index++) {
    const template = document.createElement("template");
    template.innerHTML = blocks[index];
    const nodes = Array.from(template.content.childNodes);
    root.append(template.content);
    addCopyButtons(nodes);
    typesetRichContent(nodes);
    mounted.push({ html: blocks[index], nodes });
  }
}

/** Sanitized markdown, updated block by block instead of replacing all innerHTML. */
export const MarkdownView = React.memo(function MarkdownView({ text, autoDirection = true }: { text: string; autoDirection?: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const mounted = React.useRef<MountedBlock[]>([]);
  React.useLayoutEffect(() => {
    if (ref.current) patchMarkdownBlocks(ref.current, mounted.current, renderMarkdownBlocks(text));
  }, [text]);
  return <div ref={ref} className="markdown-content" dir={autoDirection ? "auto" : undefined} onClick={onMarkdownClick} />;
});
