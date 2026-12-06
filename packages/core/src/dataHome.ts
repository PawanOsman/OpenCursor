/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as os from "node:os";
import * as path from "node:path";

/**
 * Root of the per-user OpenCursor files that live outside any VS Code or Electron storage
 * (plugins, lazily installed runtime packages, user skills). The desktop app sets OPENCURSOR_HOME
 * in portable or custom data-folder mode so these follow the portable data folder. When it is
 * unset (VS Code extension, installed desktop app) the location is the unchanged ~/.opencursor.
 * The override is honoured in every mode on purpose, so a user-set OPENCURSOR_HOME relocates these files too.
 */
export function opencursorHome(): string {
  const override = process.env.OPENCURSOR_HOME;
  if (override && !override.includes("\0") && path.isAbsolute(override)) return path.normalize(override);
  return path.join(os.homedir(), ".opencursor");
}

/**
 * Canonical directory for user-level skills and rules ("user content"): `<dir>/skills/<slug>/SKILL.md` and
 * `<dir>/rules/<slug>.md`. The desktop app points OPENCURSOR_CONTENT_DIR at `<dataRoot>/content` (installed and
 * smoke runs); in portable or custom data-folder mode it is unset and the content lives in OPENCURSOR_HOME
 * (`<dataRoot>/home`). The VS Code extension keeps the unchanged ~/.opencursor.
 */
export function userContentDir(): string {
  const override = process.env.OPENCURSOR_CONTENT_DIR;
  if (override && !override.includes("\0") && path.isAbsolute(override)) return path.normalize(override);
  return opencursorHome();
}
