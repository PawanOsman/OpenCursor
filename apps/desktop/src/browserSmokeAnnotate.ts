/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { clipboard, nativeImage, type BrowserWindow } from "electron";

/**
 * Real-app exercise of every annotate control (14 tools, undo, redo, clear, Copy, Save, Add to chat). The drawing surface is a canvas on a
 * frozen capture of the page, so the checks read two things: the overlay state the canvas exposes (data-objects / data-types / data-crop)
 * and the pixels of the exported image, which Save writes into a folder chosen by a test hook instead of a native dialog.
 */
export interface AnnotateSmokeContext {
  win: BrowserWindow;
  run<T>(body: string): Promise<T>;
  check(ok: unknown, message: string): void;
  wait(ms: number): Promise<void>;
  saveDir: string;
  shots?: string;
  /** CSS rectangles (page coordinates) of elements to aim blur / zoom at. */
  pageRect(selector: string): Promise<{ x: number; y: number; width: number; height: number; innerWidth: number }>;
}

interface Bmp { width: number; height: number; data: Buffer }
interface Box { count: number; minX: number; minY: number; maxX: number; maxY: number }
interface Rect { x: number; y: number; width: number; height: number }

const ANN = `
const surface = () => document.querySelector('.dk-ann-surface');
const canvas = () => document.querySelector('.dk-ann-canvas');
const footerBtn = label => document.querySelector('.dk-browser-footer button[aria-label^="' + label + '"]');
const textBtn = text => [...document.querySelectorAll('.dk-browser-footer button')].find(b => b.textContent === text);
const setFit = (w, h) => { window.__annFit = { w, h }; };
const fitNow = () => { const FIT = window.__annFit; const r = canvas().getBoundingClientRect(); const s = Math.min(r.width / FIT.w, r.height / FIT.h); return { r, s, ox: (r.width - FIT.w * s) / 2, oy: (r.height - FIT.h * s) / 2 }; };
const pointer = async (pts) => {
  const c = canvas(); c.setPointerCapture = () => {}; c.releasePointerCapture = () => {};
  const f = fitNow();
  const ev = (type, p) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: f.r.left + p.x * f.s + f.ox, clientY: f.r.top + p.y * f.s + f.oy, button: 0, pointerId: 1, isPrimary: true }));
  ev('pointerdown', pts[0]); await wait(50);
  for (const p of pts.slice(1, -1)) { ev('pointermove', p); await wait(40); }
  if (pts.length > 1) { ev('pointermove', pts[pts.length - 1]); await wait(40); }
  ev('pointerup', pts[pts.length - 1]); await wait(120);
};
const state = () => { const s = surface(); return s ? { objects: Number(s.dataset.objects), types: s.dataset.types, crop: s.dataset.crop || '', tool: s.dataset.tool } : null; };
const selectTool = async (label) => { footerBtn(label).click(); await wait(150); };
`;

const diffBox = (a: Bmp, b: Bmp, region?: Rect): Box => {
  const out: Box = { count: 0, minX: Infinity, minY: Infinity, maxX: -1, maxY: -1 };
  if (a.width !== b.width || a.height !== b.height) return { ...out, count: -1 };
  const x0 = Math.max(0, Math.floor(region?.x ?? 0)), y0 = Math.max(0, Math.floor(region?.y ?? 0));
  const x1 = Math.min(a.width, Math.ceil((region?.x ?? 0) + (region?.width ?? a.width))), y1 = Math.min(a.height, Math.ceil((region?.y ?? 0) + (region?.height ?? a.height)));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * a.width + x) * 4;
    if (Math.abs(a.data[i] - b.data[i]) > 10 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 10 || Math.abs(a.data[i + 2] - b.data[i + 2]) > 10) {
      out.count++; if (x < out.minX) out.minX = x; if (y < out.minY) out.minY = y; if (x > out.maxX) out.maxX = x; if (y > out.maxY) out.maxY = y;
    }
  }
  return out;
};
const pixel = (b: Bmp, x: number, y: number): [number, number, number] => { const i = (Math.round(y) * b.width + Math.round(x)) * 4; return [b.data[i + 2], b.data[i + 1], b.data[i]]; };

