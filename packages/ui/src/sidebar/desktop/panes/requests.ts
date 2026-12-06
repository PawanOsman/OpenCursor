/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The dock keeps the last open request of a pane after the pane unmounts, so a remounted pane must not
// act on it twice. The nonces already acted on are therefore remembered per request kind, outside the components.
import type { PaneOpenArg, PaneOpenRequest } from "../types";

const handled = new Map<PaneOpenArg["kind"], number>();

/** True when `request` is of `kind` and has not been claimed yet. */
export function isFreshRequest(kind: PaneOpenArg["kind"], request: PaneOpenRequest | undefined): request is PaneOpenRequest {
  return !!request && request.arg.kind === kind && request.nonce > (handled.get(kind) ?? 0);
}

/** Marks the request as acted on; returns false when it was already (or is not of `kind`). */
export function claimRequest(kind: PaneOpenArg["kind"], request: PaneOpenRequest | undefined): request is PaneOpenRequest {
  if (!isFreshRequest(kind, request)) return false;
  handled.set(kind, request.nonce);
  return true;
}

/** Forgets every claim (tests). */
export function resetRequests(): void { handled.clear(); }
