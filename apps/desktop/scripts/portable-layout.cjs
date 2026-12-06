/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Post-step for `package:portable`: turns electron-builder's unpacked output into a named, zipped portable folder.
// Usage: node scripts/portable-layout.cjs
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const { version } = require('../package.json');
const outDir = path.join(root, 'release', 'portable');
const unpacked = path.join(outDir, 'win-unpacked');
const name = `OpenCursor-${version}-win-x64-portable`;
const target = path.join(outDir, name);

if (!fs.existsSync(unpacked) && fs.existsSync(path.join(target, 'portable.flag'))) {
  // Already laid out by a previous run: only refresh the zip.
}
else if (!fs.existsSync(path.join(unpacked, 'portable.flag'))) {
  console.error(`Missing ${path.join(unpacked, 'portable.flag')}; run \`pnpm run package:portable\` instead of calling this directly.`);
  process.exit(1);
}
if (fs.existsSync(path.join(fs.existsSync(unpacked) ? unpacked : target, 'data'))) {
  console.error('Refusing to package: the unpacked folder contains a data directory (a previous run wrote user data into it).');
  process.exit(1);
}
if (fs.existsSync(unpacked)) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(unpacked, target);
}
const zip = `${target}.zip`;
fs.rmSync(zip, { force: true });
// Use the Windows bsdtar explicitly: a GNU tar earlier on PATH (Git Bash) cannot write zip archives.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-a', '-cf', zip, '-C', target, '.'], { stdio: 'inherit' });
console.log(`Portable folder: ${target}`);
console.log(`Portable zip:    ${zip}`);
