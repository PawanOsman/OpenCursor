/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Per-session composer state check in the real built app (two launches on one isolated data root = a restart).
//   node scripts/sessions-smoke.cjs
// Uses the mock provider, never calls the Computer tool and never touches the real profile (OPENCURSOR_DATA_DIR).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const appDir = path.resolve(__dirname, '..');
const killTree = pid => { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };

async function launch(phase, root, shots) {
  const env = { ...process.env, OPENCURSOR_DATA_DIR: root, OPENCURSOR_SMOKE_SESSIONS: String(phase), OPENCURSOR_SMOKE_SHOTS: shots };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR; delete env.OPENCURSOR_SMOKE_NO_FOLDER; delete env.OPENCURSOR_SMOKE_FOLDERS;
  let output = '';
  const child = spawn(process.execPath, [path.join(appDir, 'launch.cjs'), '--smoke-test'], { cwd: appDir, env });
  const timer = setTimeout(() => { console.error('Sessions smoke timed out'); killTree(child.pid); }, 240000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  const code = await new Promise(resolve => child.on('exit', resolve));
  clearTimeout(timer);
  killTree(child.pid);
  const lines = output.split(/\r?\n/).filter(line => /SESSIONS_SMOKE|Sessions smoke|Error|error|MODELDBG/.test(line) && !/deprecated/.test(line));
  console.log(`--- phase ${phase} (exit ${code})\n${lines.slice(0, 20).join('\n')}`);
  return code === 0 && output.includes('DESKTOP_SESSIONS_SMOKE_OK');
}

// Two extra folders with one session each, so the sidebar has several folder groups to reorder (the app itself starts with no folder).
function seedFolders(base, root) {
  const now = Date.now();
  for (const [index, name] of ['Bravo', 'Charlie'].entries()) {
    const dir = path.join(base, 'folders', name);
    fs.mkdirSync(dir, { recursive: true });
    const real = fs.realpathSync(dir);
    const key = createHash('sha256').update(path.resolve(real)).digest('hex').slice(0, 24);
    const store = path.join(root, 'workspaces', key);
    fs.mkdirSync(store, { recursive: true });
    const at = now - 600000 - index * 1000;
    const session = { id: 'seed-' + name.toLowerCase(), title: name + ' seed chat', createdAt: at - 1000, updatedAt: at, steps: [], turns: [{ role: 'user', text: 'Question in ' + name }, { role: 'assistant', blocks: [{ kind: 'text', text: 'Answer in ' + name }] }] };
    fs.writeFileSync(path.join(store, 'workspace-state.json'), JSON.stringify({ 'ocursor.conversations': [session], 'ocursor.workspaceFolder': { path: real, name, lastOpenedAt: at } }));
  }
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-sessions-smoke-'));
  const root = path.join(base, 'data');
  fs.mkdirSync(root, { recursive: true });
  seedFolders(base, root);
  const shots = process.env.OPENCURSOR_SMOKE_SHOTS || path.join(base, 'shots');
  const one = await launch(1, root, shots);
  const two = one && await launch(2, root, shots);
  const ok = one && two;
  console.log(ok ? `SESSIONS_SMOKE_PASSED (shots in ${shots})` : `SESSIONS_SMOKE_FAILED (data kept at ${base})`);
  if (ok && !process.env.OPENCURSOR_SMOKE_SHOTS) { /* keep shots for inspection */ } else if (ok) { fs.rmSync(root, { recursive: true, force: true }); }
  process.exitCode = ok ? 0 : 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
