/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import {
  annotatedName, annReducer, canRedo, canUndo, clampRectTo, DEFAULT_STYLE, exportGeometry, fitImage, hitTest, initialAnn, normRect, renumberSteps,
  simplifyStroke, toImage, toScreen, UNDO_LIMIT, type AnnObject, type AnnState, type NewObject,
} from "./annotateModel";

const add = (s: AnnState, object: NewObject) => annReducer(s, { type: "add", object });
const step = (x: number, y: number): NewObject => ({ type: "step", at: { x, y }, n: 0, style: DEFAULT_STYLE });
const rect = (x: number, y: number, w: number, h: number, fill = false): NewObject => ({ type: "rect", rect: { x, y, width: w, height: h }, style: { ...DEFAULT_STYLE, fill } });

describe("reducer", () => {
  it("adds objects with increasing ids and clears redo", () => {
    let s = add(initialAnn(), rect(0, 0, 10, 10));
    s = add(s, rect(5, 5, 10, 10));
    expect(s.objects.map(o => o.id)).toEqual([1, 2]);
    s = annReducer(s, { type: "undo" });
    expect(canRedo(s)).toBe(true);
    s = add(s, rect(1, 1, 5, 5));
    expect(canRedo(s)).toBe(false);
    expect(s.objects.map(o => o.id)).toEqual([1, 3]);
  });
  it("undo and redo walk the history", () => {
    let s = add(add(initialAnn(), rect(0, 0, 10, 10)), rect(1, 1, 10, 10));
    s = annReducer(s, { type: "undo" });
    expect(s.objects).toHaveLength(1);
    s = annReducer(s, { type: "undo" });
    expect(s.objects).toHaveLength(0);
    expect(canUndo(s)).toBe(false);
    expect(annReducer(s, { type: "undo" })).toBe(s);
    s = annReducer(annReducer(s, { type: "redo" }), { type: "redo" });
    expect(s.objects).toHaveLength(2);
    expect(annReducer(s, { type: "redo" })).toBe(s);
  });
  it("clear is undoable and removes the crop", () => {
    let s = annReducer(add(initialAnn(), rect(0, 0, 10, 10)), { type: "crop", rect: { x: 0, y: 0, width: 5, height: 5 } });
    s = annReducer(s, { type: "clear" });
    expect(s.objects).toEqual([]);
    expect(s.crop).toBeUndefined();
    expect(annReducer(s, { type: "undo" }).objects).toHaveLength(1);
    expect(annReducer(initialAnn(), { type: "clear" }).undo).toHaveLength(0);
  });
  it("live updates do not add undo steps; commits do", () => {
    let s = add(initialAnn(), rect(0, 0, 10, 10));
    const depth = s.undo.length;
    s = annReducer(s, { type: "update", id: 1, patch: { rect: { x: 0, y: 0, width: 20, height: 20 } } });
    expect(s.undo).toHaveLength(depth);
    s = annReducer(s, { type: "update", id: 1, patch: { rect: { x: 0, y: 0, width: 30, height: 30 } }, commit: true });
    expect(s.undo).toHaveLength(depth + 1);
    expect(annReducer(s, { type: "update", id: 99, patch: {} })).toBe(s);
  });
  it("keeps at most UNDO_LIMIT steps", () => {
    let s = initialAnn();
    for (let i = 0; i < UNDO_LIMIT + 20; i++) s = add(s, rect(i, 0, 5, 5));
    expect(s.undo).toHaveLength(UNDO_LIMIT);
  });
});

describe("step numbering", () => {
  it("numbers steps in drawing order and renumbers after a removal", () => {
    let s = add(add(add(initialAnn(), step(1, 1)), rect(0, 0, 9, 9)), step(2, 2));
    s = add(s, step(3, 3));
    expect(s.objects.filter(o => o.type === "step").map(o => (o as { n: number }).n)).toEqual([1, 2, 3]);
    s = annReducer(s, { type: "remove", id: 1 });
    expect(s.objects.filter(o => o.type === "step").map(o => (o as { n: number }).n)).toEqual([1, 2]);
    expect(renumberSteps([]).length).toBe(0);
  });
});

