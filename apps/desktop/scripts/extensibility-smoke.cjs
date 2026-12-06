/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Extensibility check in the real built app: user rules/skills without a folder, skill zip upload, MCP test dialog, personas.
//   node scripts/extensibility-smoke.cjs
// Runs the built app with --smoke-test (throwaway data root, content dir inside it), the mock provider and no folder.
// Never touches the real profile or ~/.opencursor; every fixture server is a local throwaway process.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '..');
const killTree = pid => { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };
// A sentinel proves ~/.opencursor was not written by this run.
const realHome = path.join(os.homedir(), '.opencursor');
const fingerprint = () => { try { return fs.readdirSync(realHome).sort().map(name => `${name}:${fs.statSync(path.join(realHome, name)).mtimeMs}`).join('|'); } catch { return 'absent'; } };

async function main() {
  const shots = process.env.OPENCURSOR_SMOKE_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-ext-shots-'));
  const before = crypto.createHash('sha1').update(fingerprint()).digest('hex');
  const env = { ...process.env, OPENCURSOR_SMOKE_EXTENSIBILITY: '1', OPENCURSOR_SMOKE_NO_FOLDER: '1', OPENCURSOR_SMOKE_SHOTS: shots };
  delete env.ELECTRON_RUN_AS_NODE; delete env.OPENCURSOR_PORTABLE; delete env.PORTABLE_EXECUTABLE_DIR; delete env.OPENCURSOR_DATA_DIR;
  delete env.OPENCURSOR_HOME; delete env.OPENCURSOR_CONTENT_DIR; delete env.OPENCURSOR_SMOKE_FOLDERS; delete env.OPENCURSOR_SMOKE_SESSIONS;
  let output = '';
  const child = spawn(process.execPath, [path.join(appDir, 'launch.cjs'), '--smoke-test'], { cwd: appDir, env });
  const timer = setTimeout(() => { console.error('Extensibility smoke timed out'); killTree(child.pid); }, 300000);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  const code = await new Promise(resolve => child.on('exit', resolve));
  clearTimeout(timer);
  killTree(child.pid);
  const lines = output.split(/\r?\n/).filter(line => /EXTENSIBILITY|Extensibility smoke|Error|error|CLEANUP/.test(line) && !/deprecated/.test(line));
  console.log(`--- exit ${code}\n${lines.slice(0, 30).join('\n')}`);
  const after = crypto.createHash('sha1').update(fingerprint()).digest('hex');
  const homeClean = before === after;
  const ok = code === 0 && output.includes('DESKTOP_EXTENSIBILITY_SMOKE_OK') && homeClean;
  console.log(ok ? `EXTENSIBILITY_SMOKE_PASSED (shots in ${shots}; ~/.opencursor untouched)` : `EXTENSIBILITY_SMOKE_FAILED${homeClean ? '' : ' (~/.opencursor CHANGED)'}`);
  process.exitCode = ok ? 0 : 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
