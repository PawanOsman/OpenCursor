/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** A commit id as produced by the commit picker. Anything else is refused before it reaches git. */
export function isCommitSha(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{7,64}$/i.test(value);
}

/**
 * Prefix for every git invocation OpenCursor makes on its own: nothing the repository configures may execute
 * (fsmonitor, hooks, external diff, ssh/gpg/credential programs).
 */
export const GIT_SAFE_ARGS: readonly string[] = [
	"-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=/dev/null",
	"-c", "diff.external=", "-c", "core.pager=cat", "-c", "core.sshCommand=", "-c", "core.editor=true",
	"-c", "log.showSignature=false", "-c", "gpg.program=", "-c", "credential.helper=",
	"-c", "protocol.ext.allow=never", "--no-optional-locks",
];
export const GIT_SAFE_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1" } as const;
