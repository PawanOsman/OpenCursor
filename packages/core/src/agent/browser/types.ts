/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract between the shared agent engine and the desktop in-app browser (SPEC6-browser.md).
// The engine never imports Electron: the desktop app registers a BrowserHost (registry.ts); the VS Code
// extension never does, so every consumer must treat `undefined` as "use the legacy headless tools".

/** Actions of the `Browser` tool. Observe-class actions never raise a per-call approval card. */
export const BROWSER_ACTIONS = [
  "tabs", "new_tab", "select_tab", "close_tab", "navigate", "back", "forward", "reload",
  "snapshot", "screenshot", "get_text", "get_html", "find",
  "click", "hover", "drag", "scroll", "type", "fill", "fill_form", "press_key", "select_option", "check", "uncheck", "upload_file", "handle_dialog",
  "wait_for", "evaluate", "cookies", "storage", "console", "network", "network_body", "emulate", "pdf", "downloads", "use_element", "batch", "close",
] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

export const BROWSER_OBSERVE_ACTIONS: readonly BrowserAction[] = ["tabs", "select_tab", "snapshot", "screenshot", "get_text", "get_html", "find", "wait_for", "console", "network", "network_body", "use_element"];

/** One element chosen with the picker in the browser pane; stored in the data dir, referenced from a chat chip by `id`. */
export interface BrowserElementPayload {
  id: string;
  /** Native view id of the tab the element was picked in (the agent's `tab` argument). */
  tabId: string;
  url: string;
  title: string;
  /** Short chip title, e.g. `button#save.primary`. */
  label: string;
  tag: string;
  selectors: { css: string; xpath: string; text?: string; role?: { role: string; name: string } };
  /** Chain of frame selectors from the top document to the element's document; empty for the main frame. */
  frames: string[];
  outerHTML: string;
  outerHTMLTruncated: boolean;
  computedStyle: Record<string, string>;
  attributes: Record<string, string>;
  box: { x: number; y: number; width: number; height: number };
  accessibility?: { role: string; name: string; description?: string; states?: string[] };
  parents: { tag: string; id?: string; classes?: string[]; selector: string }[];
  text: string;
  pickedAt: number;
}

/** Everything the engine may ask of the in-app browser. Implemented by apps/desktop/src/browser/**. */
export interface BrowserHost {
  /** True when the agent browser is enabled in Settings > Browser. */
  enabled(): boolean;
  /** Runs one `Browser` tool call for a run (`runKey` = shellSessionKey); never throws, errors are returned as text. */
  run(runKey: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<BrowserResult>;
  /** Domain a call would touch, for approval and allow/deny lists (synchronous, from cached tab state). */
  targetOf(runKey: string, input: Record<string, unknown>): { url?: string; origin?: string; /** Every distinct URL a batch touches. */ urls?: string[]; /** The call touches a tab the user opened (and may be signed in to). */ userTab?: boolean };
  /** Allow/deny verdict from Settings > Browser > Agent access. */
  checkDomain(url: string): { allowed: boolean; reason?: string };
  readElement(id: string): Promise<BrowserElementPayload | undefined>;
  /** Releases what a finished run owns (agent tabs persist until closed; this drops run-scoped state only). */
  endRun(runKey: string): void;
  /** Settings page RPC (get/set settings, cookies, proxy test...). */
  settings(op: string, args: unknown): Promise<unknown>;
}

export interface BrowserResult {
  output: string;
  /** Screenshots go to the model; `shots` are the small transcript thumbnails. */
  image?: { mime: string; base64: string };
  failed?: boolean;
}
