/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Smoke test of live folder switching and the cross-folder session list.
//   node scripts/folders-smoke.cjs
//
// Seeds an ISOLATED data root (OPENCURSOR_DATA_DIR in a fresh temp directory) with sessions in two folders (A current, B),
// a legacy store the recent-folders list can name, an unrecoverable store and the no-folder store, then launches the built
// app with --smoke-test and OPENCURSOR_SMOKE_FOLDERS=1. The app drives itself (see runFoldersSmoke in src/smoke.ts): it asserts
// the same process across every switch, runs that survive a switch, new chat in a folder, a deleted folder, search, picker and
// no-folder switches. The real profile (%APPDATA%\OpenCursor Desktop) is only stat-ed before and after.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '..');
const productName = require('../package.json').productName;

function realProfile() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), productName);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', productName);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), productName);
}
// Chromium caches are rewritten by any running OpenCursor instance (for example the user's own app), so they say nothing about this test.
const VOLATILE = /^(GPUCache|DawnGraphiteCache|DawnWebGPUCache|DawnCache|ShaderCache|GrShaderCache|Code Cache|Cache|Crashpad|blob_storage|Network|logs|lockfile)([\\/]|$)|^(Local State|Preferences)$/i;
function snapshot(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = [];
  const walk = (current) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      let stat; try { stat = fs.lstatSync(full); } catch { continue; }
      const rel = path.relative(dir, full);
      if (VOLATILE.test(rel)) continue;
      out.push(`${rel}|${stat.size}|${stat.mtimeMs}`);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out.sort();
}
function diff(before, after) {
  if (before === null && after === null) return [];
  if (before === null) return [`created ${after.length} entries`];
  if (after === null) return ['profile folder disappeared'];
  const a = new Set(before), b = new Set(after);
  return [...after.filter(x => !a.has(x)).map(x => `+ ${x}`), ...before.filter(x => !b.has(x)).map(x => `- ${x}`)];
}
function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

const keyOf = (folder) => createHash('sha256').update(folder ? path.resolve(folder) : 'no-workspace').digest('hex').slice(0, 24);
const session = (id, title, text, updatedAt) => ({
  id, title, createdAt: updatedAt - 1000, updatedAt, steps: [],
  turns: [{ role: 'user', text: `Question for ${title}` }, { role: 'assistant', blocks: [{ kind: 'text', text }] }],
});
function writeStore(root, key, conversations, extra = {}) {
  const dir = path.join(root, 'workspaces', key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspace-state.json'), JSON.stringify({ 'ocursor.conversations': conversations, ...extra }));
}

function seed() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-folders-smoke-'));
  const root = path.join(base, 'data');
  fs.mkdirSync(root, { recursive: true });
  const folder = (name) => { const dir = path.join(base, 'folders', name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `marker-${name.toLowerCase()}.txt`), name); return fs.realpathSync(dir); };
  const A = folder('A'), B = folder('B'), C = folder('C'), L = folder('Legacy');
  const now = Date.now();
  const sessions = {
    a1: { id: 'seed-a1', title: 'Alpha one', text: 'Seed answer alpha one' },
    a2: { id: 'seed-a2', title: 'Alpha two', text: 'Seed answer alpha two' },
    b1: { id: 'seed-b1', title: 'Bravo one', text: 'Seed answer bravo one' },
    l1: { id: 'seed-l1', title: 'Legacy one', text: 'Seed answer legacy one' },
    u1: { id: 'seed-u1', title: 'Orphan one', text: 'Seed answer with the word orphanword inside' },
    n1: { id: 'seed-n1', title: 'Nofolder one', text: 'Seed answer nofolder one' },
  };
  const s = (k, age) => session(sessions[k].id, sessions[k].title, sessions[k].text, now - age);
  const keys = { A: keyOf(A), B: keyOf(B), L: keyOf(L), N: keyOf(undefined), U: createHash('sha256').update('folders-smoke-orphan').digest('hex').slice(0, 24) };
  writeStore(root, keys.A, [s('a1', 1000), s('a2', 5000)], { 'ocursor.activeConversation': sessions.a1.id });
  writeStore(root, keys.B, [s('b1', 20000)]);
  writeStore(root, keys.L, [s('l1', 40000)]);
  writeStore(root, keys.U, [s('u1', 60000)]);
  writeStore(root, keys.N, [s('n1', 80000)]);
  fs.writeFileSync(path.join(root, 'recent-folders.json'), JSON.stringify({ folders: [A, B, L].map((p, i) => ({ path: p, lastOpenedAt: now - i * 1000 })) }));
  fs.writeFileSync(path.join(root, 'workspace.json'), JSON.stringify({ workspace: A }));
  const manifest = { root, A, B, C, L, keys, sessions };
  const manifestPath = path.join(root, 'folders-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return { base, root, manifestPath };
}

async function main() {
  const profile = realProfile();
  const before = snapshot(profile);
  const { base, root, manifestPath } = seed();
  const env = { ...process.env, OPENCURSOR_DATA_DIR: root, OPENCURSOR_SMOKE_FOLDERS: '1', OPENCURSOR_SMOKE_MANIFEST: manifestPath, OPENCURSOR_SMOKE_SHOTS: process.env.OPENCURSOR_SMOKE_SHOTS || path.join(os.tmpdir(), 'opencursor-folders-smoke-shots') };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR; delete env.OPENCURSOR_SMOKE_NO_FOLDER;
  let output = '';
  const child = spawn(process.execPath, [path.join(appDir, 'launch.cjs'), '--smoke-test'], { cwd: appDir, env });
  const timer = setTimeout(() => { console.error('Folders smoke timed out'); killTree(child.pid); }, 240000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
  const code = await new Promise(resolve => child.on('exit', resolve));
  clearTimeout(timer);
  killTree(child.pid); // launch.cjs wraps electron: make sure no helper process survives
  const changes = diff(before, snapshot(profile));
  const ok = code === 0 && output.includes('DESKTOP_FOLDERS_SMOKE_OK') && output.includes('DESKTOP_CLEANUP_OK') && changes.length === 0;
  if (changes.length) console.log(`The real profile ${profile} changed:\n${changes.join('\n')}`);
  console.log(ok ? 'FOLDERS_SMOKE_PASSED' : `FOLDERS_SMOKE_FAILED (exit ${code}; data kept at ${base})`);
  if (ok) fs.rmSync(base, { recursive: true, force: true });
  process.exitCode = ok ? 0 : 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
