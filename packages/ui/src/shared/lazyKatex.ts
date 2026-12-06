/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Entry of the on-demand KaTeX bundle (lazy-katex.js + lazy-katex.css, fonts inlined in the CSS). Global name
// `__ocKatex`; markdownRich.ts injects both the first time math is typeset.
import katex from "katex";
import "./katex.css";
export default katex;
