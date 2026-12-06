/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor, AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Captures the README screenshots into docs/images from the UI preview.
// Run `pnpm run compile` and `pnpm run preview:ui` first. Sample data only.
// OPENCURSOR_PREVIEW_ORIGIN and OPENCURSOR_BROWSER override local defaults.
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright-core');
const sample = require('./readme-sample.cjs');

const out = path.resolve(__dirname, '../../../docs/images');
const origin = process.env.OPENCURSOR_PREVIEW_ORIGIN || 'http://127.0.0.1:4173';

async function executable() {
  if (process.env.OPENCURSOR_BROWSER) return process.env.OPENCURSOR_BROWSER;
  for (const candidate of [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ]) { try { await fs.access(candidate); return candidate; } catch { /* next */ } }
  throw new Error('Set OPENCURSOR_BROWSER to an installed Chrome or Edge executable.');
}

const shots = [
  { name: 'chat-dark', url: '/sidebar?state=conversation&theme=dark', width: 470, height: 760 },
  { name: 'workflow-dark', url: '/sidebar?state=workflow&theme=dark', width: 470, height: 760 },
  { name: 'settings-dark', url: '/settings?theme=dark', width: 1180, height: 760 },
  { name: 'menu-plus', url: '/sidebar?state=conversation&theme=dark', width: 470, height: 760, act: async page => {
    await page.locator('[aria-label="Add context"], .attachment-trigger, button[aria-haspopup="menu"]').first().click();
    await page.waitForTimeout(400);
  } },
  { name: 'menu-slash', url: '/sidebar?state=welcome&theme=dark', width: 470, height: 760, act: async page => {
    await page.locator('.composer-editor, [contenteditable="true"]').first().click();
    await page.keyboard.type('/');
    await page.waitForTimeout(500);
  } },
];

async function main() {
  await fs.mkdir(out, { recursive: true });
  const only = process.argv.slice(2);
  const browser = await chromium.launch({ executablePath: await executable(), headless: true });
  try {
    for (const shot of shots) {
      if (only.length && !only.includes(shot.name)) continue;
      const page = await browser.newPage({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      await page.goto(origin + shot.url);
      await page.waitForTimeout(1200);
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(sample => {
        const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
        const welcome = location.search.includes('state=welcome');
        if (location.pathname === '/settings') {
          send({ type: 'modelsFetched', models: sample.models.map(m => m.id), modelList: sample.models });
          send({ type: 'loadSettings', settings: { model: sample.models[0].id, enableWorkspaceContext: true, enableFileReading: true, enableTerminalSuggestions: true } });
          return;
        }
        const state = structuredClone(sample.initialState);
        if (welcome) { state.activeId = undefined; state.turns = []; state.workspaceState = { openTabs: [], drafts: {} }; }
        send(state);
        send({ type: 'modelsFetched', models: sample.models.map(m => m.id), modelList: sample.models });
        send({ type: 'conversations', list: sample.conversations });
        if (!welcome) send({ type: 'pendingChanges', changes: sample.changes });
        if (location.search.includes('state=workflow')) send({ type: 'workflowState', queues: { p: sample.queue }, goals: { p: sample.goal } });
      }, sample);
      await page.waitForTimeout(700);
      if (shot.act) await shot.act(page);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(out, `${shot.name}.png`), animations: 'disabled' });
      await page.close();
      console.log('captured', shot.name);
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
