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
import { UploadStaging } from "./uploadStaging";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-stage-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("UploadStaging", () => {
  it("assembles ordered chunks and reports completion", async () => {
    const staging = new UploadStaging(path.join(dir, ".staging"));
    const first = await staging.addChunk({ uploadId: "upload-0001", index: 0, total: 2, name: "a.zip", dataBase64: b64("hello ") });
    expect(first.done).toBe(false);
    const second = await staging.addChunk({ uploadId: "upload-0001", index: 1, total: 2, name: "a.zip", dataBase64: b64("world") });
    expect(second.done).toBe(true);
    expect(await fs.readFile(second.file!, "utf8")).toBe("hello world");
    expect(staging.fileFor("upload-0001")).toBe(second.file);
    await staging.cancel("upload-0001");
    await expect(fs.stat(second.file!)).rejects.toThrow();
    expect(staging.fileFor("upload-0001")).toBeUndefined();
  });

  it("supports single-chunk and empty uploads", async () => {
    const staging = new UploadStaging(dir);
    const result = await staging.addChunk({ uploadId: "upload-0002", index: 0, total: 1, name: "empty", dataBase64: "" });
    expect(result).toMatchObject({ done: true, bytes: 0 });
  });

  it("rejects bad ids, positions, base64, out-of-order chunks and removes the partial file", async () => {
    const staging = new UploadStaging(dir);
    await expect(staging.addChunk({ uploadId: "../x", index: 0, total: 1, name: "n", dataBase64: "" })).rejects.toThrow(/id/);
    await expect(staging.addChunk({ uploadId: "upload-0003", index: 1, total: 2, name: "n", dataBase64: "" })).rejects.toThrow(/first chunk/);
    await expect(staging.addChunk({ uploadId: "upload-0003", index: 0, total: 0, name: "n", dataBase64: "" })).rejects.toThrow(/position/);
    await expect(staging.addChunk({ uploadId: "upload-0003", index: 0, total: 2, name: "n", dataBase64: "@@@" })).rejects.toThrow(/base64/);
    await staging.addChunk({ uploadId: "upload-0004", index: 0, total: 3, name: "n", dataBase64: b64("a") });
    await expect(staging.addChunk({ uploadId: "upload-0004", index: 2, total: 3, name: "n", dataBase64: b64("c") })).rejects.toThrow(/order/);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("limits concurrent uploads", async () => {
    const staging = new UploadStaging(dir);
    await staging.addChunk({ uploadId: "upload-0010", index: 0, total: 2, name: "n", dataBase64: b64("a") });
    await staging.addChunk({ uploadId: "upload-0011", index: 0, total: 2, name: "n", dataBase64: b64("a") });
    await expect(staging.addChunk({ uploadId: "upload-0012", index: 0, total: 2, name: "n", dataBase64: b64("a") })).rejects.toThrow(/Too many/);
    await staging.disposeAll();
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("never deletes externally registered files and sweeps stale staging files", async () => {
    const staging = new UploadStaging(path.join(dir, "s"));
    const picked = path.join(dir, "picked.zip");
    await fs.writeFile(picked, "x");
    staging.registerExternal("upload-0020", picked);
    expect(staging.fileFor("upload-0020")).toBe(picked);
    await staging.cancel("upload-0020");
    expect(await fs.readFile(picked, "utf8")).toBe("x");
    await fs.mkdir(path.join(dir, "s"), { recursive: true });
    const stale = path.join(dir, "s", "old.upload");
    await fs.writeFile(stale, "x");
    await staging.sweep(Date.now() + 2 * 60 * 60 * 1000);
    await expect(fs.stat(stale)).rejects.toThrow();
  });
});
