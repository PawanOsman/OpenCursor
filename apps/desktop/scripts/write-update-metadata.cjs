/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Writes the `desktop` section of metadata.json at the repository root, the file the desktop app downloads to learn whether
// a newer version exists. Any other section in the file is kept as it is.
// Run it after the release files are built (release/dist-all, see README) and commit the result with the release:
//   node scripts/write-update-metadata.cjs [--dir release/dist-all] [--date 2026-12-06]
// The app reads the copy on the main branch, so publish the release first and push metadata.json second.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const dir = path.resolve(root, arg('dir', 'release/dist-all'));
const date = arg('date', new Date().toISOString().slice(0, 10));
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const releases = 'https://github.com/PawanOsman/OpenCursor/releases';

const sums = new Map();
const sumsFile = path.join(dir, 'SHA256SUMS.txt');
if (!fs.existsSync(sumsFile)) throw new Error(`Missing ${sumsFile}. Build the release files first.`);
for (const line of fs.readFileSync(sumsFile, 'utf8').split(/\r?\n/)) {
  const match = /^([0-9a-f]{64}) [ *]?(.+)$/i.exec(line.trim());
  if (match) sums.set(match[2], match[1].toLowerCase());
}

function download(file) {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) throw new Error(`Missing release file ${file} in ${dir}`);
  const sha256 = sums.get(file);
  if (!sha256) throw new Error(`${file} is not listed in SHA256SUMS.txt`);
  return { file, url: `${releases}/download/${version}/${file}`, sha256, size: fs.statSync(full).size };
}

// installer: the file the banner's Download button opens (the portable build is offered to portable installs).
const metadata = {
  version,
  releasedAt: date,
  notesUrl: `${releases}/tag/${version}`,
  downloads: {
    'win32-x64': { installer: download(`OpenCursor-${version}-Setup.exe`), portable: download(`OpenCursor-${version}-portable.exe`) },
    'linux-x64': { installer: download(`OpenCursor-${version}-linux-x86_64.AppImage`) },
    'linux-arm64': { installer: download(`OpenCursor-${version}-linux-arm64.AppImage`) },
  },
};
const target = path.resolve(root, '../../metadata.json');
let file = {};
try { file = JSON.parse(fs.readFileSync(target, 'utf8')); } catch { /* new file */ }
fs.writeFileSync(target, JSON.stringify({ ...file, desktop: metadata }, null, 2) + '\n');
console.log(`Wrote ${path.relative(process.cwd(), target)} for ${version}`);
