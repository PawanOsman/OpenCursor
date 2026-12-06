/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { CHUNK_BYTES, chunkCount, classifyDroppedFile, MAX_UPLOAD_BYTES, randomId, readChunk, toBase64, uploadFile } from "./skillUpload";

const fileOf = (size: number, name = "pkg.zip") => new File([new Uint8Array(size).fill(7)], name);

describe("chunk math", () => {
  it.each([[0, 1], [1, 1], [CHUNK_BYTES, 1], [CHUNK_BYTES + 1, 2], [CHUNK_BYTES * 3, 3], [CHUNK_BYTES * 3 + 5, 4]])("size %i -> %i chunks", (size, count) => { expect(chunkCount(size)).toBe(count); });
  it("encodes base64 across large arrays and slices the last chunk", async () => {
    const big = new Uint8Array(100_000).fill(255);
    expect(atob(toBase64(big)).length).toBe(100_000);
    const file = fileOf(CHUNK_BYTES + 10);
    expect(atob(await readChunk(file, 0)).length).toBe(CHUNK_BYTES);
    expect(atob(await readChunk(file, 1)).length).toBe(10);
    expect(await readChunk(fileOf(0), 0)).toBe("");
  });
  it("makes valid ids", () => { expect(randomId("upload")).toMatch(/^upload-[0-9a-f]{18}$/); });
});

describe("classifyDroppedFile", () => {
  it("accepts zips and SKILL.md only", () => {
    expect(classifyDroppedFile({ name: "My Skill.ZIP" })).toBe("zip");
    expect(classifyDroppedFile({ name: "x", type: "application/zip" })).toBe("zip");
    expect(classifyDroppedFile({ name: "skill.md" })).toBe("skill-md");
    expect(classifyDroppedFile({ name: "notes.md" })).toBe("unsupported");
    expect(classifyDroppedFile({ name: "photo.png" })).toBe("unsupported");
  });
});

describe("uploadFile", () => {
  const harness = (fail?: number) => {
    const posted: any[] = [];
    const progress: [number, number][] = [];
    const hooks = {
      post: (message: unknown) => posted.push(message),
      waitForAck: vi.fn(async () => (fail !== undefined && posted.filter((m) => m.type === "skillUploadChunk").length === fail ? { error: "nope" } : {})),
      onProgress: (done: number, total: number) => progress.push([done, total]),
    };
    return { posted, progress, hooks };
  };
  it("sends ordered chunks with progress, and a single empty chunk for an empty file", async () => {
    const { posted, progress, hooks } = harness();
    const id = await uploadFile(fileOf(CHUNK_BYTES * 2 + 1), hooks, "upload-fixed-1");
    expect(id).toBe("upload-fixed-1");
    const chunks = posted.filter((m) => m.type === "skillUploadChunk");
    expect(chunks.map((c) => [c.index, c.total])).toEqual([[0, 3], [1, 3], [2, 3]]);
    expect(chunks.every((c) => c.uploadId === "upload-fixed-1" && c.name === "pkg.zip")).toBe(true);
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]]);
    const empty = harness();
    await uploadFile(fileOf(0), empty.hooks, "upload-empty-1");
    expect(empty.posted).toHaveLength(1);
    expect(empty.posted[0]).toMatchObject({ index: 0, total: 1, dataBase64: "" });
  });
  it("stops and cancels the upload when a chunk is rejected", async () => {
    const { posted, hooks } = harness(1);
    await expect(uploadFile(fileOf(CHUNK_BYTES * 3), hooks, "upload-fail-01")).rejects.toThrow("nope");
    expect(posted.filter((m) => m.type === "skillUploadChunk")).toHaveLength(2);
    expect(posted[posted.length - 1]).toEqual({ type: "skillCancelUpload", uploadId: "upload-fail-01" });
  });
  it("honours cancellation and the size limit before sending", async () => {
    const { posted, hooks } = harness();
    let calls = 0;
    await expect(uploadFile(fileOf(CHUNK_BYTES * 2), { ...hooks, isCancelled: () => ++calls > 1 }, "upload-cancel-1")).rejects.toThrow("Cancelled");
    expect(posted[posted.length - 1]).toMatchObject({ type: "skillCancelUpload" });
    const huge = { size: MAX_UPLOAD_BYTES + 1, name: "big.zip" } as unknown as File;
    await expect(uploadFile(huge, harness().hooks)).rejects.toThrow(/larger than/);
  });
});
