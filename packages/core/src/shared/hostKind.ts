/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as vscode from "@opencursor/host";

/**
 * Whether this code runs inside the OpenCursor desktop app rather than the VS Code extension. The desktop host says so with an
 * explicit `env.desktop` flag; the app's display name is never consulted, so it can be renamed freely.
 */
export function isDesktopHost(): boolean {
  return (vscode.env as { desktop?: boolean }).desktop === true;
}
