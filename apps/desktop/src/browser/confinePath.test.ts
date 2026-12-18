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
import { confineRealPath, resolveUploadPath } from "./confinePath";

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

describe("resolveUploadPath", () => {
  const roots = () => [path.join(dir, "root"), path.join(dir, "missing-root"), ""];
  it("accepts a file inside an allowed folder and returns its real path", async () => {
    const file = path.join(dir, "root", "cv.pdf");
    await fs.writeFile(file, "x");
    expect(await resolveUploadPath(file, roots())).toEqual({ path: await fs.realpath(file) });
  });
  it("refuses a file outside the allowed folders with a message the model can act on", async () => {
    const key = path.join(dir, "outside", "id_rsa");
    await fs.writeFile(key, "secret");
    const result = await resolveUploadPath(key, roots());
    expect(result).toMatchObject({ problem: expect.stringMatching(/only reads files inside the workspace folder or the Downloads folder/) });
    expect(await resolveUploadPath(path.join(dir, "root", "..", "outside", "id_rsa"), roots())).toHaveProperty("problem");
    expect(await resolveUploadPath(key, [])).toHaveProperty("problem");
  });
  it("refuses a link inside the workspace that leads out of it", async () => {
    await fs.writeFile(path.join(dir, "outside", "id_rsa"), "secret");
    const link = path.join(dir, "root", "harmless.txt");
    try { await fs.symlink(path.join(dir, "outside", "id_rsa"), link); } catch { return; /* links not permitted here */ }
    expect(await resolveUploadPath(link, roots())).toMatchObject({ problem: expect.stringMatching(/after following links/) });
  });
  it("refuses a folder link that leads out of the workspace", async () => {
    await fs.writeFile(path.join(dir, "outside", "id_rsa"), "secret");
    const link = path.join(dir, "root", "link");
    try { await fs.symlink(path.join(dir, "outside"), link, "junction"); } catch { return; /* links not permitted here */ }
    expect(await resolveUploadPath(path.join(link, "id_rsa"), roots())).toHaveProperty("problem");
  });
  it("refuses network, device, stream and relative paths without reading them", async () => {
    for (const raw of ["\\\\host\\share\\x.txt", "//host/share/x.txt", "\\\\?\\C:\\x.txt", "x.txt", "C:\\root\\a.txt:stream"]) {
      expect(await resolveUploadPath(raw, ["C:\\root"], true), raw).toMatchObject({ problem: expect.stringMatching(/local drive/) });
    }
    expect(await resolveUploadPath("relative/x.txt", ["/root"], false)).toMatchObject({ problem: expect.stringMatching(/local drive/) });
  });
  it("reports a missing file and a folder", async () => {
    expect(await resolveUploadPath(path.join(dir, "root", "nope.txt"), roots())).toEqual({ problem: expect.stringMatching(/file not found/) });
    await fs.mkdir(path.join(dir, "root", "sub"));
    expect(await resolveUploadPath(path.join(dir, "root", "sub"), roots())).toEqual({ problem: expect.stringMatching(/is not a file/) });
  });
});
