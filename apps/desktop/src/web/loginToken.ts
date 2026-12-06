/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** The token from what was pasted into the sign-in field: the token itself, or a whole sign-in link (…/#token=…). */
export function tokenFromInput(value: string): string {
  const text = value.trim();
  const hash = text.indexOf("#");
  if (hash < 0) return text;
  return new URLSearchParams(text.slice(hash + 1)).get("token")?.trim() || text;
}
