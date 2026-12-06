#!/usr/bin/env node
/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Copies the app-level data of an installed OpenCursor Desktop into a portable data folder.
// Copy only: the source is never modified, moved or deleted. Run it while OpenCursor Desktop is closed.
//
//   node scripts/import-appdata.cjs <destDataDir> [--from <dir>] [--merge-missing] [--skip-models]
//        [--with-workspace] [--with-browser]
//
// Chromium's "Local State" is copied with secrets.json because the provider keys are encrypted with a key
// stored in it. Encrypted keys still only decrypt for the same Windows user on the same PC.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LARGE = ['models', 'llamacpp-models'];
const BROWSER = ['Partitions', 'Local Storage', 'Session Storage', 'IndexedDB', 'Network'];

function defaultSource(env = process.env, platform = process.platform) {
  const name = 'OpenCursor Desktop';
  if (platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), name);
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', name);
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), name);
}

/** Entries of the source root to copy, as { name, kind } using an allow-list (everything else is cache or runtime state). */
function planCopy(entries, options = {}) {
  const allowed = new Set(['global-state.json', 'secrets.json', 'Local State', 'configuration.json', 'recent-folders.json',
    'workspaces', 'mutations', 'agent', 'computer', 'runtime-deps-v2', 'worktrees', ...LARGE]);
  if (options.withWorkspace) allowed.add('workspace.json');
  if (options.withBrowser) for (const name of BROWSER) allowed.add(name);
  if (options.skipModels) for (const name of LARGE) allowed.delete(name);
  return entries.filter(name => allowed.has(name) || /^index-.*\.(json|vec)$/.test(name) || /^docs-.*\.json$/.test(name));
}

function lockedBy(source) {
  // Chromium holds "lockfile" open while the app runs; on Windows opening it for append fails with EBUSY/EPERM.
  const lock = path.join(source, 'lockfile');
  if (!fs.existsSync(lock)) return false;
  try { fs.closeSync(fs.openSync(lock, 'r+')); return false; } catch { return true; }
}

function importAppData(source, dest, options = {}) {
  source = path.resolve(source); dest = path.resolve(dest);
  if (!fs.existsSync(source)) throw new Error(`Source folder not found: ${source}`);
  if (source === dest || dest.startsWith(source + path.sep) || source.startsWith(dest + path.sep)) throw new Error('Source and destination must be separate folders.');
  if (lockedBy(source)) throw new Error('OpenCursor Desktop appears to be running. Close it first.');
  if (fs.existsSync(dest) && fs.readdirSync(dest).length && !options.mergeMissing) throw new Error(`Destination is not empty: ${dest} (use --merge-missing to only add missing files).`);
  fs.mkdirSync(dest, { recursive: true });
  const copied = [];
  for (const name of planCopy(fs.readdirSync(source), options)) {
    fs.cpSync(path.join(source, name), path.join(dest, name), { recursive: true, force: false, errorOnExist: false });
    copied.push(name);
  }
  return copied;
}

function parseArgs(argv) {
  const options = {}; const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from') options.from = argv[++i];
    else if (arg === '--merge-missing') options.mergeMissing = true;
    else if (arg === '--skip-models') options.skipModels = true;
    else if (arg === '--with-workspace') options.withWorkspace = true;
    else if (arg === '--with-browser') options.withBrowser = true;
    else positional.push(arg);
  }
  return { options, dest: positional[0] };
}

module.exports = { defaultSource, planCopy, importAppData, parseArgs };

if (require.main === module) {
  const { options, dest } = parseArgs(process.argv.slice(2));
  if (!dest) { console.error('Usage: node scripts/import-appdata.cjs <destDataDir> [--from <dir>] [--merge-missing] [--skip-models] [--with-workspace] [--with-browser]'); process.exit(2); }
  try {
    const copied = importAppData(options.from || defaultSource(), dest, options);
    console.log(`Copied ${copied.length} item(s) into ${path.resolve(dest)}: ${copied.join(', ')}`);
  } catch (error) { console.error(error.message); process.exit(1); }
}
