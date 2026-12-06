/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { buildSnapshot, diffSnapshot, type AxNode } from "./snapshot";

let n = 0;
const node = (role: string, name: string | undefined, over: Partial<AxNode> = {}): AxNode => ({ nodeId: `n${++n}`, role: { value: role }, ...(name !== undefined ? { name: { value: name } } : {}), backendDOMNodeId: 100 + n, ...over });
function tree(): AxNode[] {
  n = 0;
  const root = node("RootWebArea", "Demo", { backendDOMNodeId: 1 });
  const h = node("heading", "Dashboard", { properties: [{ name: "level", value: { value: 1 } }] });
  const ht = node("StaticText", "Dashboard");
  const btn = node("button", "Save", { properties: [{ name: "disabled", value: { value: true } }] });
  const input = node("textbox", "Email", { value: { value: "a@b.c" } });
  const link = node("link", "Docs", { properties: [{ name: "url", value: { value: "https://x.test/docs" } }] });
  const generic = node("generic", undefined);
  const para = node("StaticText", "Welcome back");
  const ifr = node("Iframe", "");
  const all = [root, h, ht, btn, input, link, generic, para, ifr];
  root.childIds = [h, btn, input, link, generic, ifr].map(x => x.nodeId);
  h.childIds = [ht.nodeId]; generic.childIds = [para.nodeId];
  for (const x of all.slice(1)) x.parentId = root.nodeId;
  ht.parentId = h.nodeId; para.parentId = generic.nodeId;
  return all;
}
const allocator = () => { let e = 0, f = 0; const seen = new Map<number, string>(); return (id: number, kind: "element" | "frame") => seen.get(id) ?? (seen.set(id, kind === "frame" ? `f${++f}` : `e${++e}`), seen.get(id)!); };

describe("buildSnapshot", () => {
  it("renders roles, names, states, values, links and refs", () => {
    const out = buildSnapshot(tree(), { alloc: allocator() });
    expect(out.text).toContain('- heading "Dashboard" [level=1] [ref=e1]');
    expect(out.text).toContain('- button "Save" [disabled] [ref=e2]');
    expect(out.text).toContain('- textbox "Email" [ref=e3]: "a@b.c"');
    expect(out.text).toContain('- link "Docs" [ref=e4]');
    expect(out.text).toContain("- /url: https://x.test/docs");
    expect(out.text).toContain('- text: "Welcome back"');
    expect(out.text).toContain("- iframe [ref=f1] [content not accessible]");
    expect(out.refs.map(r => r.ref)).toEqual(["e1", "e2", "e3", "e4", "f1"]);
  });
  it("does not repeat text that only echoes the heading name", () => {
    expect(buildSnapshot(tree(), { alloc: allocator() }).text.match(/Dashboard/g)).toHaveLength(1);
  });
  it("keeps refs stable for the same node across snapshots", () => {
    const alloc = allocator();
    const nodes = tree();
    const a = buildSnapshot(nodes, { alloc });
    const b = buildSnapshot(nodes, { alloc });
    expect(b.refs).toEqual(a.refs);
  });
  it("caps output and explains how to see more", () => {
    const out = buildSnapshot(tree(), { alloc: allocator(), maxChars: 60 });
    expect(out.truncated).toBe(true);
    expect(out.text).toContain("truncated at 60 characters");
  });
  it("scopes to a subtree and honours depth", () => {
    const nodes = tree();
    const scoped = buildSnapshot(nodes, { alloc: allocator(), scope: nodes[3].backendDOMNodeId });
    expect(scoped.lines).toEqual(['- button "Save" [disabled] [ref=e1]']);
  });
  it("collapses very long sibling runs", () => {
    n = 0;
    const root = node("RootWebArea", "x");
    const list = node("list", "items");
    const items = Array.from({ length: 230 }, (_, i) => node("listitem", `i${i}`));
    root.childIds = [list.nodeId]; list.childIds = items.map(i => i.nodeId);
    const out = buildSnapshot([root, list, ...items], { alloc: allocator() });
    expect(out.text).toContain("... 30 more listitem");
  });
  it("inlines the accessibility tree of a frame", () => {
    n = 0;
    const root = node("RootWebArea", "outer"); const ifr = node("Iframe", "ad"); root.childIds = [ifr.nodeId];
    const inner = node("RootWebArea", "inner", { backendDOMNodeId: 900 }); const b = node("button", "Inside"); inner.childIds = [b.nodeId]; b.parentId = inner.nodeId;
    const out = buildSnapshot([root, ifr], { alloc: allocator(), frames: new Map([[ifr.backendDOMNodeId!, [inner, b]]]) });
    expect(out.text).toContain('- iframe "ad" [ref=f1]');
    expect(out.text).toContain('  - button "Inside"');
  });
});

describe("diffSnapshot", () => {
  const big = Array.from({ length: 60 }, (_, i) => `- row "r${i}" [ref=e${i}]`);
  it("returns the full tree for short pages or without history", () => {
    expect(diffSnapshot(undefined, big)).toMatchObject({ diff: false });
    expect(diffSnapshot(big, big.slice(0, 5))).toMatchObject({ diff: false });
  });
  it("shows only new lines when little changed", () => {
    const next = [...big.slice(0, 59), '- alert "Saved" [ref=e99]'];
    const out = diffSnapshot(big, next);
    expect(out.diff).toBe(true);
    expect(out.text).toContain('- alert "Saved"');
    expect(out.text).not.toContain('"r10"');
  });
  it("reports an unchanged page", () => { expect(diffSnapshot(big, [...big]).text).toBe("(page unchanged)"); });
  it("falls back to the full tree after a big change", () => {
    const next = big.map((l, i) => i % 3 ? l + "x" : l);
    expect(diffSnapshot(big, next).diff).toBe(false);
  });
});
