/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type * as React from "react";

/**
 * onKeyDown handler that makes a non-button element with role="button" activate on Enter or Space,
 * like a native button. Ignores keys that bubble up from interactive children.
 */
export function activateOnKey(action: (event: React.KeyboardEvent<HTMLElement>) => void) {
  return (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    action(event);
  };
}
