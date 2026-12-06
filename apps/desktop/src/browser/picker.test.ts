/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import * as path from "node:path";
import { chipLabel, DESCRIBE_SRC, PICKER_SCRIPT, PICK_LIMITS, toPayload } from "./picker";

// jsdom is a dependency of the ui package, not of this one.
const requireUi = createRequire(path.resolve(__dirname, "../../../../packages/ui/package.json"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { JSDOM } = requireUi("jsdom") as { JSDOM: new (html: string, opts?: object) => { window: any } };

const HTML = `<!doctype html><html><body>
<div id="app"><div class="row"><span>one</span></div><div class="row"><button id="save" class="btn primary big" type="button" aria-label="Save changes" data-x="1">Save</button></div>
<ul><li>a</li><li>b</li><li class="x y z">third item</li></ul><input type="text" placeholder="Email" name="email"></div></body></html>`;

function describe_(selector: string) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", pretendToBeVisual: true });
  const win = dom.window as unknown as { eval(code: string): any; document: Document };
  const fn = win.eval(DESCRIBE_SRC);
  const el = win.document.querySelector(selector)!;
  return { raw: fn(el, { html: PICK_LIMITS.html, css: PICK_LIMITS.css, attr: PICK_LIMITS.attr, parents: PICK_LIMITS.parents, text: PICK_LIMITS.text }), win, el };
}

describe("page describe script", () => {
  it("builds unique css, xpath, text and role selectors", () => {
    const { raw, win } = describe_("#save");
    expect(raw.tag).toBe("button");
    expect(raw.selectors.css).toBe("#save");
    expect(raw.selectors.xpath).toBe('//*[@id="save"]');
    expect(raw.selectors.text).toBe('text="Save"');
    expect(raw.selectors.role).toEqual({ role: "button", name: "Save changes" });
    expect(win.document.querySelectorAll(raw.selectors.css)).toHaveLength(1);
  });
  it("positional selectors resolve back to the element", () => {
    const { raw, win, el } = describe_("li:nth-of-type(3)");
    expect(raw.selectors.css).toContain("li");
    expect(win.document.querySelector(raw.selectors.css)).toBe(el);
    const res = win.document.evaluate(raw.selectors.xpath, win.document, null, 9, null);
    expect(res.singleNodeValue).toBe(el);
  });
  it("captures html, attributes, parents and a curated computed style", () => {
    const { raw } = describe_("#save");
    expect(raw.outerHTML).toContain("<button");
    expect(raw.attributes).toMatchObject({ id: "save", "data-x": "1", type: "button" });
    expect(raw.parents.map((p: { tag: string }) => p.tag).slice(0, 3)).toEqual(["div", "div", "body"]);
    expect(raw.parents[0].selector).toContain("row");
    expect(Object.keys(raw.computedStyle).length).toBeGreaterThan(10);
    expect(JSON.stringify(raw.computedStyle).length).toBeLessThan(PICK_LIMITS.css + 2000);
  });
  it("is embedded into a runnable picker script", () => {
    expect(() => new Function(`return ${PICKER_SCRIPT}`)).not.toThrow();
    expect(PICKER_SCRIPT).toContain("__ocPickCancel");
  });
});

describe("payload helpers", () => {
  it("chip labels never contain angle brackets and are trimmed", () => {
    expect(chipLabel("BUTTON", "save", ["btn", "primary", "big"])).toBe("button#save.btn.primary");
    expect(chipLabel("div", "<x>", ["a>b"])).not.toMatch(/[<>]/);
    expect(chipLabel("section", "a-very-long-identifier-name", ["another-long-class"], 28).length).toBeLessThanOrEqual(28);
  });
  it("toPayload validates untrusted page output and caps sizes", () => {
    const { raw } = describe_("#save");
    const p = toPayload(raw, { id: "el_00000001", tabId: "bv1", url: "http://x/", title: "T", now: 5 })!;
    expect(p).toMatchObject({ id: "el_00000001", tabId: "bv1", label: "button#save.btn.primary", pickedAt: 5, frames: [] });
    expect(p.selectors.css).toBe("#save");
    expect(toPayload({ tag: 5 }, { id: "el_1", tabId: "t", url: "", title: "" })).toBeUndefined();
    const huge = toPayload({ tag: "div", outerHTML: "x".repeat(50_000), computedStyle: { a: "1".repeat(300), b: "2".repeat(300) }, frame: "iframe#f" }, { id: "el_2", tabId: "t", url: "", title: "", frames: ["iframe#top"] })!;
    expect(huge.outerHTML.length).toBe(PICK_LIMITS.html);
    expect(huge.frames).toEqual(["iframe#top", "iframe#f"]);
  });
});
