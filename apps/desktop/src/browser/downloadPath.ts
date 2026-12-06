/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** A safe save path that does not exist yet: strips illegal characters, Windows reserved names and trailing dots/spaces, then adds " (n)" on a clash. */
export function uniqueDownloadPath(dir: string, rawName: string, exists: (p: string) => boolean = fs.existsSync): string {
  let name = path.basename(rawName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (!name || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = `download${name.includes(".") ? name.slice(name.indexOf(".")) : ""}`;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let n = 1; exists(candidate) && n < 10_000; n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}