describe("hitTest", () => {
  it("finds outlines but not the inside of an unfilled rectangle", () => {
    const s = add(initialAnn(), rect(10, 10, 100, 60));
    expect(hitTest(s.objects, { x: 10, y: 40 })).toBe(1);
    expect(hitTest(s.objects, { x: 60, y: 40 })).toBeUndefined();
    expect(hitTest(add(initialAnn(), rect(10, 10, 100, 60, true)).objects, { x: 60, y: 40 })).toBe(1);
  });
  it("picks the topmost object and strokes by distance", () => {
    let s = add(initialAnn(), { type: "arrow", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, style: DEFAULT_STYLE });
    s = add(s, { type: "blur", rect: { x: 40, y: -5, width: 20, height: 10 }, mode: "solid" });
    expect(hitTest(s.objects, { x: 50, y: 0 })).toBe(2);
    expect(hitTest(s.objects, { x: 20, y: 6 })).toBe(1);
    expect(hitTest(s.objects, { x: 20, y: 60 })).toBeUndefined();
    const pen = add(initialAnn(), { type: "pen", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }], style: DEFAULT_STYLE });
    expect(hitTest(pen.objects, { x: 10, y: 8 })).toBe(1);
  });
  it("hits text boxes, stamps and zoom circles", () => {
    const t = add(initialAnn(), { type: "text", at: { x: 10, y: 10 }, text: "hello", size: 20, style: DEFAULT_STYLE });
    expect(hitTest(t.objects, { x: 30, y: 20 })).toBe(1);
    const st = add(initialAnn(), { type: "stamp", at: { x: 50, y: 50 }, glyph: "✔", size: 40 });
    expect(hitTest(st.objects, { x: 55, y: 55 })).toBe(1);
    const z = add(initialAnn(), { type: "zoom", center: { x: 100, y: 100 }, radius: 40, factor: 2, style: DEFAULT_STYLE });
    expect(hitTest(z.objects, { x: 130, y: 100 })).toBe(1);
  });
});

describe("coordinates and export", () => {
  it("maps between the canvas box and image pixels (contain fit)", () => {
    const fit = fitImage({ width: 2000, height: 1000 }, { width: 500, height: 500 });
    expect(fit).toEqual({ scale: 0.25, offsetX: 0, offsetY: 125 });
    expect(toImage({ x: 250, y: 250 }, fit)).toEqual({ x: 1000, y: 500 });
    expect(toScreen({ x: 1000, y: 500 }, fit)).toEqual({ x: 250, y: 250 });
  });
  it("normalises and clamps rectangles", () => {
    expect(normRect({ x: 10, y: 20 }, { x: 4, y: 30 })).toEqual({ x: 4, y: 20, width: 6, height: 10 });
    expect(clampRectTo({ x: -5, y: -5, width: 50, height: 50 }, 20, 30)).toEqual({ x: 0, y: 0, width: 20, height: 30 });
  });
  it("export geometry uses the crop and caps the long side", () => {
    expect(exportGeometry({ width: 4000, height: 2000 }, undefined, 2000)).toMatchObject({ width: 2000, height: 1000, scale: 0.5 });
    expect(exportGeometry({ width: 800, height: 600 }, { x: 100, y: 100, width: 200, height: 100 })).toMatchObject({ source: { x: 100, y: 100, width: 200, height: 100 }, width: 200, height: 100, scale: 1 });
    expect(exportGeometry({ width: 800, height: 600 }, { x: 0, y: 0, width: 1, height: 1 }).source).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });
  it("simplifies strokes and names files", () => {
    expect(simplifyStroke([{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 5, y: 0 }, { x: 5.2, y: 0 }])).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5.2, y: 0 }]);
    expect(annotatedName("https://www.example.com/a?b", new Date(2026, 0, 2, 3, 4, 5))).toBe("annotated-www.example.com-20260102-030405.png");
    expect(annotatedName("not a url", new Date(2026, 0, 2, 3, 4, 5), "jpg")).toBe("annotated-page-20260102-030405.jpg");
  });
});
