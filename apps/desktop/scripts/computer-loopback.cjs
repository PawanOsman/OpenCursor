/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Isolated real-screen loopback of the computer-use pipeline (no window, no input).
//   node scripts/computer-loopback.cjs
//
// Bundles src/computerLoopback.ts, runs it inside a bare Electron main process (userData in a temp folder) and prints the result: the REAL core Computer
// tool, the REAL host and the REAL read-only screen capture over a FAKE input driver that records and swallows everything. The script asserts the real
// cursor did not move. Nothing is written to the real profile. The same scenarios also run inside the full smoke test (runComputerSmoke in src/smoke.ts).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const esbuild = require('esbuild');

const appDir = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-loopback-'));
const entry = path.join(work, 'entry.ts');
const out = path.join(work, 'loopback.cjs');
fs.writeFileSync(entry, `
import { app } from "electron";
import { runComputerLoopback } from ${JSON.stringify(path.join(appDir, 'src/computerLoopback.ts').replace(/\\/g, '/'))};
app.setPath("userData", ${JSON.stringify(path.join(work, 'userData').replace(/\\/g, '/'))});
app.whenReady().then(async () => {
  try {
    const result = await runComputerLoopback();
    console.log("COMPUTER_LOOPBACK_OK " + JSON.stringify(result));
    app.exit(0);
  } catch (error) {
    console.error("COMPUTER_LOOPBACK_FAILED " + (error && error.stack || error));
    app.exit(1);
  }
});
`);

const stub = {
  name: 'vscode-stub',
  setup(build) {
    build.onResolve({ filter: /^(vscode|@opencursor\/host)$/ }, (args) => ({ path: args.path, namespace: 'vscode-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'vscode-stub' }, () => ({
      loader: 'js',
      contents: 'const handler = { get: (_t, key) => key === "__esModule" ? false : new Proxy(function () {}, handler), apply: () => new Proxy(function () {}, handler), construct: () => new Proxy({}, handler) }; module.exports = new Proxy(function () {}, handler);',
    }));
  },
};

esbuild.build({ entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error', external: ['electron'], plugins: [stub], absWorkingDir: appDir, nodePaths: [path.join(appDir, 'node_modules')] })
  .then(() => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [out], { cwd: appDir, env, encoding: 'utf8', timeout: 120000 });
    process.stdout.write(result.stdout || '');
    process.stderr.write((result.stderr || '').split('\n').filter((line) => !/deprecated|ExperimentalWarning/.test(line)).join('\n'));
    fs.rmSync(work, { recursive: true, force: true });
    process.exitCode = result.status ?? 1;
  })
  .catch((error) => { console.error(error); fs.rmSync(work, { recursive: true, force: true }); process.exitCode = 1; });
