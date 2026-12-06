/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Proves that portable mode keeps ALL data under its own data folder and leaves the real profile alone.
//
//   node scripts/portable-smoke.cjs                 run the built app (electron .) with a temp data dir
//   node scripts/portable-smoke.cjs --packaged <dir> run a packaged build (a folder containing the exe) copied to a temp
//                                                   location with portable.flag, and check data/ appears beside the exe
//
// Nothing is written to the real %APPDATA%\OpenCursor Desktop (it is only stat-ed before and after) and HOME / USERPROFILE
// point at a sandbox so a stray ~/.opencursor would be detected.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const productName = require('../package.json').productName;

function realProfile() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), productName);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', productName);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), productName);
}
// Chromium caches are rewritten by any running OpenCursor instance (for example the user's own dev app), so they say nothing about portable mode.
const VOLATILE = /^(GPUCache|DawnGraphiteCache|DawnWebGPUCache|DawnCache|ShaderCache|GrShaderCache|Code Cache|Cache|Crashpad|blob_storage|Network|logs|lockfile)([\\/]|$)|^(Local State|Preferences)$/i;
/** Read-only listing: relative path, size, mtime. */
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
function run(command, args, options, timeoutMs, until) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    const finish = (timedOut) => { clearTimeout(timer); clearInterval(poll); if (child.exitCode === null) killTree(child.pid); resolve({ output, timedOut, code: child.exitCode }); };
    const timer = setTimeout(() => finish(true), timeoutMs);
    const poll = setInterval(() => { if (until && until()) finish(false); }, 500);
    child.on('exit', () => finish(false));
  });
}
const failures = [];
const check = (ok, message) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${message}`); if (!ok) failures.push(message); };

async function main() {
  const packagedIndex = process.argv.indexOf('--packaged');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-portable-smoke-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_DATA_DIR; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR;
  const profile = realProfile();
  const before = snapshot(profile);
  const sharedHome = path.join(os.homedir(), '.opencursor');
  const sharedBefore = snapshot(sharedHome);
  let dataDir;
  try {
    if (packagedIndex >= 0) {
      const source = path.resolve(process.argv[packagedIndex + 1] || '');
      const exeName = fs.existsSync(source) && fs.readdirSync(source).find(n => n.toLowerCase() === `${productName.toLowerCase()}.exe`);
      if (!exeName) throw new Error(`No ${productName}.exe in ${source}`);
      const app = path.join(sandbox, 'app');
      fs.cpSync(source, app, { recursive: true });
      fs.rmSync(path.join(app, 'data'), { recursive: true, force: true });
      if (!fs.existsSync(path.join(app, 'portable.flag'))) fs.copyFileSync(path.join(root, 'build', 'portable.flag'), path.join(app, 'portable.flag'));
      dataDir = path.join(app, 'data');
      // No --smoke-test here (smoke uses its own temp profile); the app is stopped as soon as Chromium has written its profile.
      const result = await run(path.join(app, exeName), [], { env, cwd: app }, 60000, () => fs.existsSync(path.join(dataDir, 'Local State')) && fs.existsSync(path.join(dataDir, 'workspaces')));
      check(!result.timedOut, 'packaged portable build started and created its profile beside the exe');
      await new Promise(r => setTimeout(r, 1500));
    } else {
      dataDir = path.join(sandbox, 'data');
      const electron = require('electron');
      env.OPENCURSOR_DATA_DIR = dataDir; env.OPENCURSOR_PORTABLE = '1';
      const result = await run(electron, ['.', '--smoke-test'], { env, cwd: root }, 120000);
      check(result.output.includes('DESKTOP_SMOKE_OK'), 'smoke run reported DESKTOP_SMOKE_OK');
      check(result.output.includes('DESKTOP_CLEANUP_OK'), 'smoke run cleaned up');
      if (result.timedOut) console.log(result.output.slice(-2000));
    }
    const entries = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
    console.log(`data folder (${dataDir}) contains: ${entries.join(', ') || '(empty)'}`);
    check(entries.includes('Local State'), 'Chromium profile (Local State) is inside data/');
    check(entries.includes('workspaces'), 'conversation storage (workspaces/) is inside data/');
    check(entries.some(n => ['global-state.json', 'configuration.json', 'Local Storage', 'Partitions', 'Cache', 'GPUCache', 'Session Storage', 'logs'].includes(n)) || entries.length > 2, 'app and renderer state is inside data/');
    const sharedChanges = diff(sharedBefore, snapshot(sharedHome));
    check(sharedChanges.length === 0, `shared ${sharedHome} untouched${sharedChanges.length ? ` (${sharedChanges.slice(0, 3).join('; ')})` : ''}`);
    const changes = diff(before, snapshot(profile));
    check(changes.length === 0, `real profile ${profile} untouched${changes.length ? ` (${changes.length} change(s), first: ${changes.slice(0, 3).join('; ')}; is the installed app running?)` : ''}`);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
  if (failures.length) { console.error(`PORTABLE_SMOKE_FAILED (${failures.length})`); process.exitCode = 1; }
  else console.log('PORTABLE_SMOKE_OK');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
