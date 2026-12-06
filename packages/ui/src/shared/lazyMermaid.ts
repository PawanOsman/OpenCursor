/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Entry of the on-demand Mermaid bundle (lazy-mermaid.js). The webview builds it as its own IIFE with the
// global name `__ocMermaid`; markdownRich.ts injects it the first time a diagram is drawn.
import mermaid from "mermaid";
export default mermaid;
