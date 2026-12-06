/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Entry of the desktop-only UI. apps/desktop/src/renderer.tsx passes `desktopUi` to
// <App desktop={{ ui }}>, so the VS Code webview bundle never contains any of this.
import { DesktopLayout } from "../components/DesktopLayout";
import { EnvPills } from "./shell/EnvPills";
import type { DesktopUi } from "./types";

export const desktopUi: DesktopUi = { Layout: DesktopLayout, EnvPills };
export type { DesktopEnvironment, DesktopLayoutProps, DesktopUi, EnvPillsProps } from "./types";
