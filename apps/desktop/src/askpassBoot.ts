/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Imported for its side effect as the FIRST import of main.ts, so it runs before every other module of the bundle.
// When ssh started this executable to ask for a password (--opencursor-askpass, see askpassHelper.ts), answer and exit here:
// the process never becomes an app instance (no data folder, no single-instance lock, no window, no service). process.exit does
// not return, so nothing after this line runs in that case. A normal start falls straight through.
// Keep this file free of imports other than askpassHelper.ts.

import { askpassRequested, runAskpassHelper } from "./askpassHelper";

if (askpassRequested(process.argv)) {
  let code = 1;
  try { code = runAskpassHelper({ env: process.env }); } catch { /* exit 1 */ }
  process.exit(code);
}
