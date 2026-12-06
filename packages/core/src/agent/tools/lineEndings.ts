/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Line-ending and BOM handling shared by the edit tools. Read hides \r, so edits must restore it. */
export interface TextFormat { bom: boolean; eol: "\n" | "\r\n"; mixed: boolean }

export function detectFormat(text: string): TextFormat {
  const bom = text.charCodeAt(0) === 0xfeff;
  let crlf = 0, lf = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    if (text.charCodeAt(i - 1) === 13) crlf++; else lf++;
  }
  return { bom, eol: crlf > lf ? "\r\n" : "\n", mixed: crlf > 0 && lf > 0 };
}

/** Text without BOM and with every CRLF turned into LF. */
export function toLF(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, "\n");
}

/** Re-apply the original file's BOM and dominant line ending to LF-normalised text. */
export function applyFormat(lf: string, format: TextFormat): string {
  const body = format.eol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
  return format.bom ? "﻿" + body : body;
}
