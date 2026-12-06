/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confineRealPath } from "./confinePath";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-confine-")); await fs.mkdir(path.join(dir, "root")); await fs.mkdir(path.join(dir, "outside")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("confineRealPath", () => {
  it("accepts a file inside a root", async () => {
    const target = path.join(dir, "root", "a.pdf");
    expect(await confineRealPath(target, [path.join(dir, "root")])).toBe(await fs.realpath(path.join(dir, "root")).then(r => path.join(r, "a.pdf")));
  });
  it("rejects a path whose folder is a link leading out of the root", async () => {
    const link = path.join(dir, "root", "link");
    try { await fs.symlink(path.join(dir, "outside"), link, "junction"); } catch { return; /* links not permitted here */ }
    expect(await confineRealPath(path.join(link, "a.pdf"), [path.join(dir, "root")])).toBeUndefined();
  });
  it("rejects a target that is itself a link", async () => {
    const target = path.join(dir, "root", "a.pdf");
    try { await fs.symlink(path.join(dir, "outside", "x.pdf"), target); } catch { return; /* links not permitted here */ }
    expect(await confineRealPath(target, [path.join(dir, "root")])).toBeUndefined();
  });
  it("rejects a missing folder and an unrelated root", async () => {
    expect(await confineRealPath(path.join(dir, "root", "nope", "a.pdf"), [path.join(dir, "root")])).toBeUndefined();
    expect(await confineRealPath(path.join(dir, "outside", "a.pdf"), [path.join(dir, "root")])).toBeUndefined();
  });
});
