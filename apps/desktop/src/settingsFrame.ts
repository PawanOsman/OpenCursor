/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Runs inside the settings iframe BEFORE settings.js. The frame has no preload and no Node access, and (served from the oc-settings:
// scheme) a different origin than the chat window: it only talks to the dialog in its parent window, which relays validated messages
// to the main process. Providing acquireVsCodeApi here lets the shared settings React tree run unmodified.
import { applyScheme, initAppearance } from "@opencursor/ui/shared/colorScheme";

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type FrameMessageVerdict = { action: "drop" } | { action: "control"; focus?: "first" | "last"; dark?: boolean } | { action: "pass" };

/** Who may talk to the settings page: only its parent dialog; the dialog's control messages never reach React. */
export function classifyMessage(source: unknown, parent: unknown, data: unknown): FrameMessageVerdict {
  if (source !== parent) return { action: "drop" };
  if (data && typeof data === "object" && "__oc" in data) {
    const message = data as { __oc?: unknown; edge?: unknown; dark?: unknown };
    if (message.__oc === "scheme") return { action: "control", dark: message.dark === true };
    return message.__oc === "focus" ? { action: "control", focus: message.edge === "last" ? "last" : "first" } : { action: "control" };
  }
  return { action: "pass" };
}

/** Escape closes the dialog unless something inside the page (a nested dialog, an open list) is using it. */
export function shouldForwardEscape(input: { key: string; defaultPrevented: boolean; nestedUi: boolean; expanded: boolean }): boolean {
  return input.key === "Escape" && !input.defaultPrevented && !input.nestedUi && !input.expanded;
}

/** The frame allows forms (their submit buttons are the page's primary actions) but must never navigate: a submit React did not handle is cancelled. */
export function blockUnhandledSubmit(event: { defaultPrevented: boolean; preventDefault(): void }): void {
  if (!event.defaultPrevented) event.preventDefault();
}

export function pickEdge<T>(items: readonly T[], edge: unknown): T | undefined {
  return edge === "last" ? items[items.length - 1] : items[0];
}

export interface VsCodeApiShim {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(value: unknown): void;
  /** Asks the parent dialog to close itself (the main Settings Save does this after "Saved"). */
  requestClose(): void;
}

/** The acquireVsCodeApi the shared settings tree calls once; messages go to `parent` wrapped in the dialog's envelope. */
export function createAcquire(parent: { postMessage(message: unknown, target: string): void }): () => VsCodeApiShim {
  let saved: unknown;
  let acquired = false;
  const api: VsCodeApiShim = {
    postMessage: message => { parent.postMessage({ __oc: "settings", message }, "*"); },
    getState: () => saved,
    setState: value => { saved = value; },
    requestClose: () => { parent.postMessage({ __oc: "close" }, "*"); },
  };
  return () => {
    if (acquired) throw new Error("The webview API can only be acquired once.");
    acquired = true;
    return api;
  };
}

function install(): void {
  // The dialog sends the chat window's scheme once the page is ready; until then follow the system setting.
  initAppearance();
  (window as unknown as { acquireVsCodeApi: () => VsCodeApiShim }).acquireVsCodeApi = createAcquire(window.parent);

  const visible = (element: HTMLElement): boolean => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const focusEdge = (edge: unknown): void => {
    const items = Array.from(document.querySelectorAll<HTMLElement>(TABBABLE)).filter(visible);
    (pickEdge(items, edge) ?? document.body).focus();
  };

  window.addEventListener("message", event => {
    const verdict = classifyMessage(event.source, window.parent, event.data);
    if (verdict.action === "pass") return;
    event.stopImmediatePropagation();
    if (verdict.action === "control" && verdict.focus) focusEdge(verdict.focus);
    if (verdict.action === "control" && verdict.dark !== undefined) applyScheme(verdict.dark);
  }, true);

  // Bubble phase: React's own onSubmit handlers have already run by the time this fires.
  document.addEventListener("submit", blockUnhandledSubmit);

  window.addEventListener("keydown", event => {
    if (!shouldForwardEscape({
      key: event.key, defaultPrevented: event.defaultPrevented,
      nestedUi: !!document.querySelector('[role="dialog"], .modal-overlay, [role="listbox"], [role="menu"]'),
      expanded: document.activeElement?.getAttribute("aria-expanded") === "true",
    })) return;
    window.parent.postMessage({ __oc: "escape" }, "*");
  });

  window.addEventListener("load", () => { window.parent.postMessage({ __oc: "ready" }, "*"); });
}

// Tests import the helpers above in a plain Node process, where there is no window.
if (typeof window !== "undefined" && typeof document !== "undefined") install();
