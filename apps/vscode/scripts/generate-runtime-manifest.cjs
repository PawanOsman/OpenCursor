/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Generate only from the committed lockfile; no live semver resolution.
const fs = require('node:fs');
const yaml = require('js-yaml');
// pnpm 11+ prepends a separate YAML document for the packageManager pin; the
// project graph is the document whose root importer lists dependencies.
// The lockfile lives at the workspace root; this package is the apps/vscode importer.
const path = require('node:path');
const IMPORTER = 'apps/vscode';
const lock = yaml.loadAll(fs.readFileSync(path.resolve(__dirname, '../../../pnpm-lock.yaml'), 'utf8')).find(doc => doc?.importers?.[IMPORTER]?.dependencies);
if (!lock) throw new Error(`pnpm-lock.yaml has no ${IMPORTER} importer`);
const names = ['@huggingface/transformers', '@huggingface/hub', 'onnxruntime-node', 'sharp', 'pdf-parse', '@lydell/node-pty', 'playwright-core'];
// pnpm appends the peer-dependency context to a snapshot id, e.g. 4.2.0(@types/node@24.13.2). The lockfile's `packages`
// table and the manifest use the plain name@version; `snapshots` keeps the suffix, so both forms are tracked.
const plain = id => id.replace(/\(.*$/, '');
const rawRoots = Object.fromEntries(names.map(name => [name, `${name}@${lock.importers[IMPORTER].dependencies[name].version}`]));
const roots = Object.fromEntries(Object.entries(rawRoots).map(([name, id]) => [name, plain(id)]));
const drop = { '@huggingface/transformers': ['onnxruntime-web'], 'onnxruntime-node': ['adm-zip', 'global-agent'] };
// Type declarations pnpm resolves as peers of a runtime package; nothing at run time loads them.
const TYPE_ONLY = new Set(['@types/node']);
const packages = {};
const seen = new Set();
const queue = Object.values(rawRoots);
while (queue.length) {
  const raw = queue.shift(); if (seen.has(raw)) continue; seen.add(raw);
  const id = plain(raw);
  const snapshot = lock.snapshots[raw]; const meta = lock.packages[id];
  if (!snapshot || !meta?.resolution?.integrity) throw new Error(`Missing pinned package ${raw}`);
  const split = id.lastIndexOf('@'); const name = id.slice(0, split); const version = id.slice(split + 1);
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error(`Unsupported snapshot ${raw}`);
  const rawDeps = field => Object.entries(snapshot[field] || {}).filter(([n]) => !drop[name]?.includes(n) && !TYPE_ONLY.has(n)).map(([n, v]) => [n, `${n}@${v}`]);
  const deps = field => Object.fromEntries(rawDeps(field).map(([n, dep]) => [n, plain(dep)]));
  const dependencies = deps('dependencies'), optionalDependencies = deps('optionalDependencies');
  // transformers 4.2.0's Node distribution imports Tensor directly from this
  // transitive package. Pin the same version as its native ONNX runtime.
  if (name === '@huggingface/transformers') {
    const ort = lock.snapshots[`onnxruntime-node@${snapshot.dependencies['onnxruntime-node']}`];
    dependencies['onnxruntime-common'] = plain(`onnxruntime-common@${ort.dependencies['onnxruntime-common']}`);
  }
  packages[id] = {
    name, version, integrity: meta.resolution.integrity,
    tarball: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,
    ...(meta.os ? { os: meta.os } : {}), ...(meta.cpu ? { cpu: meta.cpu } : {}), ...(meta.libc ? { libc: meta.libc } : {}),
    dependencies, optionalDependencies,
  };
  queue.push(...rawDeps('dependencies').map(([, dep]) => dep), ...rawDeps('optionalDependencies').map(([, dep]) => dep));
}
// Runtimes installed on demand that are not dependencies of the extension, so the lockfile has no entry for
// them. Exact versions with the registry's sha512 integrity (`npm view <name>@<version> dist.integrity os cpu libc`);
// the installer verifies every download against it. wreq-js (TLS-impersonating client) ships its native code as
// optional per-platform packages.
const wreqBindings = {
  'darwin-x64': { integrity: 'sha512-89JkGsik49nUcQR7HfO6M+Na3whkhAQBghVFWn+vGmz32RzTX+HVy6q7wThjN+XGT+xvn9ZQpzTie3B292S50g==', os: ['darwin'], cpu: ['x64'] },
  'darwin-arm64': { integrity: 'sha512-TGbgqj7YKp6m2p79hyLtTBatKgU8SKEVL5e903KGSeSDKkLbgk8knFoZ2MakhJnlqKZhvLPCNLT7A3AStwIoHQ==', os: ['darwin'], cpu: ['arm64'] },
  'linux-x64-gnu': { integrity: 'sha512-6N7C1uc1qieM23rdKR5k07hfS50hVFExVHzLhHiWbmk9NyqBj0xyj2Mh5ThIrvz/or/6Pe79P8D7UWbl4aJTkw==', os: ['linux'], cpu: ['x64'], libc: ['glibc'] },
  'linux-arm64-gnu': { integrity: 'sha512-WXqMK7AtOxMJAdwDpnAdDq0NZqf6wuRucKCQWQSLdSTUyTEuGo2anRkUsZwqvHbLrkWCTXNfl1hAfA+wIk/4kw==', os: ['linux'], cpu: ['arm64'], libc: ['glibc'] },
  'linux-x64-musl': { integrity: 'sha512-0h0xJsmhVlmh+vHs9dYMIp5lpkKGNZrSedkl2Mh9XmR5slBahTcHT7oEEclhV+aNcY3V2Afmmqfil5huL+yDpA==', os: ['linux'], cpu: ['x64'], libc: ['musl'] },
  'linux-arm64-musl': { integrity: 'sha512-YSMWs3BNBCNhWvIAUHWyp2K/L17qxfaRTl+t97ykOIOIKZSduNYZn/Yn3hTNtpbdfrTmNMG9pltEcbixFKS4xQ==', os: ['linux'], cpu: ['arm64'], libc: ['musl'] },
  'win32-x64-msvc': { integrity: 'sha512-w4aktLElPgBXkWC/v9Ti9np6jBjYOzIyqmzgT41V/zuDq/V+V7s/13f9OzcX5hObH2WOpajo0KeljTJ2aRExNQ==', os: ['win32'], cpu: ['x64'] },
  'win32-arm64-msvc': { integrity: 'sha512-6bfaVFfbI61s5YLgQL+43uURk/VuOu7TPlUwY1l0Q9yJdWzD+Jpdokgl5cEiY2a0FEAw8Q4LqPI+XZT3YAMnQA==', os: ['win32'], cpu: ['arm64'] },
  'android-arm64': { integrity: 'sha512-PRsy18Z+0fftLeDvFTQwpgdepihRk6oVzdQWt92hEdarI7DexhgDJvvZfDsylMp7GDfsys9sFks8nIAi4n7eKQ==', os: ['android'], cpu: ['arm64'] },
};
const WREQ_VERSION = '3.2.0';
const onDemand = {
  [`wreq-js@${WREQ_VERSION}`]: {
    integrity: 'sha512-dawhEbhvd5hxivKZSvv/mAQGO3mwZYESyctOvIIZ/H3DvQJzUM2UoFQsij0fg7hIClQ/GEQgg+2259UcFwhpMQ==',
    optionalDependencies: Object.fromEntries(Object.keys(wreqBindings).map(target => [`@wreq-js/binding-${target}`, `@wreq-js/binding-${target}@${WREQ_VERSION}`])),
  },
  ...Object.fromEntries(Object.entries(wreqBindings).map(([target, { integrity, ...platform }]) => [`@wreq-js/binding-${target}@${WREQ_VERSION}`, { integrity, ...platform }])),
};
for (const [id, pin] of Object.entries(onDemand)) {
  if (packages[id]) throw new Error(`On-demand package ${id} is already pinned by the lockfile`);
  const split = id.lastIndexOf('@'); const name = id.slice(0, split); const version = id.slice(split + 1);
  packages[id] = {
    name, version, integrity: pin.integrity,
    tarball: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,
    ...(pin.os ? { os: pin.os } : {}), ...(pin.cpu ? { cpu: pin.cpu } : {}), ...(pin.libc ? { libc: pin.libc } : {}),
    dependencies: {}, optionalDependencies: pin.optionalDependencies || {},
  };
}
roots['wreq-js'] = `wreq-js@${WREQ_VERSION}`;
const manifest = { version: 1, roots, packages: Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b))) };
const licenseHeader = `/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

`;
const output = licenseHeader + '// Generated by scripts/generate-runtime-manifest.cjs from pnpm-lock.yaml.\nexport const runtimeManifest = ' + JSON.stringify(manifest, null, 2) + ' as const;\n';
const file = '../../packages/core/src/runtimeManifest.ts';
if (process.argv.includes('--check')) {
  // A Windows checkout with core.autocrlf may hold CRLF; content, not line endings, matters.
  if (fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== output) throw new Error('Runtime manifest is stale; run pnpm runtime:manifest');
} else fs.writeFileSync(file, output);
