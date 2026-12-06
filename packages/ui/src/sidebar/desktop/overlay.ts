/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The browser pane is a native view that paints above all DOM, so anything that
// must appear over it (menus, dialogs, drags) has to hide it first. This module
// is the single "something covers the page" signal:
//  * code that opens its own overlay/drag calls acquireOverlay()/useOverlayLock();
//  * overlays owned by <App> (More menu, History, modals) are detected by selector.
// BrowserPane reads it with useOverlayOpen() and swaps its view for a snapshot.
import * as React from "react";

/** Elements that cover the page and are not registered through acquireOverlay(). */
export const OVERLAY_SELECTOR = ".more-menu, .history-overlay, .modal-overlay, .dk-menu, .dk-pop, [data-dk-overlay], .model-picker, .mode-dropdown, .approval-menu, .attachment-menu-surface, .code-language-menu, .queue-menu, .oc-select-popup, .oc-date-calendar";

let locks = 0;
let detected = false;
const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;
let frame = 0;

const snapshot = () => locks > 0 || detected;
function emit() { for (const listener of listeners) listener(); }

function scan() {
  frame = 0;
  const next = !!document.querySelector(OVERLAY_SELECTOR);
  if (next !== detected) { detected = next; emit(); }
}
function schedule() { if (!frame) frame = requestAnimationFrame(scan); }

const mayBeOverlay = (node: Node) => node.nodeType === 1 && ((node as Element).matches(OVERLAY_SELECTOR) || !!(node as Element).querySelector(OVERLAY_SELECTOR));
/** Streamed chat text mutates the DOM constantly; only added or removed elements that are (or hold) an overlay matter. */
function onMutations(records: MutationRecord[]) {
  for (const record of records) {
    for (const list of [record.addedNodes, record.removedNodes]) for (const node of list) if (mayBeOverlay(node)) { schedule(); return; }
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    schedule();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { observer?.disconnect(); observer = undefined; if (frame) { cancelAnimationFrame(frame); frame = 0; } detected = false; }
  };
}

/** Marks an overlay or drag as active; call the returned function exactly when it ends. */
export function acquireOverlay(): () => void {
  locks++;
  emit();
  let released = false;
  return () => { if (released) return; released = true; locks--; emit(); };
}

/** True while any overlay is open or a drag is in progress. */
export function useOverlayOpen(): boolean {
  return React.useSyncExternalStore(subscribe, snapshot, () => false);
}

/** Holds an overlay lock while `active` (use for components that render their own popup). */
export function useOverlayLock(active: boolean): void {
  React.useEffect(() => active ? acquireOverlay() : undefined, [active]);
}
