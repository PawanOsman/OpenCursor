/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Smoke test of Remote / SSH in the built app.
//   node scripts/ssh-smoke.cjs
//
// Everything is isolated: a fresh OPENCURSOR_DATA_DIR, a FAKE ssh executable (packages/core/src/remote/testSupport/fake-ssh.cjs,
// a local shell standing in for the host: no network, no real key, no ~/.ssh) and a temp ssh config. The app drives itself (see
// runSshSmoke in src/sshSmoke.ts) against a scripted local model. The real profile and the real ~/.ssh are only stat-ed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '..');
const productName = require('../package.json').productName;
const fakeSsh = path.resolve(appDir, '../../packages/core/src/remote/testSupport/fake-ssh.cjs');

function realProfile() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), productName);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', productName);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), productName);
}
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
const stat = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return null; } };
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
const posix = (p) => process.platform === 'win32' ? p.replace(/^([A-Za-z]):[\\/]/, (_m, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/') : p;

async function main() {
  const profile = realProfile();
  const sshDir = path.join(os.homedir(), '.ssh');
  const before = snapshot(profile);
  const sshBefore = [stat(sshDir), stat(path.join(sshDir, 'config')), stat(path.join(sshDir, 'known_hosts'))];

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-ssh-smoke-'));
  const data = path.join(base, 'data');
  fs.mkdirSync(path.join(base, 'remote'), { recursive: true });
  const remote = fs.realpathSync(path.join(base, 'remote'));
  const state = path.join(base, 'state');
  fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(base, 'appdata'), { recursive: true }); fs.mkdirSync(path.join(base, 'localappdata'), { recursive: true });
  fs.mkdirSync(path.join(base, 'conf.d'), { recursive: true });
  fs.writeFileSync(path.join(base, 'ssh_config'), `Include ${path.join(base, 'conf.d', '*.conf').replace(/\\/g, '/')}\nHost fakehost\n  HostName fake.example\n  User tester\nHost *.wild\n  User nobody\n`);
  fs.writeFileSync(path.join(base, 'conf.d', 'extra.conf'), 'Host included\n  HostName included.example\n');

  const env = {
    ...process.env,
    OPENCURSOR_DATA_DIR: data, OPENCURSOR_SMOKE_SSH: '1', OPENCURSOR_SMOKE_REAL_PROMPTS: '1', OPENCURSOR_SMOKE_SSH_REMOTE: remote, OPENCURSOR_SMOKE_SSH_POSIX: posix(remote),
    OPENCURSOR_SSH_BINARY: fakeSsh, OPENCURSOR_FAKE_SSH_NODE: process.execPath, OPENCURSOR_SSH_CONFIG: path.join(base, 'ssh_config'),
    FAKE_SSH_MODE: 'hostkey-unknown', FAKE_SSH_STATE: state, SSH_AUTH_SOCK: '',
    // Leak probe: the OS profile locations point into the temp dir, so anything the app writes to its DEFAULT profile lands in base/appdata.
    APPDATA: path.join(base, 'appdata'), LOCALAPPDATA: path.join(base, 'localappdata'), XDG_CONFIG_HOME: path.join(base, 'appdata'),
    OPENCURSOR_SMOKE_SHOTS: process.env.OPENCURSOR_SMOKE_SHOTS || path.join(os.tmpdir(), 'opencursor-ssh-smoke-shots'),
  };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR; delete env.OPENCURSOR_SMOKE_NO_FOLDER; delete env.OPENCURSOR_SMOKE_FOLDERS;
  let output = '';
  const child = spawn(process.execPath, [path.join(appDir, 'launch.cjs'), '--smoke-test'], { cwd: appDir, env });
  const timer = setTimeout(() => { console.error('SSH smoke timed out'); killTree(child.pid); }, 360000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
  const code = await new Promise(resolve => child.on('exit', resolve));
  clearTimeout(timer);
  killTree(child.pid);
  const changes = diff(before, snapshot(profile));
  const sshAfter = [stat(sshDir), stat(path.join(sshDir, 'config')), stat(path.join(sshDir, 'known_hosts'))];
  const sshChanged = JSON.stringify(sshBefore) !== JSON.stringify(sshAfter);
  // The app ran with APPDATA redirected, so a write to its default profile shows up in the temp appdata folder. A change in the
  // REAL profile cannot come from this run (it never saw that path): it comes from another OpenCursor running on this machine.
  const leaked = fs.existsSync(path.join(base, 'appdata', productName)) ? snapshot(path.join(base, 'appdata', productName)) : [];
  const ok = code === 0 && output.includes('DESKTOP_SSH_SMOKE_OK') && output.includes('DESKTOP_CLEANUP_OK') && leaked.length === 0 && !sshChanged;
  if (leaked.length) console.log(`The app wrote to its default profile instead of OPENCURSOR_DATA_DIR:\n${leaked.slice(0, 10).join('\n')}`);
  if (changes.length) console.log(`Note: the real profile ${profile} changed (${changes.length} entries) although this run had APPDATA redirected; another running OpenCursor wrote it.`);
  if (sshChanged) console.log('The real ~/.ssh changed');
  console.log(ok ? 'SSH_SMOKE_PASSED' : `SSH_SMOKE_FAILED (exit ${code}; data kept at ${base})`);
  if (ok) fs.rmSync(base, { recursive: true, force: true });
  process.exitCode = ok ? 0 : 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
