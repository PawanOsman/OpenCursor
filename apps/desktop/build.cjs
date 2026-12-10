/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

const path = require('node:path');
const fs = require('node:fs/promises');
const esbuild = require('esbuild');
const { hostBuildOptions, lazyVendorBuilds, LAZY_VENDOR_DEFINE } = require('../vscode/esbuild-options.cjs');
// The packaged app (--production) never runs smoke tests, so the smoke modules (and the throwaway TLS key one of them embeds) are
// replaced by stubs with the same export names. Dev builds and the smoke scripts keep the real files.
const production = process.argv.includes('--production');
const SMOKE_NAMES = new Set(['smoke', 'browserSmoke', 'browserSmokeAnnotate', 'browserSmokeCert', 'browserSmokeSettings', 'extensibilitySmoke', 'menusSmoke', 'sessionsSmoke', 'sshSmoke'].map(name => name + '.ts'));
const smokeStubs = {
  name: 'smoke-stubs',
  setup(build) {
    build.onLoad({ filter: /[.]ts$/ }, async ({ path: file }) => {
      if (!SMOKE_NAMES.has(path.basename(file)) || path.basename(path.dirname(file)) !== 'src') return undefined;
      const source = await fs.readFile(file, 'utf8');
      const names = [...source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z0-9_$]+)/gm)].map(match => match[1]);
      const body = names.map(name => 'export const ' + name + " = () => { throw new Error('Smoke-test code is not part of this build.'); };").join('\n');
      return { contents: body || 'export {};', loader: 'ts' };
    });
  },
};
async function build() {
  process.chdir(__dirname);
  await fs.mkdir('dist', { recursive: true });
  await Promise.all([
    esbuild.build({ ...hostBuildOptions, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs',
      external: [...hostBuildOptions.external.filter(name => !['vscode', '@opencursor/host'].includes(name)), 'electron'],
      alias: { vscode: path.resolve('src/host.ts'), '@opencursor/host': path.resolve('src/host.ts') },
      // Shipped build: smoke code stubbed out, whitespace/syntax minified. Identifiers keep their names so stack traces and error
      // messages stay readable (and nothing that reads Function.name changes); no sourcemaps.
      ...(production ? { plugins: [...(hostBuildOptions.plugins ?? []), smokeStubs], minifyWhitespace: true, minifySyntax: true, sourcemap: false } : {}) }),
    esbuild.build({ entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
    esbuild.build({ entryPoints: ['src/portable/unlockPreload.ts'], outfile: 'dist/unlock-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
    esbuild.build({ entryPoints: { 'settings-shim': 'src/settingsFrame.ts' }, outdir: 'dist', bundle: true, platform: 'browser', format: 'iife', minify: true }),
    // Remote access: the browser's stand-in for the preload (window.desktop over a WebSocket) and the sign-in page script.
    esbuild.build({ entryPoints: { 'web-bridge': 'src/web/webBridge.ts', login: 'src/web/login.ts' }, outdir: 'dist', bundle: true, platform: 'browser', format: 'iife', minify: true }),
    esbuild.build({ entryPoints: { renderer: 'src/renderer.tsx', settings: '../../packages/ui/src/settings/main.tsx' }, outdir: 'dist', bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"', ...LAZY_VENDOR_DEFINE }, loader: { '.woff2': 'dataurl', '.woff': 'empty', '.ttf': 'empty' }, minify: true }),
    // Mermaid and KaTeX load on demand (lazy-mermaid.js, lazy-katex.js/.css beside renderer.js) instead of living in renderer.js.
    ...lazyVendorBuilds.map(lazy => esbuild.build({ ...lazy, outdir: 'dist', bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'dataurl', '.woff': 'empty', '.ttf': 'empty' }, minify: true })),
  ]);
  // PDF preview: pdf.js (worker included) loads on demand (the built-in Chromium viewer does not render inside the app's frames).
  await Promise.all([
    esbuild.build({ entryPoints: { 'pdf-lib': 'src/pdfLib.ts' }, outdir: 'dist', bundle: true, platform: 'browser', format: 'iife', globalName: '__ocPdf', minify: true }),
  ]);
  await fs.copyFile('src/index.html', 'dist/index.html');
  await fs.copyFile('src/theme.css', 'dist/theme.css');
  await fs.copyFile('../vscode/media/icon.png', 'dist/icon.png');
  const html = await fs.readFile('src/index.html', 'utf8');
  // The settings dialog loads this page in an iframe; the shim provides acquireVsCodeApi before settings.js runs.
  await fs.writeFile('dist/settings.html', html
    .replace('<script src="renderer.js"></script>', '<script src="settings-shim.js"></script><script src="settings.js"></script>')
    .replace('renderer.css', 'settings.css')
    .replace('<title>OpenCursor</title>', '<title>OpenCursor Settings</title>')
    .replace(" frame-src oc-settings:;", ''));
}
build().catch(error => { console.error(error); process.exitCode = 1; });
