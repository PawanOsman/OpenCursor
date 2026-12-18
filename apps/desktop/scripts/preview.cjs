/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Local visual preview of the built desktop renderer with a mock host.
// No providers, credentials, files or external services are used.
// Usage: pnpm --filter @opencursor/desktop run build && node scripts/preview.cjs
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dist = path.resolve(__dirname, '../dist');
const port = Number(process.env.OPENCURSOR_PREVIEW_PORT || 4174);

function mockHost() {
  const now = Date.now();
  const turns = [
    { role: 'user', text: 'Add a search field to the project list and keep it accessible.' },
    { role: 'assistant', blocks: [
      { kind: 'text', text: "I'll check the project list and its existing controls first." },
      { kind: 'tool', name: 'Read', callId: 'r1', status: 'completed', input: { path: 'src/ProjectList.tsx' }, result: '84 lines' },
      { kind: 'tool', name: 'Shell', callId: 's1', status: 'completed', input: { command: 'pnpm test', description: 'Run tests' }, result: 'Tests: 12 passed' },
      { kind: 'text', text: 'Added search to the project list. Results update as you type, and the field has an accessible label. All **12 tests** pass.' },
      { kind: 'tool', name: 'Shell', callId: 's2', status: 'running', startedAt: now - 252000, input: { command: 'pnpm dev', description: 'Restart dev server with search' } },
    ] },
  ];
  const conversations = [
    { id: 'c1', title: 'Add project search', updatedAt: now },
    { id: 'c2', title: 'Explain the authentication flow', updatedAt: now - 3600e3 },
    { id: 'c3', title: 'Refactor the settings page', updatedAt: now - 86400e3 },
    { id: 'c4', title: 'Fix flaky upload test', updatedAt: now - 3 * 86400e3 },
  ];
  const send = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
  window.desktop = {
    state: async () => ({ workspace: 'C:/Projects/acme-web', branch: 'main', elevated: false, platform: 'win32' }),
    selectWorkspace: async () => ({ workspace: 'C:/Projects/acme-web', branch: 'main', elevated: false, platform: 'win32' }),
    closeWorkspace: async () => ({ workspace: undefined, branch: undefined, elevated: false, platform: 'win32' }),
    settings: { open: async () => {}, close: () => {}, post: () => {}, onMessage: () => () => {}, onEvent: () => () => {} },
    computer: { state: async () => ({ controlling: false, stopped: false }), stop: async () => {}, onState: () => () => {} },
  };
  window.acquireVsCodeApi = () => ({ getState: () => undefined, setState: () => {}, postMessage: (m) => setTimeout(() => {
    if (m.type === 'ready') {
      const models = [{ id: 'm', name: 'Example model', kind: 'openai', options: [{ key: 'max_context', value: '200k' }] }];
      send({ type: 'initialState', activeId: 'c1', mode: 'agent', selectedModel: 'm', turns, usedTokens: 68000, personas: [], activePersonaId: 'default', hasProviders: true, runningConvIds: ['c1'], workspaceState: { openTabs: ['c1'], drafts: {} } });
      send({ type: 'modelsFetched', models: ['m'], modelList: models });
      send({ type: 'conversations', list: conversations, activeId: 'c1', runningConvIds: ['c1'] });
      send({ type: 'pendingChanges', changes: [{ path: 'src/ProjectList.tsx', existedBefore: true, added: 42, removed: 8 }] });
    }
  }, 10) });
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname === '/') {
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
      .replace('<script src="renderer.js">', `<script>(${mockHost})();</script><script src="renderer.js">`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); return;
  }
  const file = path.join(dist, path.normalize(url.pathname).replace(/^([\\/])+/, ''));
  if (!file.startsWith(dist) || !fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.woff2') ? 'font/woff2' : 'image/png');
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Desktop preview: http://127.0.0.1:${port}`));
