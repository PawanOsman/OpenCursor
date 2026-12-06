/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Whether the agent's final message waits for the user: its last line is a question. A question inside a code block does not count. */
export function replyNeeded(text: string): boolean {
  if (!text || /```\s*$/.test(text.trimEnd())) return false;
  const lastLine = text.replace(/```[\s\S]*?```/g, "").trimEnd().split("\n").filter(line => line.trim()).pop() ?? "";
  return /[?？]["'”’)\]*_\s]*$/.test(lastLine.trim());
}
