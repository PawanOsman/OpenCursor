/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// What a pane header needs from the dock for its Move / Reset menu. PaneHeaderProps
// stays small; the dock provides this context to every pane it renders. Without a
// provider (tests, previews) the header simply has no layout menu.
import * as React from "react";
import type { DockPosition } from "../types";

export interface DockContextValue {
  position: DockPosition;
  setPosition(position: DockPosition): void;
  resetLayout(): void;
}

export const DockContext = React.createContext<DockContextValue | null>(null);
export const useDockContext = () => React.useContext(DockContext);
