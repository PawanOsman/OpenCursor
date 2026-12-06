/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { getRemoteRuntime } from "@opencursor/core/remote/runtime";
import { isHostHomeRef, isRemoteRef, parseRemoteRef } from "@opencursor/core/remote/ref";
import { fail } from "../guard";
import { toDesktopError } from "./errors";

/** Checks that a ref names a known host; returns it unchanged. Used before a remote workspace is opened or queried. */
export function assertKnownRemoteRef(ref: unknown): string {
  if (typeof ref !== "string" || !isRemoteRef(ref)) return fail("BAD_ROOT", "Not a remote workspace");
  const rt = getRemoteRuntime();
  const parsed = parseRemoteRef(ref)!;
  if (!rt || !rt.targetFor(parsed.hostId)) return fail("NOT_FOUND", "That SSH host is no longer configured");
  return ref;
}

/** Connect (prompting in-window as needed) before a remote workspace opens. */
export async function connectRemoteWorkspace(ref: string): Promise<void> {
  const rt = getRemoteRuntime();
  const parsed = parseRemoteRef(ref);
  if (!rt || !parsed) return fail("BAD_ROOT", "Not a remote workspace");
  try { await rt.ensureConnected(rt.connection(parsed.hostId)); }
  catch (e) { throw toDesktopError(e); }
  // A host with no folder chosen is not a folder worth remembering.
  if (!isHostHomeRef(ref)) rt.recordRecent(ref);
}
