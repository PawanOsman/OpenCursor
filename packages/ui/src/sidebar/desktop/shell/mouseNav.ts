/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The mouse's side buttons (back / forward) step through the conversations visited in this window.
//
// Which history wins (the rule is decided in the main process, apps/desktop/src/navTarget.ts):
//   1. the pointer is over the browser pane (or the pane has focus and the pointer is outside the window) and that
//      page can step that way -> the pane's own page history steps; the app history does not.
//   2. otherwise -> the app history (the title-bar back/forward, useNavHistory) steps.
// (A mouseup inside an iframe, e.g. the settings dialog, never reaches this document; there only the OS path works.)
// This file is the app-history half. Two sources reach it for the same click and are merged:
//   - the DOM: `mouseup` / `auxclick` with button 3 (back) and 4 (forward), when the pointer is over the app UI;
//   - the main process: Windows `app-command` (browser-backward / browser-forward) and macOS `swipe`, relayed as a
//     "dk-nav-step" message (so the buttons also work when the DOM never sees them).
import * as React from "react";

export type NavDelta = -1 | 1;

/** DOM mouse button -> history direction (3 = browser back, 4 = browser forward); other buttons are not ours. */
export function deltaForMouseButton(button: number): NavDelta | undefined {
  return button === 3 ? -1 : button === 4 ? 1 : undefined;
}

/** Where a step report came from. The same physical click can be reported once by each source. */
export type NavSource = "dom" | "os";

/** A report from the other source inside this window is the same click arriving twice. */
export const NAV_DEDUPE_MS = 350;

/**
 * Returns a function that says whether a step should run now. Only a report from the OTHER source for the same
 * direction right after a step is a duplicate (and it is consumed, so it cannot swallow a later real press); two
 * presses reported by the same source are always two clicks, however fast.
 */
export function createNavGate(now: () => number = Date.now, windowMs = NAV_DEDUPE_MS): (delta: NavDelta, source: NavSource) => boolean {
  let last: { delta: NavDelta; source: NavSource; at: number } | undefined;
  return (delta, source) => {
    const at = now();
    if (last && last.delta === delta && last.source !== source && at - last.at < windowMs) { last = undefined; return false; }
    last = { delta, source, at };
    return true;
  };
}

/** A modal dialog (confirm, error, folder browser...) is open: back/forward must not change the conversation behind it. */
export function modalOpen(doc: Document = document): boolean {
  return !!doc.querySelector('[aria-modal="true"]');
}

/** Message the main process posts to the window (preload dispatches it as a `dk-nav-step` MessageEvent whose data is -1 or 1). */
export const NAV_STEP_EVENT = "dk-nav-step";

export function useMouseNav(handlers: { back(): void; forward(): void }): void {
  const ref = React.useRef(handlers);
  ref.current = handlers;
  React.useEffect(() => {
    const gate = createNavGate();
    const step = (delta: NavDelta, source: NavSource) => {
      if (modalOpen()) return;
      if (gate(delta, source)) (delta < 0 ? ref.current.back : ref.current.forward)();
    };
    // mousedown is cancelled too, so the button cannot start a text selection or a native history navigation.
    const swallow = (event: MouseEvent) => { if (deltaForMouseButton(event.button) !== undefined) event.preventDefault(); };
    const onUp = (event: MouseEvent) => {
      const delta = deltaForMouseButton(event.button);
      if (delta === undefined) return;
      event.preventDefault();
      step(delta, "dom");
    };
    const onRelayed = (event: Event) => {
      const data = (event as MessageEvent).data;
      if (data === -1 || data === 1) step(data, "os");
    };
    document.addEventListener("mousedown", swallow);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("auxclick", swallow);
    window.addEventListener(NAV_STEP_EVENT, onRelayed);
    return () => {
      document.removeEventListener("mousedown", swallow);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("auxclick", swallow);
      window.removeEventListener(NAV_STEP_EVENT, onRelayed);
    };
  }, []);
}
