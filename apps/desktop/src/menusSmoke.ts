/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Real-app smoke of the hierarchical desktop menus (run inside `--smoke-test`, isolated profile, no extra windows).
// Pointer moves go through webContents.sendInputEvent (this window only, never the OS mouse).
import { BrowserWindow, WebContentsView } from "electron";
import { startSmokeServer } from "./smoke";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const HELPERS = `const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await wait(60); } };
const menus = () => [...document.querySelectorAll('.dk-menu')];
const rowOf = (label, menu) => [...(menu || menus()[menus().length - 1]).querySelectorAll('[role^="menuitem"]')].find(r => ((r.querySelector('.dk-menu-text') || {}).textContent || '') === label);
const labelsOf = menu => [...menu.querySelectorAll('[role^="menuitem"]')].map(r => (r.querySelector('.dk-menu-text') || {}).textContent || '');
const key = (k) => { const el = document.activeElement; el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); };
const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };`;

export interface MenusSmokeResult { windows: number; root: string[]; flyoutRight: boolean; keyboard: string; diagonal: boolean; filter: boolean; drill: boolean; edge: boolean; windowMenu: string[]; windowIpc: boolean; nativeViewHidden: boolean; viewport: number }

export async function runMenusSmoke(win: BrowserWindow, screenshots: string | undefined): Promise<MenusSmokeResult> {
  const run = <T>(body: string): Promise<T> => win.webContents.executeJavaScript(`(async () => { ${HELPERS}\n${body}\n})()`);
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const shot = async (name: string) => {
    if (!screenshots) return;
    await run(`await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));`);
    await wait(300);
    await fs.mkdir(screenshots, { recursive: true });
    await fs.writeFile(path.join(screenshots, name), (await win.webContents.capturePage()).toPNG());
  };
  const move = (x: number, y: number) => win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(x), y: Math.round(y) });
  const closeMenus = () => run(`for (let i = 0; i < 4 && menus().length; i++) { key('Escape'); await wait(40); } if (menus().length) document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); return true;`);
  const openApp = () => run<boolean>(`document.querySelector('button[data-dk="menu"]').click(); return !!(await until(() => menus().length === 1));`);
  const fail = (message: string): never => { throw new Error(`Desktop menus smoke failed: ${message}`); };
  const size = win.getContentSize();

  // 1. The hamburger holds submenus, not a 35-row list.
  if (!await openApp()) fail("the application menu did not open");
  const root = await run<string[]>(`return labelsOf(menus()[0]);`);
  for (const wanted of ["File", "Edit", "View", "Session", "Window", "Help"]) if (!root.includes(wanted)) fail(`root rows ${JSON.stringify(root)} lack ${wanted}`);
  if (root.length > 12) fail(`the root menu has ${root.length} rows`);
  if (!await run<boolean>(`return [...menus()[0].querySelectorAll('[role="menuitem"]')].filter(r => r.getAttribute('aria-haspopup') === 'menu').length >= 6;`)) fail("File/Edit/View/Session/Window/Help are not submenu rows");

  // 2. Click View: a second menu opens to the right, inside the viewport; Panes opens a third.
  const flyoutRight = await run<boolean>(`
    rowOf('View').click();
    if (!await until(() => menus().length === 2)) return false;
    const [a, b] = menus().map(box);
    const inside = b.left >= a.left && b.right <= innerWidth && b.bottom <= innerHeight && b.top >= 0;
    rowOf('Panes').click();
    const third = await until(() => menus().length === 3);
    return inside && !!third && rowOf('View', menus()[0]).getAttribute('aria-expanded') === 'true';`);
  if (!flyoutRight) fail("View > Panes did not open as nested flyouts inside the viewport");
  await shot("menus-1-flyouts.png");
  await closeMenus();
  if (await run<number>(`return menus().length;`) !== 0) fail("Escape did not close every level");

  // 3. Keyboard only: Down x3 to View, Right, Down to Panes, Right, Down to Changes, Enter toggles the pane.
  if (!await openApp()) fail("the application menu did not reopen");
  const keyboard = await run<string>(`
    const active = () => ((document.getElementById(document.activeElement.getAttribute('aria-activedescendant')) || {}).textContent || '');
    const trace = [];
    for (let i = 0; i < 3; i++) { key('ArrowDown'); await wait(50); }
    trace.push(active());
    if (active().indexOf('View') !== 0) return 'at View: ' + trace.join('|');
    key('ArrowRight'); await wait(120);
    trace.push(menus().length + ':' + active());
    if (menus().length !== 2) return 'after Right: ' + trace.join('|');
    key('ArrowDown'); await wait(40); // Sidebar -> Panes
    trace.push(active());
    key('ArrowRight'); await wait(120);
    trace.push(menus().length + ':' + active());
    if (menus().length !== 3) return 'third level: ' + trace.join('|');
    key('ArrowDown'); await wait(40); // Terminal -> Changes
    trace.push(active());
    key('Enter'); await wait(400);
    const open = !!document.querySelector('section.dk-pane[data-pane="changes"]') && menus().length === 0;
    if (!open) return 'pane: ' + trace.join('|') + ' menus=' + menus().length;
    document.querySelector('button[data-dk-toggle="changes"]').click(); await wait(200);
    return 'ok';`);
  if (keyboard !== "ok") fail(`keyboard navigation View > Panes > Changes did not toggle the pane (${keyboard})`);

  // 4. Diagonal pointer travel across the neighbouring parent row keeps the flyout open (safe triangle).
  if (!await openApp()) fail("the application menu did not reopen for the pointer check");
  const geometry = await run<{ view: { x: number; y: number }; target: { x: number; y: number } } | null>(`
    const v = box(rowOf('View'));
    const start = { x: (v.left + v.right) / 2 - 20, y: (v.top + v.bottom) / 2 };
    return { view: start, target: start };`);
  if (!geometry) fail("no geometry");
  move(geometry!.view.x, geometry!.view.y);
  const opened = await run<boolean>(`return !!(await until(() => menus().length === 2, 2500));`);
  if (!opened) fail("hovering View did not open the flyout");
  const path4 = await run<{ x1: number; y1: number; x2: number; y2: number }>(`
    const f = box(menus()[1]), row = box(rowOf('View', menus()[0]));
    return { x1: (row.left + row.right) / 2 - 20, y1: (row.top + row.bottom) / 2, x2: f.left + 40, y2: f.top + Math.min(f.bottom - f.top - 8, (row.bottom - row.top) * 2 + 60) };`);
  let diagonal = true;
  for (let i = 1; i <= 12 && diagonal; i++) {
    move(path4.x1 + (path4.x2 - path4.x1) * i / 12, path4.y1 + (path4.y2 - path4.y1) * i / 12);
    await wait(25);
    diagonal = await run<boolean>(`return menus().length === 2;`);
  }
  await wait(450); // longer than the grace period
  diagonal = diagonal && await run<boolean>(`return menus().length === 2 && rowOf('View', menus()[0]).getAttribute('aria-expanded') === 'true';`);
  if (!diagonal) fail("the flyout closed while the pointer travelled diagonally towards it");
  await closeMenus();

  // 5. The sidebar Filter menu: Group by is a submenu with the current value as its hint.
  const filter = await run<boolean>(`
    document.querySelector('button[aria-label="Filter and sort"]').click();
    if (!await until(() => menus().length === 1)) return false;
    const rows = labelsOf(menus()[0]);
    if (!['Group by', 'Forks', 'Sort by'].every(l => rows.includes(l))) return false;
    rowOf('Group by').click();
    if (!await until(() => menus().length === 2)) return false;
    const names = labelsOf(menus()[1]);
    return ['Date', 'Status', 'None'].every(l => names.includes(l));`);
  if (!filter) fail("Filter and sort did not offer Group by / Forks / Sort by submenus");
  await shot("menus-2-filter.png");
  await closeMenus();

  // 5b. Window submenu: Minimize / Maximize / Close rows are enabled, and the IPC channel behind them exists and validates its input
  // (the real minimize / maximize / close are not fired here: they would hide or close the smoke window; applyWindowAction is unit tested).
  if (!await openApp()) fail("the application menu did not reopen for the Window check");
  const windowMenu = await run<string[]>(`
    rowOf('Window').click();
    if (!await until(() => menus().length === 2)) return [];
    return [...menus()[1].querySelectorAll('[role^="menuitem"]')].map(r => ((r.querySelector('.dk-menu-text') || {}).textContent || '') + (r.getAttribute('aria-disabled') === 'true' ? ':disabled' : ''));`);
  for (const wanted of ["Minimize", "Maximize / Restore", "Quit OpenCursor", "Full screen", "Zoom"]) if (!windowMenu.includes(wanted)) fail(`Window submenu rows ${JSON.stringify(windowMenu)} lack an enabled "${wanted}"`);
  await shot("menus-4-window.png");
  await closeMenus();
  const windowIpc = await run<boolean>(`
    try { await window.desktop.system.windowAction('bogus'); return false; } catch (error) { return /must be one of/i.test(String(error && error.message || error)); }`);
  if (!windowIpc) fail("system.windowAction has no handler behind it, or accepted an unknown action");
  // Valid actions are not fired here: a hidden window reports isMaximized late, so maximize would leave it maximized for later checks (applyWindowAction is unit tested).

  // 5c. A flyout over the browser pane: the native view hides while any level is open and comes back after.
  const page = await startSmokeServer();
  let nativeViewHidden = false, viewport = 0;
  try {
    const nativeView = () => win.contentView.children.find((child): child is WebContentsView => child instanceof WebContentsView && child.webContents.getURL().startsWith(page.url));
    await run(`
      document.querySelector('button[data-dk-toggle="browser"]').click();
      await until(() => document.querySelector('section.dk-pane[data-pane="browser"]'));
      const input = document.querySelector('input[aria-label="Address"]'); input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(page.url)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return true;`);
    const waitFor = async (check: () => boolean, ms = 12000) => { for (let waited = 0; waited < ms; waited += 80) { if (check()) return true; await wait(80); } return false; };
    if (!await waitFor(() => !!nativeView()?.getVisible())) fail("the browser pane's native view never became visible");
    if (!await openApp()) fail("the application menu did not open over the browser pane");
    await run(`rowOf('View').click(); await until(() => menus().length === 2); rowOf('Panes').click(); await until(() => menus().length === 3); return true;`);
    nativeViewHidden = await waitFor(() => nativeView()?.getVisible() === false, 4000);
    // Hiding the native view must not dismiss the menu levels that caused it.
    if (await run<number>(`await wait(500); return menus().length;`) !== 3) fail("the flyout levels closed when the native browser view was hidden");
    await shot("menus-5-flyout-over-browser.png");
    await closeMenus();
    const back = await waitFor(() => nativeView()?.getVisible() === true, 4000);
    if (!nativeViewHidden || !back) fail(`the native browser view was not hidden under the flyout (hidden=${nativeViewHidden}, restored=${back})`);
    // Browser options > Viewport is a submenu of radios.
    viewport = await run<number>(`
      document.querySelector('button[aria-label="Browser options"]').click();
      if (!await until(() => menus().length === 1)) return -1;
      const row = rowOf('Viewport');
      if (!row || row.getAttribute('aria-haspopup') !== 'menu') return -2;
      row.click();
      if (!await until(() => menus().length === 2)) return -3;
      return menus()[1].querySelectorAll('[role="menuitemradio"]').length;`);
    await shot("menus-6-viewport.png");
    await closeMenus();
    if (viewport !== 4) fail(`Browser options > Viewport did not open four presets (${viewport})`);
  } finally {
    await run(`const t = document.querySelector('button[data-dk-toggle="browser"]'); if (t && t.getAttribute('aria-pressed') === 'true') t.click(); return true;`).catch(() => undefined);
    await closeMenus().catch(() => undefined);
    await page.close();
  }

  // 6. Edge placement and drill-in on a narrow window (<= 560px).
  win.setContentSize(700, 700);
  await wait(400);
  const edge = await run<boolean>(`
    document.querySelector('button[data-dk="menu"]').click();
    if (!await until(() => menus().length === 1)) return false;
    rowOf('View').click();
    if (!await until(() => menus().length === 2)) return false;
    const b = box(menus()[1]);
    return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight;`);
  await closeMenus();
  if (!edge) fail("the View flyout left the viewport at 700px");
  // The window cannot get narrower than 600px, but zoom shrinks the CSS viewport the same way.
  win.setContentSize(600, 700);
  win.webContents.setZoomFactor(1.4);
  await wait(600);
  const drill = await run<boolean>(`
    document.querySelector('button[data-dk="menu"]').click();
    if (!await until(() => menus().length === 1)) return false;
    rowOf('File').click();
    await wait(120);
    if (menus().length !== 1 || !menus()[0].querySelector('[data-back]')) return false;
    if (!labelsOf(menus()[0]).includes('New chat')) return false;
    return true;`);
  if (drill) await shot("menus-3-drill.png");
  const back = drill && await run<boolean>(`menus()[0].querySelector('[data-back]').click(); await wait(120); return menus().length === 1 && labelsOf(menus()[0]).includes('Edit');`);
  await closeMenus();
  win.webContents.setZoomFactor(1);
  win.setContentSize(size[0], size[1]);
  await wait(400);
  if (!drill || !back) fail("narrow window did not use drill-in navigation");

  const windows = BrowserWindow.getAllWindows().length;
  if (windows !== 1) fail(`menus opened extra windows (${windows})`);
  return { windows, root, flyoutRight, keyboard, diagonal, filter, drill: drill && back, edge, windowMenu, windowIpc, nativeViewHidden, viewport };
}
