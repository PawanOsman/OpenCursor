/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// No tool is withheld just because no working folder is open: the agent keeps every
// ability (file, search, terminal, language and the rest) and the model drives them
// with absolute paths or another folder it chooses. The only gates that still apply
// are the user's own settings (Agent behaviour denials, enableFileReading,
// enableTerminalSuggestions) and true environment limits (e.g. no language server in
// the desktop app), which live elsewhere — not here.

export const NO_FOLDER_UNAVAILABLE_TOOLS: readonly string[] = [];

/** One sentence appended to the run instructions so the model works with absolute paths instead of assuming a project root. */
export const NO_FOLDER_INSTRUCTIONS =
	"No working folder is open, so there is no project root to resolve relative paths against. Every tool is still available: use absolute paths (or open/choose a folder) with the file, search and terminal tools. A relative path resolves against an empty scratch folder until a folder is open.";

/** Merge the no-folder tool list into an existing unavailable list without duplicates. */
export function withNoFolderTools(base: readonly string[], hasFolder: boolean): string[] {
	return hasFolder ? [...base] : [...new Set([...base, ...NO_FOLDER_UNAVAILABLE_TOOLS])];
}