export async function runAnnotateSuite(ctx: AnnotateSmokeContext): Promise<Record<string, unknown>> {
  const { run, check, wait } = ctx;
  ctx.win.focus(); ctx.win.webContents.focus();
  await fs.mkdir(ctx.saveDir, { recursive: true });
  const R = <T>(body: string) => run<T>(`${ANN}\n${body}`);
  const shot = async (name: string) => { if (ctx.shots) { await fs.mkdir(ctx.shots, { recursive: true }); await wait(250); await fs.writeFile(path.join(ctx.shots, name), (await ctx.win.webContents.capturePage()).toPNG()); } };

  const exportNow = async (): Promise<Bmp> => {
    const before = new Set(await fs.readdir(ctx.saveDir));
    await R(`textBtn('Save').click(); await wait(100);`);
    const started = Date.now();
    for (;;) {
      const fresh = (await fs.readdir(ctx.saveDir)).filter(f => !before.has(f));
      if (fresh.length) {
        const image = nativeImage.createFromPath(path.join(ctx.saveDir, fresh[0]));
        const size = image.getSize();
        if (size.width > 0) return { width: size.width, height: size.height, data: image.toBitmap() };
      }
      check(Date.now() - started < 8000, "Save did not write an image through the test hook");
      await wait(100);
    }
  };
  const clearAll = async () => {
    await R(`const b = footerBtn('Clear all'); if (b && !b.disabled) { b.click(); await wait(150); }`);
    const s = await R<{ objects: number; crop: string }>(`return state();`);
    check(s.objects === 0 && s.crop === "", `Clear all left ${JSON.stringify(s)}`);
  };
  const stateOf = () => R<{ objects: number; types: string; crop: string; tool: string }>(`return state();`);

  // ------------------------------------------------------------ open annotate, freeze the page with the first drawing tool
  await R(`const b = pane("browser").querySelector('button[aria-label="Annotate the page"]'); b.click(); await until(() => document.querySelector('.dk-browser-footer'));`);
  const bar = await R<{ toolbar: boolean; tools: number; names: string[] }>(`const f = document.querySelector('.dk-browser-footer'); const bs = f ? [...f.querySelectorAll('button[aria-label*="("]')] : []; return { toolbar: !!f && !!f.querySelector('[role="toolbar"]'), tools: bs.length, names: bs.map(b => b.getAttribute('aria-label')) };`);
  check(bar.toolbar && bar.tools === 16, `annotate toolbar should have 14 tools + undo + redo: ${JSON.stringify(bar)}`);
  check(!(await R<boolean>(`return !!document.querySelector('.dk-browser-notice');`)), "a stale browser notice is still visible over the page while annotating");
  await R(`footerBtn('Pen').click(); await until(() => canvas());`);
  const baseline = await exportNow();
  check(baseline.width > 200 && baseline.height > 100, `baseline export ${baseline.width}x${baseline.height}`);
  await R(`setFit(${baseline.width}, ${baseline.height});`);
  if (ctx.shots) await fs.copyFile(path.join(ctx.saveDir, (await fs.readdir(ctx.saveDir)).sort()[0]), path.join(ctx.shots, "browser-annotate-baseline.png")).catch(() => undefined);
  const page = await ctx.pageRect("h1");
  // The agent emulates its own viewport, so the page's innerWidth is not the width of the pane's capture; the capture is the pane at the window's pixel ratio.
  const factor = await R<number>(`return window.devicePixelRatio || 1;`);
  const h1: Rect = { x: page.x * factor, y: page.y * factor, width: page.width * factor, height: page.height * factor };
  const W = baseline.width, H = baseline.height;
  // A free area for shapes that does not depend on the content.
  const free = { x: W * 0.55, y: H * 0.45, w: W * 0.35, h: H * 0.4 };
  const results: Record<string, unknown> = { image: `${W}x${H}`, scale: Number(factor.toFixed(2)) };
  const inside = (box: Box, region: Rect, pad: number) => box.count > 0 && box.minX >= region.x - pad && box.minY >= region.y - pad && box.maxX <= region.x + region.width + pad && box.maxY <= region.y + region.height + pad;
  const gestureBox = (pts: { x: number; y: number }[]): Rect => {
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  };
  const drawn = async (label: string, tool: string, pts: { x: number; y: number }[], expectType: string, pad: number, bound?: Rect): Promise<{ box: Box; bmp: Bmp }> => {
    await clearAll();
    await selectToolByLabel(tool);
    await R(`await pointer(${JSON.stringify(pts)});`);
    const s = await stateOf();
    check(s.objects === 1 && s.types === expectType, `${label}: overlay state ${JSON.stringify(s)}`);
    let bmp = await exportNow();
    let box = diffBox(baseline, bmp);
    // The page behind the overlay can repaint once (a hover or caret state): look again before calling it a misplaced mark.
    if (!inside(box, bound ?? gestureBox(pts), pad)) { await wait(400); bmp = await exportNow(); box = diffBox(baseline, bmp); }
    check(inside(box, bound ?? gestureBox(pts), pad), `${label}: changed pixels ${JSON.stringify(box)} are not inside the gesture ${JSON.stringify(bound ?? gestureBox(pts))}`);
    return { box, bmp };
  };
  const selectToolByLabel = async (label: string) => { await R(`await selectTool(${JSON.stringify(label)});`); const s = await stateOf(); check(s.tool.length > 0, `no surface for ${label}`); };

  // ------------------------------------------------------------ pointer: element picker, no canvas
  await R(`await selectTool('Select element');`);
  const pointerState = await R<{ checked: string | null; canvas: boolean }>(`return { checked: footerBtn('Select element').getAttribute('aria-checked'), canvas: !!canvas() };`);
  check(pointerState.checked === "true" && !pointerState.canvas, `pointer tool should release the frozen canvas: ${JSON.stringify(pointerState)}`);
  await R(`await selectTool('Pen'); await until(() => canvas());`);
  check(await R<boolean>(`return !!canvas();`), "choosing a drawing tool again should show the canvas");

  // ------------------------------------------------------------ freehand and lines
  const pen = [0, 0.15, 0.3, 0.45, 0.6, 0.8, 1].map((t, i) => ({ x: free.x + t * free.w, y: free.y + 20 + (i % 2) * 18 }));
  await drawn("pen", "Pen", pen, "pen", 12);
  await drawn("highlighter", "Highlighter", [{ x: free.x, y: free.y + 60 }, { x: free.x + free.w * 0.5, y: free.y + 62 }, { x: free.x + free.w, y: free.y + 60 }], "highlighter", 14);
  // A colour change reaches the export: a blue line has a blue-dominant centre.
  await R(`footerBtn('Line').click(); await wait(100); document.querySelector('.dk-browser-footer [aria-label="Color #3b82f6"]').click(); await wait(100);`);
  const line = [{ x: free.x, y: free.y + 100 }, { x: free.x + free.w, y: free.y + 100 }];
  const lineOut = await drawn("line", "Line", line, "line", 8);
  const mid = pixel(lineOut.bmp, (line[0].x + line[1].x) / 2, line[0].y);
  check(mid[2] > mid[0] + 60, `line colour should be blue, centre pixel is ${mid}`);
  await R(`document.querySelector('.dk-browser-footer [aria-label="Color #ef4444"]').click(); await wait(100);`);
  const arrow = [{ x: free.x, y: free.y + 140 }, { x: free.x + free.w * 0.8, y: free.y + 140 }];
  const arrowOut = await drawn("arrow", "Arrow", arrow, "arrow", 30);
  // The head is a wing beyond the shaft's thickness near the tip.
  check(diffBox(baseline, arrowOut.bmp, { x: arrow[1].x - 14, y: arrow[1].y - 12, width: 14, height: 24 }).count > diffBox(baseline, arrowOut.bmp, { x: arrow[0].x + 20, y: arrow[0].y - 12, width: 14, height: 24 }).count, "arrow head should add pixels near the tip");

  // ------------------------------------------------------------ rectangle / ellipse (+ fill)
  const box1 = [{ x: free.x + 10, y: free.y + 10 }, { x: free.x + 150, y: free.y + 90 }];
  const rect = await drawn("rectangle", "Rectangle", box1, "rect", 6);
  const cx = (box1[0].x + box1[1].x) / 2, cy = (box1[0].y + box1[1].y) / 2;
  check(diffBox(baseline, rect.bmp, { x: cx - 5, y: cy - 5, width: 10, height: 10 }).count === 0, "an unfilled rectangle must leave its centre untouched");
  check(diffBox(baseline, rect.bmp, { x: box1[0].x - 4, y: cy - 4, width: 8, height: 8 }).count > 0, "the rectangle edge was not drawn");
  await R(`const fill = [...document.querySelectorAll('.dk-ann-check input')].find(i => i.parentElement.textContent.includes('Fill')); fill.click(); await wait(100);`);
  const filled = await drawn("filled rectangle", "Rectangle", box1, "rect", 6);
  check(diffBox(baseline, filled.bmp, { x: cx - 5, y: cy - 5, width: 10, height: 10 }).count > 20, "Fill should tint the rectangle interior");
  const ellipse = await drawn("ellipse", "Ellipse", box1, "ellipse", 6);
  check(diffBox(baseline, ellipse.bmp, { x: box1[0].x - 2, y: box1[0].y - 2, width: 10, height: 10 }).count < diffBox(baseline, filled.bmp, { x: box1[0].x - 2, y: box1[0].y - 2, width: 10, height: 10 }).count, "an ellipse must not paint the bounding box corner like a rectangle does");
  await R(`const fill = [...document.querySelectorAll('.dk-ann-check input')].find(i => i.parentElement.textContent.includes('Fill')); if (fill && fill.checked) fill.click(); await wait(100);`);

  // ------------------------------------------------------------ step badges, stamp, text
  await clearAll();
  await selectToolByLabel("Step number");
  const stepA = { x: free.x + 30, y: free.y + 40 }, stepB = { x: free.x + 120, y: free.y + 40 };
  await R(`await pointer([${JSON.stringify(stepA)}]); await pointer([${JSON.stringify(stepB)}]);`);
  check((await stateOf()).types === "step,step", `two step badges expected: ${JSON.stringify(await stateOf())}`);
  const steps = await exportNow();
  check(diffBox(baseline, steps, { x: stepA.x - 25, y: stepA.y - 25, width: 50, height: 50 }).count > 100 && diffBox(baseline, steps, { x: stepB.x - 25, y: stepB.y - 25, width: 50, height: 50 }).count > 100, "step badges were not painted at the clicked points");
  // Undo / redo / clear.
  await R(`footerBtn('Undo').click(); await wait(120);`);
  check((await stateOf()).objects === 1, "Undo should remove the last step");
  await R(`footerBtn('Redo').click(); await wait(120);`);
  check((await stateOf()).objects === 2, "Redo should bring it back");
  await R(`footerBtn('Clear all').click(); await wait(120);`);
  check((await stateOf()).objects === 0 && await R<boolean>(`return footerBtn('Clear all').disabled;`), "Clear all should empty the overlay and disable itself");
  await R(`footerBtn('Undo').click(); await wait(120);`);
  check((await stateOf()).objects === 2, "Undo after Clear all should restore the objects");

  await clearAll();
  await selectToolByLabel("Stamp");
  const listed = await R<number>(`await until(() => document.querySelector('.dk-ann-stamps')); return document.querySelectorAll('.dk-ann-stamps [role="option"]').length;`);
  check(listed >= 20, `stamp palette has ${listed} entries`);
  await R(`[...document.querySelectorAll('.dk-ann-stamps [role="option"]')].find(b => b.textContent === '★').click(); await wait(150);`);
  const stampAt = { x: free.x + 60, y: free.y + 60 };
  await R(`await pointer([${JSON.stringify(stampAt)}]);`);
  check((await stateOf()).types === "stamp", `stamp state ${JSON.stringify(await stateOf())}`);
  const stamped = diffBox(baseline, await exportNow());
  check(stamped.count > 80 && stamped.minX >= stampAt.x - 40 && stamped.maxX <= stampAt.x + 40, `the stamp glyph was not painted at the click: ${JSON.stringify(stamped)} (click ${JSON.stringify(stampAt)})`);

  await clearAll();
  await selectToolByLabel("Text");
  const textAt = { x: free.x + 20, y: free.y + 20 };
  await R(`await pointer([${JSON.stringify(textAt)}]); const ta = await until(() => document.querySelector('textarea[aria-label="Annotation text"]'));
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(ta, 'Hello annotate'); ta.dispatchEvent(new Event('input', { bubbles: true })); await wait(100); ta.blur(); await wait(200);`);
  for (let i = 0; i < 30 && (await stateOf()).types !== "text"; i++) await new Promise(r => setTimeout(r, 100)); // the blur commit can lag on a loaded machine
  check((await stateOf()).types === "text", `text state ${JSON.stringify(await stateOf())}`);
  const text = diffBox(baseline, await exportNow());
  check(text.count > 150 && text.minX >= textAt.x - 6 && text.minY >= textAt.y - 6 && text.maxX > textAt.x + 60, `text pixels ${JSON.stringify(text)}`);
  results.textBox = text.maxX - text.minX;

  // ------------------------------------------------------------ blur (pixelate + solid)
  const target = { x: h1.x + 2, y: h1.y + 2, width: Math.min(h1.width, W * 0.6) - 4, height: h1.height - 4 };
  const blurPts = [{ x: target.x, y: target.y }, { x: target.x + target.width, y: target.y + target.height }];
  const blurOut = await drawn("blur", "Blur / redact", blurPts, "blur", 2);
  check(blurOut.box.count > 50, `pixelate changed only ${blurOut.box.count} pixels over the heading text`);
  check(diffBox(baseline, blurOut.bmp, { x: 0, y: 0, width: W, height: Math.max(0, target.y - 2) }).count === 0, "blur must not touch pixels above its rectangle");
  await R(`const solid = [...document.querySelectorAll('.dk-ann-check input')].find(i => i.parentElement.textContent.includes('Solid black')); solid.click(); await wait(100);`);
  const solidOut = await drawn("solid redaction", "Blur / redact", blurPts, "blur", 2);
  const solidInner = { x: target.x + 3, y: target.y + 3, width: target.width - 6, height: target.height - 6 };
  let nonBlack = 0;
  for (let y = Math.ceil(solidInner.y); y < solidInner.y + solidInner.height; y += 2) for (let x = Math.ceil(solidInner.x); x < solidInner.x + solidInner.width; x += 2) { const p = pixel(solidOut.bmp, x, y); if (p[0] + p[1] + p[2] > 30) nonBlack++; }
  check(nonBlack === 0, `solid redaction left ${nonBlack} lighter samples`);
  await R(`const solid = [...document.querySelectorAll('.dk-ann-check input')].find(i => i.parentElement.textContent.includes('Solid black')); if (solid.checked) solid.click(); await wait(100);`);
  results.blurPixels = blurOut.box.count;

  // ------------------------------------------------------------ zoom callout
  const zc = { x: h1.x + Math.min(h1.width, W * 0.6) / 2, y: h1.y + h1.height / 2 }, zr = Math.max(40, h1.height * 0.9);
  const zoomOut = await drawn("zoom", "Zoom callout", [zc, { x: zc.x + zr, y: zc.y }], "zoom", 8, { x: zc.x - zr, y: zc.y - zr, width: zr * 2, height: zr * 2 });
  check(zoomOut.box.count > 200, `zoom callout changed only ${zoomOut.box.count} pixels`);
  results.zoomPixels = zoomOut.box.count;

  // ------------------------------------------------------------ eraser
  await clearAll();
  await selectToolByLabel("Rectangle");
  await R(`await pointer(${JSON.stringify(box1)});`);
  await R(`await selectTool('Eraser'); await pointer([${JSON.stringify({ x: box1[0].x, y: (box1[0].y + box1[1].y) / 2 })}]);`);
  check((await stateOf()).objects === 0, `eraser did not remove the rectangle: ${JSON.stringify(await stateOf())}`);
  check(diffBox(baseline, await exportNow()).count === 0, "after erasing, the export should equal the untouched page");

  // ------------------------------------------------------------ crop
  await clearAll();
  await selectToolByLabel("Crop");
  const crop = [{ x: Math.round(W * 0.1), y: Math.round(H * 0.1) }, { x: Math.round(W * 0.6), y: Math.round(H * 0.5) }];
  await R(`await pointer(${JSON.stringify(crop)});`);
  const cropState = await stateOf();
  check(cropState.crop.split(",").length === 4, `crop state ${JSON.stringify(cropState)}`);
  const cropped = await exportNow();
  const [, , cw, ch] = cropState.crop.split(",").map(Number);
  check(Math.abs(cropped.width - cw) <= 1 && Math.abs(cropped.height - ch) <= 1 && cropped.width < W && cropped.height < H, `cropped export ${cropped.width}x${cropped.height} vs crop ${cw}x${ch}`);
  await R(`footerBtn('Clear all').click(); await wait(150);`);
  check((await stateOf()).crop === "" && (await exportNow()).width === W, "Clear all should drop the crop");
  results.crop = `${cw}x${ch}`;

  // ------------------------------------------------------------ Copy and Add to chat
  await clearAll();
  await selectToolByLabel("Rectangle");
  await R(`await pointer(${JSON.stringify(box1)});`);
  ctx.win.focus(); ctx.win.webContents.focus();
  // The smoke uses the real system clipboard, so any text the user had there is put back afterwards (an image already on the clipboard cannot be restored through this API).
  const savedText = await clipboard.readText().catch(() => "");
  clipboard.clear();
  // The clipboard API demands a real user activation, so this click is delivered as input events to the app window (not the OS).
  const copyAt = await R<{ x: number; y: number }>(`const r = textBtn('Copy').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };`);
  ctx.win.webContents.sendInputEvent({ type: "mouseMove", x: copyAt.x, y: copyAt.y });
  ctx.win.webContents.sendInputEvent({ type: "mouseDown", x: copyAt.x, y: copyAt.y, button: "left", clickCount: 1 });
  ctx.win.webContents.sendInputEvent({ type: "mouseUp", x: copyAt.x, y: copyAt.y, button: "left", clickCount: 1 });
  await wait(800);
  const clip = (await clipboard.read()).find(item => item.types.includes("image/png"));
  const notice = await R<string>(`const n = document.querySelector('.dk-ann-notice'); return n ? n.textContent : '';`);
  check(clip, `Copy put no image on the clipboard (notice "${notice}", types ${JSON.stringify((await clipboard.read()).map(i => i.types))}, focused ${ctx.win.isFocused()})`);
  const copied = nativeImage.createFromBuffer(Buffer.from(await (await clip!.getType("image/png")).arrayBuffer()));
  const copiedSize = copied.getSize();
  clipboard.clear();
  if (savedText) await clipboard.writeText(savedText);
  check(copiedSize.width === W && copiedSize.height === H, `clipboard image ${copiedSize.width}x${copiedSize.height} should match the export ${W}x${H}`);
  const copiedBox = diffBox(baseline, { width: copiedSize.width, height: copiedSize.height, data: copied.toBitmap() });
  check(inside(copiedBox, gestureBox(box1), 6), `copied image differs from the page outside the rectangle: ${JSON.stringify(copiedBox)}`);
  results.copied = true;
  const imagesBefore = await R<number>(`return document.querySelectorAll('img[src^="data:image/"]').length;`);
  await R(`textBtn('Add to chat').click(); await wait(500);`);
  const imagesAfter = await R<number>(`return document.querySelectorAll('img[src^="data:image/"]').length;`);
  check(imagesAfter > imagesBefore, `annotated image was not attached to the composer (${imagesBefore} -> ${imagesAfter})`);
  await shot("browser-annotate.png");
  results.tools = bar.tools;
  results.saved = (await fs.readdir(ctx.saveDir)).length;
  return results;
}
