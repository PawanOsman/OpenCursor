/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Entry of the on-demand terminal bundle (lazy-xterm.js beside renderer.js). The desktop build makes it its own IIFE with the
// global name `__ocXterm`; xtermLoader.ts injects it the first time a terminal is shown. Nothing else may import this file
// statically, or xterm.js is back in the page's start-up script.
export { Terminal } from "@xterm/xterm";
export { FitAddon } from "@xterm/addon-fit";
