/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";

/**
 * A callback whose identity never changes and that always runs the latest version it was given.
 * For handlers passed to memoised children: an inline handler would make them render again every time.
 */
export function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const latest = React.useRef(callback);
  latest.current = callback;
  return React.useCallback((...args: Args) => latest.current(...args), []);
}
