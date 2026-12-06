/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** POSIX single-quote a string so it is one literal word in any sh. NUL is rejected. */
export function shq(value: string): string {
	if (value.includes("\0")) throw new Error("NUL is not allowed in remote commands or paths");
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Wrap a script so the remote login shell (bash, zsh, fish, csh...) always hands it to POSIX sh. */
export function viaSh(script: string): string {
	return `sh -c ${shq(script)}`;
}
