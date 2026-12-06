/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { formatRemoteRef } from "./ref";
import type { RemoteScope } from "./types";

const scopes = new AsyncLocalStorage<RemoteScope | null>();

export function withRemoteScope<T>(scope: RemoteScope | null, work: () => T): T {
	return scopes.run(scope, work);
}
/** The active remote workspace, or undefined for ordinary local work. */
export function currentRemote(): RemoteScope | undefined {
	return scopes.getStore() ?? undefined;
}
/** The `ssh://` workspace reference of the active remote scope (pass it to `withWorkspaceRoot` to re-enter the scope), else undefined. */
export function remoteScopeRef(): string | undefined {
	const r = scopes.getStore();
	return r ? formatRemoteRef(r.hostId, r.root) : undefined;
}
/** Single-line guard for tools that rely on local indexes / language servers. */
export function remoteUnsupported(toolName: string): string | undefined {
	const r = currentRemote();
	return r ? `error: ${toolName} is not available for remote workspaces (${r.label}); use Grep/Rg/Read instead.` : undefined;
}
