/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Smoke test of chat without a folder: launches the built app with an empty temp profile and no working
// folder, then sends a message through the agent loop to a local mock provider.
//   node scripts/nofolder-smoke.cjs
const { spawn } = require('node:child_process');
const path = require('node:path');

const env = { ...process.env, OPENCURSOR_SMOKE_NO_FOLDER: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let output = '';
const child = spawn(process.execPath, [path.join(__dirname, '..', 'launch.cjs'), '--smoke-test'], { cwd: path.join(__dirname, '..'), env });
const timer = setTimeout(() => { console.error('No-folder smoke timed out'); child.kill(); }, 180000);
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
child.on('exit', code => {
  clearTimeout(timer);
  const ok = code === 0 && output.includes('DESKTOP_NO_FOLDER_SMOKE_OK') && output.includes('DESKTOP_CLEANUP_OK');
  console.log(ok ? 'NO_FOLDER_SMOKE_PASSED' : `NO_FOLDER_SMOKE_FAILED (exit ${code})`);
  process.exitCode = ok ? 0 : 1;
});
