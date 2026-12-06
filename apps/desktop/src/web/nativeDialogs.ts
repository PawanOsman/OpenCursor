/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// OS dialogs (open/save pickers) appear on this computer's screen. While the app is used from a browser nobody may be there to
// answer them, so they resolve as cancelled instead; main.ts sets the check once the view router exists.
let available: () => boolean = () => true;
let notify: (what: string) => void = () => undefined;

export function configureNativeDialogs(check: () => boolean, onBlocked: (what: string) => void = () => undefined): void {
  available = check;
  notify = onBlocked;
}

/** False while a browser has the app: callers treat the dialog as cancelled. */
export function nativeDialogAllowed(what: string): boolean {
  if (available()) return true;
  notify(what);
  return false;
}
