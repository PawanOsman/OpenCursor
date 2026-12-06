/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Per-chat bookkeeping of the Computer tool: action counters and rate window, remembered consent, the
// active screenshot view and the host's control handle. Keyed by ComputerRunOptions.runKey (the
// conversation id). Consent lives as long as the chat (until forgetComputerRun); counters, the control
// handle and the view end with each agent run (endComputerRun).
import type { ComputerHost, ComputerUseConfig, ComputerView, Disposable } from "./types";
import { isUnlimited } from "./limits";

export interface ComputerRunState {
  runKey: string;
  /** Actions executed since the current run started. */
  actions: number;
  /** Timestamps (ms) of recent actions for the per-minute window. */
  stamps: number[];
  sessionConsent: boolean;
  consentedApps: Set<string>;
  /** Latest "view" screenshot: the coordinate space the model is using. */
  view?: ComputerView;
  /** The active view is a region of a display, not a whole display. */
  regionView: boolean;
  /** The model has been shown a real screenshot of the active coordinate space (an implicit view created for blind coordinates is not "seen"). */
  viewSeen?: boolean;
  /** Change signature of the last capture, per display-set key (auto screenshot "on-change"). */
  lastSignature: Map<string, string>;
  /** One-line description of the shared displays for the system prompt (set by the loop). */
  displaysText?: string;
  handle?: Disposable & { activity(label: string): void };
  stopListener?: Disposable;
  host?: ComputerHost;
  /** Cached host.status() (avoid a driver round trip on every action). */
  status?: { at: number; value: Awaited<ReturnType<ComputerHost["status"]>> };
  emergencyStopped?: string;
  /** The user approved a screenshot at its "ask" card during this run, so automatic follow-up captures may follow. */
  screenshotGranted?: boolean;
  /** Aborts the action in flight (emergency stop). */
  abort?: AbortController;
  /** When this run last sent input or opened an app (epoch ms); a UAC Yes is auto-answerable only shortly after it. */
  lastInputAt?: number;
  /** Automatic UAC Yes answers given in this run. */
  uacAutoYes: number;
  /** UAC prompt instances already answered in this run. */
  uacAnswered: Set<string>;
}

const MAX_CHATS = 100;
const runs = new Map<string, ComputerRunState>();

export function getComputerRun(runKey: string): ComputerRunState {
  let state = runs.get(runKey);
  if (state) { runs.delete(runKey); runs.set(runKey, state); return state; }
  state = { runKey, actions: 0, stamps: [], sessionConsent: false, consentedApps: new Set(), regionView: false, lastSignature: new Map(), uacAutoYes: 0, uacAnswered: new Set() };
  runs.set(runKey, state);
  // Bounded memory: forget the least recently used chats (their consent is simply asked again).
  while (runs.size > MAX_CHATS) {
    const oldest = runs.keys().next().value as string | undefined;
    if (oldest === undefined || oldest === runKey) break;
    endComputerRun(oldest);
    runs.delete(oldest);
  }
  return state;
}

export function peekComputerRun(runKey: string): ComputerRunState | undefined {
  return runs.get(runKey);
}

/** Ends control of the computer for this run: resets counters and the view, releases the host handle. Consent stays. */
export function endComputerRun(runKey: string): void {
  const state = runs.get(runKey);
  if (!state) return;
  try { state.stopListener?.dispose(); } catch { /* ignore */ }
  try { state.handle?.dispose(); } catch { /* ignore */ }
  state.stopListener = undefined;
  state.handle = undefined;
  state.host = undefined;
  state.view = undefined;
  state.regionView = false;
  state.viewSeen = false;
  state.lastSignature.clear();
  state.actions = 0;
  state.status = undefined;
  state.emergencyStopped = undefined;
  state.screenshotGranted = false;
  state.abort = undefined;
  state.lastInputAt = undefined;
  state.uacAutoYes = 0;
  state.uacAnswered.clear();
}

/** Forgets everything, including remembered consent (chat deleted / cleared). */
export function forgetComputerRun(runKey: string): void {
  endComputerRun(runKey);
  runs.delete(runKey);
}

export const WINDOW_MS = 60_000;

/** Returns an `error: ...` message when the next action would exceed a configured limit. Does not count it. */
export function checkLimits(state: ComputerRunState, settings: Pick<ComputerUseConfig, "maxActionsPerRun" | "maxActionsPerMinute">, now = Date.now()): string | undefined {
  if (!isUnlimited(settings.maxActionsPerRun) && state.actions >= settings.maxActionsPerRun) {
    return `error: action limit reached (${settings.maxActionsPerRun}/run); stop and ask the user whether to continue`;
  }
  state.stamps = state.stamps.filter(t => now - t < WINDOW_MS);
  if (!isUnlimited(settings.maxActionsPerMinute) && state.stamps.length >= settings.maxActionsPerMinute) {
    const wait = Math.max(1, Math.ceil((WINDOW_MS - (now - state.stamps[0])) / 1000));
    return `error: rate limit reached (${settings.maxActionsPerMinute}/minute); try again in about ${wait}s or work in larger steps`;
  }
  return undefined;
}

export function recordAction(state: ComputerRunState, now = Date.now()): void {
  state.actions++;
  state.stamps.push(now);
}

/** Test helper. */
export function resetComputerRuns(): void {
  for (const key of [...runs.keys()]) forgetComputerRun(key);
}
