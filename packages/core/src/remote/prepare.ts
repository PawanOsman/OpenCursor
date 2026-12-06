/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { isRemoteRef, parseRemoteRef } from "./ref";
import { getRemoteRuntime } from "./runtime";

/** Connects to the host of a remote workspace ref (prompting in-window if needed) before a run starts. No-op for local roots. */
export async function prepareRemoteWorkspace(root: string | null | undefined): Promise<void> {
	if (!root || !isRemoteRef(root)) return;
	const rt = getRemoteRuntime();
	if (!rt) throw new Error("Remote SSH workspaces are available in OpenCursor Desktop only.");
	const { hostId } = parseRemoteRef(root)!;
	await rt.ensureConnected(rt.connection(hostId));
}
