/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Kinds of drags that start inside the app. The composer treats every other drag as a file / text drop; an in-app reorder
// drag (sidebar groups, pinned chats) must pass it untouched.

/** Custom type of the sidebar reorder drags, so file drops and foreign drags never light up a drop target. */
export const REORDER_MIME = "application/x-opencursor-reorder";

/** The drag is one of our own reorder drags (the type list is readable during dragover, the payload is not). */
export function isReorderDrag(event: { dataTransfer?: { types?: ArrayLike<string> | readonly string[] } | null }): boolean {
  const types = event.dataTransfer?.types;
  return !!types && Array.prototype.includes.call(types, REORDER_MIME);
}
