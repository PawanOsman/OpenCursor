/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// xterm.js is about 345 KB and only needed once a terminal is on screen, so the desktop page does not carry it in renderer.js:
// it ships as lazy-xterm.js (entry: lazyXterm.ts) and is injected here on first use. The page allows scripts from its own
// files only (script-src 'self'), which a script tag pointing at a sibling file satisfies, both from file:// and from the
// app's web server. Builds that do not define __OC_LAZY_XTERM__ (tests, any other bundler setup) import the module directly.
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

export interface XtermModule {
  Terminal: typeof Terminal;
  FitAddon: typeof FitAddon;
}

/** Replaced by true in the desktop build, where xterm ships as its own file. */
declare const __OC_LAZY_XTERM__: boolean | undefined;

const GLOBAL_NAME = "__ocXterm";
const readGlobal = (): XtermModule | undefined => {
  const value = (window as unknown as Record<string, Partial<XtermModule> | undefined>)[GLOBAL_NAME];
  return value && typeof value.Terminal === "function" && typeof value.FitAddon === "function" ? { Terminal: value.Terminal, FitAddon: value.FitAddon } : undefined;
};

function loadScript(): Promise<XtermModule> {
  const existing = readGlobal();
  if (existing) return Promise.resolve(existing);
  const src = document.getElementById("root")?.dataset.lazyXterm;
  if (!src) return Promise.reject(new Error("The terminal bundle location is not configured."));
  return new Promise<XtermModule>((resolve, reject) => {
    const script = document.createElement("script");
    // A page whose policy is nonce based only runs tags that carry its nonce (the desktop page has none; this keeps the loader portable).
    const nonce = Array.from(document.scripts).map(tag => tag.nonce).find(Boolean);
    if (nonce) script.nonce = nonce;
    script.src = src;
    script.dataset.ocLazy = "xterm";
    script.onload = () => {
      const module = readGlobal();
      if (module) resolve(module);
      else { script.remove(); reject(new Error("The terminal bundle did not initialise.")); }
    };
    // The tag is removed so a retry requests the file again.
    script.onerror = () => { script.remove(); reject(new Error("The terminal bundle could not be loaded.")); };
    document.head.append(script);
  });
}

let loaded: XtermModule | undefined;
let loading: Promise<XtermModule> | undefined;

/** The module when it has already arrived (so a view can attach in its first render), else undefined. */
export function loadedXterm(): XtermModule | undefined {
  return loaded;
}

/** Loads xterm.js once. A failed load is not remembered: the next call tries again. */
export function loadXterm(): Promise<XtermModule> {
  if (loaded) return Promise.resolve(loaded);
  if (!loading) {
    let request: Promise<XtermModule>;
    if (typeof __OC_LAZY_XTERM__ !== "undefined" && __OC_LAZY_XTERM__) request = loadScript();
    else request = import("./lazyXterm").then(module => ({ Terminal: module.Terminal, FitAddon: module.FitAddon }));
    loading = request.then(
      module => { loaded = module; return module; },
      error => { loading = undefined; throw error; },
    );
  }
  return loading;
}

/**
 * Starts fetching the separate file ahead of the first view (the pane calls this while it lists the shells). Does nothing where
 * xterm is part of the bundle already. Never throws: the view that needs the terminal reports a failed load and offers a retry.
 */
export function preloadXterm(): void {
  if (typeof __OC_LAZY_XTERM__ !== "undefined" && __OC_LAZY_XTERM__) void loadXterm().catch(() => undefined);
}
