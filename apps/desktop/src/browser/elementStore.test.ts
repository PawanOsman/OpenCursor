/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ElementStore, isElementId, newElementId } from "./elementStore";
import type { BrowserElementPayload } from "@opencursor/core/agent/browser/types";

const payload = (id: string): BrowserElementPayload => ({
  id, tabId: "bv1", url: "http://x/", title: "t", label: "div", tag: "div", selectors: { css: "div", xpath: "//div" }, frames: [],
  outerHTML: "<div></div>", outerHTMLTruncated: false, computedStyle: {}, attributes: {}, box: { x: 0, y: 0, width: 1, height: 1 }, parents: [], text: "", pickedAt: 1,
});

let dir = "";
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-elements-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("ElementStore", () => {
  it("round trips and generates valid ids", async () => {
    const store = new ElementStore(path.join(dir, "nested"));
    const id = newElementId();
    expect(isElementId(id)).toBe(true);
    await store.save(payload(id));
    expect((await store.read(id))?.label).toBe("div");
    expect(await fs.readdir(path.join(dir, "nested"))).toEqual([`${id}.json`]);
  });
  it("rejects path traversal and unknown ids", async () => {
    const store = new ElementStore(dir);
    expect(await store.read("../../etc/passwd")).toBeUndefined();
    expect(await store.read("el_zzzzzzzz")).toBeUndefined();
    expect(await store.read("el_00000000")).toBeUndefined();
    await expect(store.save(payload("../evil"))).rejects.toThrow(/invalid element id/);
  });
  it("ignores a file whose content id differs", async () => {
    await fs.writeFile(path.join(dir, "el_aaaaaaaa.json"), JSON.stringify(payload("el_bbbbbbbb")));
    expect(await new ElementStore(dir).read("el_aaaaaaaa")).toBeUndefined();
  });
  it("prunes by age", async () => {
    const store = new ElementStore(dir);
    await store.save(payload("el_00000001"));
    await store.save(payload("el_00000002"));
    const old = new Date(Date.now() - 40 * 86_400_000);
    await fs.utimes(path.join(dir, "el_00000001.json"), old, old);
    expect(await store.prune()).toBe(1);
    expect(await store.read("el_00000001")).toBeUndefined();
    expect(await store.read("el_00000002")).toBeDefined();
  });
});
