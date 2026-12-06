/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Portable Windows build: a single self-extracting exe, or (with --dir) an unpacked folder that
// carries portable.flag. Both keep every piece of app data in a "data" folder beside the executable.
// One source of truth: everything else comes from the "build" block in package.json.
const base = require('./package.json').build;

module.exports = {
  ...base,
  // electronFuses (hardened Electron binary) is inherited from base. runAsNode and enableNodeOptionsEnvironmentVariable stay on for now:
  // the packaged exe is also the ssh askpass helper (packages/core/src/remote/askpass.ts, sshBinary.ts: ELECTRON_RUN_AS_NODE and, on
  // Windows, a NODE_OPTIONS preload), so turning them off would break SSH password prompts. Switch both off once that helper no longer
  // runs through the app's own executable.
  electronFuses: { ...base.electronFuses },
  // Separate output so the installer and the default unpacked build in release/ stay untouched.
  directories: { ...base.directories, output: 'release/portable' },
  win: { ...base.win, target: [{ target: 'portable', arch: ['x64'] }] },
  portable: {
    artifactName: 'OpenCursor-${version}-portable.${ext}',
    // The exe never needs admin: it writes only to the data folder next to itself.
    requestExecutionLevel: 'user',
    // false: extract to NSIS's per-launch private temp folder instead of a fixed, guessable %TEMP% folder that is wiped and re-filled on every start.
    unpackDirName: false,
  },
  // Marks the unpacked (--dir) layout as portable. Ignored by the single-file exe, which sets PORTABLE_EXECUTABLE_DIR.
  extraFiles: [{ from: 'build/portable.flag', to: 'portable.flag' }],
};
