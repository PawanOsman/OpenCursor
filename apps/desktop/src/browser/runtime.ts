/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Late-bound hooks between browserApi.ts (the native views) and the browser/** modules (policy, dispatchers, agent host).
// browserApi.ts only knows this tiny interface, so there is no import cycle and the pane works with no hooks installed.
import type { Session, WebContents } from "electron";

export interface ViewSummary { viewId: string; origin: "user" | "agent"; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; favicon?: string; profile: string }

export interface BrowserRuntimeHooks {
  /** Installs permission/webRequest/download/certificate handlers on a browser partition (once per session). */
  configureSession?(ses: Session, partition: string): void;
  /** Return a reason to block a main-frame navigation of this view. */
  navigationGuard?(viewId: string, url: string, isMainFrame: boolean): string | undefined;
  popupPolicy?(openerUrl: string): "block" | "userGesture" | "allow";
  viewCreated?(viewId: string, wc: WebContents, ses: Session): void;
  viewDestroyed?(viewId: string): void;
  devtoolsAllowed?(): boolean;
  /** Persisted storage by default? (Settings > Browser > Privacy). */
  defaultPersist?(): boolean;
  /** Where JS dialogs go while the agent drives the tab: return true when the agent consumed the dialog. */
  agentDialog?(viewId: string, params: unknown): boolean;
}

export const hooks: BrowserRuntimeHooks = {};

/** Late-bound element storage / tab hooks (set by browser/host.ts). */
export interface BrowserElementHooks {
  saveElement?(payload: import("@opencursor/core/agent/browser/types").BrowserElementPayload): Promise<void>;
  readElement?(id: string): Promise<import("@opencursor/core/agent/browser/types").BrowserElementPayload | undefined>;
  setTabUserAgent?(viewId: string, userAgent: string | null): void;
  takeOver?(viewId: string): void;
  prefs?(): { searchTemplate: string; startPage: string; newTabPage: "blank" | "startPage" | "servers"; openLinks: "newTab" | "sameTab" };
}
export const elementHooks: BrowserElementHooks = {};
