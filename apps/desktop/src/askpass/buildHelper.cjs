/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Builds oc-askpass.exe (OcAskpass.cs, the ssh askpass program of the packaged Windows app) with the C# compiler that is part
// of Windows (.NET Framework 4, no extra tool to install). Called from build.cjs; the packaged app picks the result up through
// "extraResources" in package.json and runs it from <resources>/askpass/oc-askpass.exe.

const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const SOURCE = path.join(__dirname, 'OcAskpass.cs');
/** Where build.cjs puts the helper (apps/desktop/dist/native). */
const DEFAULT_OUT = path.join(__dirname, '..', '..', 'dist', 'native', 'oc-askpass.exe');

/** csc.exe of .NET Framework 4 under the Windows folder (64-bit first), or undefined. */
function findCsc(env = process.env) {
  const root = env.SystemRoot || env.windir || 'C:\\Windows';
  for (const arch of ['Framework64', 'Framework']) {
    const file = path.join(root, 'Microsoft.NET', arch, 'v4.0.30319', 'csc.exe');
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

/** Compile OcAskpass.cs to `out`. Throws when the compiler is missing or reports an error. */
function compileAskpassHelper(out = DEFAULT_OUT) {
  const csc = findCsc();
  if (!csc) throw new Error('The C# compiler of .NET Framework 4 (csc.exe) was not found: oc-askpass.exe cannot be built.');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // winexe: no console window. anycpu: runs as 64-bit on 64-bit Windows and still starts on 32-bit and ARM64 Windows.
  execFileSync(csc, ['/nologo', '/codepage:65001', '/target:winexe', '/platform:anycpu', '/optimize+', '/warnaserror+', '/out:' + out, SOURCE], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return out;
}

/**
 * Build step. Only the packaged Windows app uses the helper, so other platforms skip it. A production build on Windows fails
 * when the helper cannot be built (the app would ship without working SSH password prompts); a development build only warns.
 */
function buildAskpassHelper({ production = false, out = DEFAULT_OUT } = {}) {
  if (process.platform !== 'win32') return undefined;
  try { return compileAskpassHelper(out); }
  catch (error) {
    const detail = String((error && (error.stdout || error.stderr)) || '').trim();
    const message = 'oc-askpass.exe was not built: ' + (error && error.message) + (detail ? '\n' + detail : '');
    if (production) throw new Error(message);
    console.warn(message);
    return undefined;
  }
}

module.exports = { buildAskpassHelper, compileAskpassHelper, findCsc, SOURCE, DEFAULT_OUT };
