/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor, AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Captures docs/images/desktop-*.png from the built desktop renderer served by a
// mock web host (origin in OPENCURSOR_DESKTOP_ORIGIN). Sample data only.
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright-core');
const sample = require('./readme-sample.cjs');

const out = path.resolve(__dirname, '../../../docs/images');
const origin = process.env.OPENCURSOR_DESKTOP_ORIGIN || 'http://127.0.0.1:4998';

async function main() {
  await fs.mkdir(out, { recursive: true });
  const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  let executablePath;
  for (const c of exe) { try { await fs.access(c); executablePath = c; break; } catch { /* next */ } }
  const browser = await chromium.launch({ executablePath: process.env.OPENCURSOR_BROWSER || executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 840 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await page.goto(origin + '/');
    await page.waitForTimeout(1500);
    await page.evaluate(sample => {
      document.documentElement.dataset.motion = 'reduced';
      const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
      send(structuredClone(sample.initialState));
      send({ type: 'modelsFetched', models: sample.models.map(m => m.id), modelList: sample.models });
      send({ type: 'conversations', list: sample.conversations });
      send({ type: 'pendingChanges', changes: sample.changes });
    }, sample);
    await page.waitForTimeout(1200);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(out, 'desktop-window.png'), animations: 'disabled' });
    console.log('captured desktop-window');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
