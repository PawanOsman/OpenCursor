/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Latency benchmark of the computer-use pipeline (loopback / fake only: no input, no screen, no Electron).
//   node scripts/computer-bench.cjs            (or: pnpm --filter @opencursor/desktop run bench:computer)
//
// Bundles src/computerBench.ts with esbuild into a temp file and runs it in plain node. Env knobs (all optional):
//   OPENCURSOR_BENCH_HELPER_MS (8)  OPENCURSOR_BENCH_GRAB_MS_PER_MP (9)  OPENCURSOR_BENCH_ENCODE_MS_PER_MP (14)  OPENCURSOR_BENCH_RUNS (30)
// The script writes nothing outside the OS temp directory and never touches the real profile.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const esbuild = require('esbuild');

const appDir = path.resolve(__dirname, '..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'opencursor-bench-')), 'bench.cjs');

// The core modules the Computer tool imports reach for `vscode` at load time only; the bench never uses it.
const vscodeStub = {
  name: 'vscode-stub',
  setup(build) {
    build.onResolve({ filter: /^(vscode|@opencursor\/host)$/ }, (args) => ({ path: args.path, namespace: 'vscode-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'vscode-stub' }, () => ({
      loader: 'js',
      contents: 'const handler = { get: (_t, key) => key === "__esModule" ? false : new Proxy(function () {}, handler), apply: () => new Proxy(function () {}, handler), construct: () => new Proxy({}, handler) }; module.exports = new Proxy(function () {}, handler);',
    }));
  },
};

esbuild.build({
  entryPoints: [path.join(appDir, 'src/computerBench.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
  external: ['electron'], plugins: [vscodeStub], absWorkingDir: appDir,
}).then(() => {
  const result = spawnSync(process.execPath, [out], { stdio: 'inherit', cwd: appDir });
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
  process.exitCode = result.status ?? 1;
}).catch((error) => { console.error(error); process.exitCode = 1; });
