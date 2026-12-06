/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { currentRemote } from "./scope";

/** System-prompt paragraph for a remote (SSH) run: which tools act on the host and which stay local. Empty for local runs. */
export function remoteEnvironmentNote(): string {
	const r = currentRemote();
	if (!r) return "";
	return `\n\n<remote_workspace>\nThe workspace is on the remote SSH host ${r.label}, folder ${r.root} (POSIX paths; the host's own shell and tools). File, search, shell and git tools (Read, ListDir, Glob, Grep, Rg, Write, StrReplace, Delete, Shell...) operate on that host. Browser and Computer tools, when available, operate on the user's local machine, not the host. Semantic search, language-server, lint, rename and worktree tools are unavailable for remote workspaces; use Grep, Rg and Read instead. The connection can drop: if a tool reports an SSH connection error, retry after a moment; writes that already completed are not rolled back.\n</remote_workspace>`;
}
