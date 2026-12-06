/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Shared by the shipped host bundle and isolated feature smoke tests.
exports.hostBuildOptions = {
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: ['node20.18'],
  alias: { '@opencursor/host': 'vscode' },
  external: ['vscode', '@huggingface/transformers', '@huggingface/hub', 'onnxruntime-node', 'sharp', 'pdf-parse', '@lydell/node-pty', 'playwright-core'],
};

const path = require('node:path');

/**
 * Mermaid and KaTeX are large and only needed once a message contains a diagram or math, so the webviews do not bundle them:
 * each is built as its own IIFE next to the main bundle and injected on demand (packages/ui/src/shared/markdownRich.ts).
 * KaTeX's stylesheet (with its fonts inlined) ships with it as lazy-katex.css.
 */
exports.LAZY_VENDOR_DEFINE = { __OC_LAZY_VENDOR__: 'true' };
exports.lazyVendorBuilds = [
  { entryPoints: { 'lazy-mermaid': path.resolve(__dirname, '../../packages/ui/src/shared/lazyMermaid.ts') }, globalName: '__ocMermaid' },
  { entryPoints: { 'lazy-katex': path.resolve(__dirname, '../../packages/ui/src/shared/lazyKatex.ts') }, globalName: '__ocKatex' },
];
