/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Smoke test of the agent browser, Settings > Browser and the page-element chip: launches the built app with an isolated temp
// profile, a local mock provider and local fixture servers only. Two launches share one data root: the second proves that the DNS
// override and the encrypted proxy password written by the first survive a restart.
//   node scripts/browser-smoke.cjs        (set OPENCURSOR_SMOKE_SHOTS=<dir> to keep screenshots)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '..');
const killTree = pid => { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };

async function launch(phase, root) {
  const env = { ...process.env, OPENCURSOR_DATA_DIR: root, OPENCURSOR_SMOKE_BROWSER: '1', OPENCURSOR_SMOKE_BROWSER_PHASE: String(phase) };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR;
  delete env.OPENCURSOR_SMOKE_NO_FOLDER; delete env.OPENCURSOR_SMOKE_FOLDERS; delete env.OPENCURSOR_SMOKE_SESSIONS; delete env.OPENCURSOR_SMOKE_EXTENSIBILITY;
  let output = '';
  const child = spawn(process.execPath, [path.join(appDir, 'launch.cjs'), '--smoke-test'], { cwd: appDir, env });
  const timer = setTimeout(() => { console.error(`Browser smoke phase ${phase} timed out`); killTree(child.pid); }, 300000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; if (phase === 1 || process.env.OPENCURSOR_SMOKE_VERBOSE) process.stdout.write(chunk); });
  const code = await new Promise(resolve => child.on('exit', resolve));
  clearTimeout(timer);
  killTree(child.pid);
  if (phase === 2) console.log(output.split(/\r?\n/).filter(line => /BROWSER_SMOKE|Error|error/.test(line) && !/deprecated|^BROWSER_SMOKE [<>]/.test(line)).slice(0, 20).join('\n'));
  return code === 0 && output.includes('DESKTOP_BROWSER_SMOKE_OK') && output.includes('DESKTOP_CLEANUP_OK');
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-browser-smoke-root-'));
  try {
    const first = await launch(1, root);
    const second = first ? await launch(2, root) : false;
    const ok = first && second;
    console.log(ok ? 'BROWSER_SMOKE_PASSED' : `BROWSER_SMOKE_FAILED (phase 1 ${first ? 'ok' : 'failed'}, phase 2 ${second ? 'ok' : first ? 'failed' : 'skipped'})`);
    process.exitCode = ok ? 0 : 1;
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})();
