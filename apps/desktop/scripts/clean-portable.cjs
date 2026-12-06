/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Removes stale electron-builder leftovers in release/portable before a portable build, so a previous dist:portable
// (win-unpacked) can never be re-zipped by package:portable. Finished folders, zips and exes are kept.
const fs = require('node:fs');
const path = require('node:path');

const outDir = path.resolve(__dirname, '..', 'release', 'portable');
for (const name of ['win-unpacked', 'builder-debug.yml', 'builder-effective-config.yaml']) {
  fs.rmSync(path.join(outDir, name), { recursive: true, force: true });
}
