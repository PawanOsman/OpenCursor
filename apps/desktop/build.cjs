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
// Where the build is written. OPENCURSOR_DESKTOP_OUTDIR points a trial build somewhere else (an absolute path, or one relative to this
// folder) without touching dist; --metafile also writes <out>/renderer.meta.json (esbuild's bundle composition of the page script and CSS).
const OUT = process.env.OPENCURSOR_DESKTOP_OUTDIR || 'dist';
const writeMetafile = process.argv.includes('--metafile');
// The page (renderer.js/.css) is what a window loads before its first paint, so everything a first paint does not need stays out of it:
// - xterm.js is its own file (lazy-xterm.js), injected by packages/ui/src/sidebar/desktop/panes/xtermLoader.ts when a terminal is first shown;
// - the UI fonts are separate .woff2 files beside renderer.css (url() + font-display: swap) instead of base64 inside the stylesheet.
// Every such file keeps a fixed name (no content hash): index.html, the web server's file-name filter and the loaders name them literally.
const PAGE_DEFINE = { 'process.env.NODE_ENV': '"production"', ...LAZY_VENDOR_DEFINE };
const INLINE_FONTS = { '.woff2': 'dataurl', '.woff': 'empty', '.ttf': 'empty' };
const FILE_FONTS = { '.woff2': 'file', '.woff': 'empty', '.ttf': 'empty' };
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
  await fs.mkdir(OUT, { recursive: true });
  const out = name => path.join(OUT, name);
  const [page] = await Promise.all([
    // The chat page. Fonts are emitted as files; xterm is replaced by the on-demand loader (__OC_LAZY_XTERM__).
    esbuild.build({ entryPoints: { renderer: 'src/renderer.tsx' }, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', define: { ...PAGE_DEFINE, __OC_LAZY_XTERM__: 'true' }, loader: FILE_FONTS, assetNames: '[name]', minify: true, metafile: true }),
    esbuild.build({ ...hostBuildOptions, entryPoints: ['src/main.ts'], outfile: out('main.cjs'),
      external: [...hostBuildOptions.external.filter(name => !['vscode', '@opencursor/host'].includes(name)), 'electron'],
      alias: { vscode: path.resolve('src/host.ts'), '@opencursor/host': path.resolve('src/host.ts') },
      // Shipped build: smoke code stubbed out, whitespace/syntax minified. Identifiers keep their names so stack traces and error
      // messages stay readable (and nothing that reads Function.name changes); no sourcemaps.
      ...(production ? { plugins: [...(hostBuildOptions.plugins ?? []), smokeStubs], minifyWhitespace: true, minifySyntax: true, sourcemap: false } : {}) }),
    esbuild.build({ entryPoints: ['src/preload.ts'], outfile: out('preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
    esbuild.build({ entryPoints: ['src/portable/unlockPreload.ts'], outfile: out('unlock-preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
    esbuild.build({ entryPoints: { 'settings-shim': 'src/settingsFrame.ts' }, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', minify: true }),
    // Remote access: the browser's stand-in for the preload (window.desktop over a WebSocket) and the sign-in page script.
    esbuild.build({ entryPoints: { 'web-bridge': 'src/web/webBridge.ts', login: 'src/web/login.ts' }, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', minify: true }),
    // The settings page keeps its fonts inside settings.css: its frame is served by the oc-settings: scheme, which hands out a fixed list
    // of files (src/settingsProtocol.ts), and it opens on demand, not at start-up.
    esbuild.build({ entryPoints: { settings: '../../packages/ui/src/settings/main.tsx' }, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', define: PAGE_DEFINE, loader: INLINE_FONTS, minify: true }),
    // Mermaid and KaTeX load on demand (lazy-mermaid.js, lazy-katex.js/.css beside renderer.js) instead of living in renderer.js.
    ...lazyVendorBuilds.map(lazy => esbuild.build({ ...lazy, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, loader: INLINE_FONTS, minify: true })),
    // xterm.js, same mechanism: window.__ocXterm = { Terminal, FitAddon }.
    esbuild.build({ entryPoints: { 'lazy-xterm': '../../packages/ui/src/sidebar/desktop/panes/lazyXterm.ts' }, globalName: '__ocXterm', outdir: OUT, bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, minify: true }),
  ]);
  if (writeMetafile) await fs.writeFile(out('renderer.meta.json'), JSON.stringify(page.metafile));
  // PDF preview: pdf.js (worker included) loads on demand (the built-in Chromium viewer does not render inside the app's frames).
  await Promise.all([
    esbuild.build({ entryPoints: { 'pdf-lib': 'src/pdfLib.ts' }, outdir: OUT, bundle: true, platform: 'browser', format: 'iife', globalName: '__ocPdf', minify: true }),
  ]);
  // The ssh askpass program of the packaged Windows app (src/askpass/OcAskpass.cs -> <out>/native/oc-askpass.exe); other platforms skip it.
  require('./src/askpass/buildHelper.cjs').buildAskpassHelper({ production, out: path.resolve(out('native'), 'oc-askpass.exe') });
  await fs.copyFile('src/index.html', out('index.html'));
  await fs.copyFile('src/theme.css', out('theme.css'));
  await fs.copyFile('../vscode/media/icon.png', out('icon.png'));
  const html = await fs.readFile('src/index.html', 'utf8');
  // The settings dialog loads this page in an iframe; the shim provides acquireVsCodeApi before settings.js runs.
  await fs.writeFile(out('settings.html'), html
    .replace('<script src="renderer.js"></script>', '<script src="settings-shim.js"></script><script src="settings.js"></script>')
    .replace('renderer.css', 'settings.css')
    .replace('<title>OpenCursor</title>', '<title>OpenCursor Settings</title>')
    .replace(" frame-src oc-settings:;", ''));
}
build().catch(error => { console.error(error); process.exitCode = 1; });
