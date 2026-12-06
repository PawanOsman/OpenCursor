/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// State of the main Settings "Save" button: idle -> saving -> saved (then the dialog closes) or error (stays open).
export type SavePhase = "idle" | "saving" | "saved" | "error";
export interface SaveState { phase: SavePhase; error?: string }
export type SaveAction = { type: "start" } | { type: "success" } | { type: "failure"; error?: string } | { type: "reset" };

/** How long "Saved" stays visible before the settings dialog closes, and how long a save may take before it counts as failed. */
export const SAVED_LINGER_MS = 700;
export const SAVE_TIMEOUT_MS = 20_000;

export const INITIAL_SAVE_STATE: SaveState = { phase: "idle" };

export function saveReducer(state: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case "start": return state.phase === "saving" || state.phase === "saved" ? state : { phase: "saving" };
    // A reply that arrives after the timeout still means the settings were persisted, so accept it from the error phase too.
    case "success": return state.phase === "saving" || state.phase === "error" ? { phase: "saved" } : state;
    case "failure": return state.phase === "saving" ? { phase: "error", error: action.error || "Could not save settings." } : state;
    case "reset": return INITIAL_SAVE_STATE;
  }
}

export function saveLabel(state: SaveState): string {
  return state.phase === "saving" ? "Saving…" : state.phase === "saved" ? "Saved" : state.phase === "error" ? "Retry save" : "Save";
}
