/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Views, display scope and smart waiting for the Computer tool: implicit views for models that act before taking a screenshot,
// the shared-display set, change signatures (automatic screenshot "on-change") and `wait` with `until`.
import { protectedApps } from "../computer/policy";
import { resolveSharedDisplays } from "../computer/displayScope";
import type { ComputerRunState } from "../computer/runState";
import type { ComputerCaptureRequest, ComputerHost, ComputerUseConfig, ComputerView } from "../computer/types";
import { ComputerError } from "../computer/types";

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (ms <= 0 || signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The parts of a capture request every capture of this tool shares. */
export function baseRequest(settings: ComputerUseConfig): Pick<ComputerCaptureRequest, "maxEdge" | "quality" | "mask" | "scope"> {
  return {
    maxEdge: settings.maxEdge,
    quality: settings.quality,
    mask: protectedApps(settings),
    scope: { scope: settings.displayScope, displays: settings.displays },
  };
}

/** Identity of the pixels a signature describes (same display set / region = comparable). */
export function sigKey(view: ComputerView | undefined): string {
  if (!view) return "default";
  return `${view.displayIds?.join("+") ?? view.displayId}:${view.origin.x},${view.origin.y},${view.physical.width}x${view.physical.height}`;
}

/** How to re-capture the area the model is currently looking at (same display / region / multi-display set). */
export function sameViewRequest(state: ComputerRunState): { display?: string; region?: [number, number, number, number]; viewId?: string } {
  const view = state.view;
  if (!view) return {};
  if (state.regionView) return { region: [0, 0, view.image.width, view.image.height], viewId: view.viewId };
  if (view.displayIds && view.displayIds.length > 1) return {};
  return { display: view.displayId };
}

/**
 * The model acts on coordinates before it has a screenshot: open an implicit view of the current display scope WITHOUT encoding an image.
 * It is the coordinate space a real screenshot would have, so later screenshots stay consistent with it.
 */
export async function ensureView(host: ComputerHost, settings: ComputerUseConfig, state: ComputerRunState, signal: AbortSignal): Promise<ComputerView> {
  if (state.view) return state.view;
  const capture = await host.capture({ ...baseRequest(settings), purpose: "view", viewOnly: true, thumbnail: false }, signal);
  if (!capture.view) throw new ComputerError("DRIVER", "error: the host could not open a view of the screen");
  state.view = capture.view;
  state.regionView = false;
  state.viewSeen = false;
  return capture.view;
}

export interface SharedDisplayInfo { ids: string[]; text: string }

/** Which displays the agent may see now, as ids and as one prompt line. Never throws. */
export async function sharedDisplays(host: ComputerHost, settings: ComputerUseConfig): Promise<SharedDisplayInfo> {
  try {
    const all = await host.displays();
    const { shared } = resolveSharedDisplays(all, settings);
    const parts = shared.map(d => `${d.index}${d.primary ? " (primary)" : ""} ${d.bounds.width}x${d.bounds.height}${d.scaleFactor !== 1 ? ` @${Math.round(d.scaleFactor * 100)}%` : ""} at ${d.bounds.x},${d.bounds.y}`);
    return { ids: shared.map(d => d.id), text: parts.length ? `${shared.length} display${shared.length === 1 ? "" : "s"} shared with you: ${parts.join("; ")}` : "" };
  } catch { return { ids: [], text: "" }; }
}

/**
 * wait with `until`: poll cheap change signatures. "change" returns when the screen differs from the start; "stable" when two
 * probes 150 ms apart are equal (loading finished). Always bounded by `timeoutMs`.
 */
export async function waitForScreen(
  host: ComputerHost, settings: ComputerUseConfig, state: ComputerRunState, signal: AbortSignal,
  until: "change" | "stable", timeoutMs: number, activity: () => void,
): Promise<string> {
  const startedAt = Date.now();
  const probe = async (): Promise<string | undefined> => {
    const target = sameViewRequest(state);
    const capture = await host.capture({ ...baseRequest(settings), ...target, purpose: "probe", thumbnail: false }, signal);
    return capture.signature;
  };
  let last = await probe();
  if (last === undefined) { await sleep(Math.min(timeoutMs, 500), signal); return `Waited ${Date.now() - startedAt} ms (this host cannot detect screen changes).`; }
  let stableSince = Date.now();
  let lastActivity = Date.now();
  for (;;) {
    const elapsed = Date.now() - startedAt;
    if (signal.aborted) throw new ComputerError("STOPPED", "stopped");
    if (elapsed >= timeoutMs) return `Waited ${elapsed} ms; the screen ${until === "change" ? "did not change" : "was still changing"}.`;
    await sleep(Math.min(until === "change" ? 60 : 75, timeoutMs - elapsed), signal);
    const next = await probe();
    if (Date.now() - lastActivity > 4000) { activity(); lastActivity = Date.now(); }
    if (until === "change") {
      if (next !== last) return `Screen changed after ${Date.now() - startedAt} ms.`;
    } else if (next === last) {
      if (Date.now() - stableSince >= 150) return `Screen stable after ${Date.now() - startedAt} ms.`;
    } else { last = next; stableSince = Date.now(); }
  }
}
