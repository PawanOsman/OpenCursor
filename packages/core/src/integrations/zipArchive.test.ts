/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { createZip, crc32, openZipBuffer, openZipFile, ZipError } from "./zipArchive";

const text = (s: string) => Buffer.from(s, "utf8");

describe("zipArchive", () => {
  it("round trips stored and deflated entries and directories", async () => {
    const big = text("hello world ".repeat(500));
    const zip = createZip([
      { name: "skill/", data: Buffer.alloc(0) },
      { name: "skill/SKILL.md", data: text("---\nname: a\n---\nx") },
      { name: "skill/big.txt", data: big },
      { name: "skill/raw.bin", data: big, store: true },
      { name: "skill/ünï.txt", data: text("utf8 name") },
    ]);
    const reader = await openZipBuffer(zip);
    expect(reader.entries.map((e) => e.name)).toEqual(["skill/", "skill/SKILL.md", "skill/big.txt", "skill/raw.bin", "skill/ünï.txt"]);
    expect(reader.entries[0].isDirectory).toBe(true);
    expect(reader.entries[2].method).toBe(8);
    expect(reader.entries[3].method).toBe(0);
    expect((await reader.readEntry(reader.entries[2], 1e6)).equals(big)).toBe(true);
    expect((await reader.readEntry(reader.entries[3], 1e6)).equals(big)).toBe(true);
    expect((await reader.readEntry(reader.entries[4], 100)).toString()).toBe("utf8 name");
  });

  it("reads archives with a trailing comment and from disk", async () => {
    const zip = createZip([{ name: "a.txt", data: text("a") }]);
    const comment = Buffer.from("trailing comment");
    const patched = Buffer.concat([zip, comment]);
    patched.writeUInt16LE(comment.length, zip.length - 2);
    const reader = await openZipBuffer(patched);
    expect(reader.entries).toHaveLength(1);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-zip-"));
    try {
      const file = path.join(dir, "x.zip");
      await fs.writeFile(file, zip);
      const fromDisk = await openZipFile(file);
      expect((await fromDisk.readEntry(fromDisk.entries[0], 10)).toString()).toBe("a");
      await fromDisk.close();
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });

  it("enforces the per-entry output cap", async () => {
    const zip = createZip([{ name: "big.txt", data: Buffer.alloc(100_000, 97) }]);
    const reader = await openZipBuffer(zip);
    await expect(reader.readEntry(reader.entries[0], 1000)).rejects.toMatchObject({ code: "too-large" });
  });

  it("does not trust a lying uncompressed size (bomb guard)", async () => {
    const real = Buffer.alloc(200_000, 0);
    const zip = createZip([{ name: "bomb.bin", data: real }]);
    // Patch the declared uncompressed size in the central directory to a small value.
    const cd = zip.length - 22;
    const dirStart = zip.readUInt32LE(cd + 16);
    zip.writeUInt32LE(10, dirStart + 24);
    const reader = await openZipBuffer(zip);
    await expect(reader.readEntry(reader.entries[0], 1_000_000)).rejects.toBeInstanceOf(ZipError);
  });

  it("detects checksum corruption", async () => {
    const zip = createZip([{ name: "a.txt", data: text("hello"), store: true }]);
    zip[30 + 5] ^= 0xff; // flip a data byte
    const reader = await openZipBuffer(zip);
    await expect(reader.readEntry(reader.entries[0], 100)).rejects.toMatchObject({ code: "corrupt" });
  });

  it("rejects non zip, encrypted, zip64 and unsupported methods", async () => {
    await expect(openZipBuffer(text("not a zip file at all, definitely"))).rejects.toMatchObject({ code: "not-zip" });
    const zip = createZip([{ name: "a.txt", data: text("x") }]);
    const enc = Buffer.from(zip);
    enc.writeUInt16LE(1, enc.readUInt32LE(enc.length - 22 + 16) + 8);
    await expect(openZipBuffer(enc)).rejects.toMatchObject({ code: "encrypted" });
    const method = Buffer.from(zip);
    method.writeUInt16LE(14, method.readUInt32LE(method.length - 22 + 16) + 10);
    await expect(openZipBuffer(method)).rejects.toMatchObject({ code: "bad-method" });
    const z64 = Buffer.from(zip);
    z64.writeUInt16LE(0xffff, z64.length - 22 + 8); z64.writeUInt16LE(0xffff, z64.length - 22 + 10);
    await expect(openZipBuffer(z64)).rejects.toMatchObject({ code: "zip64" });
    const locator = Buffer.concat([Buffer.alloc(20), zip.subarray(zip.length - 22)]);
    locator.writeUInt32LE(0x07064b50, 0);
    await expect(openZipBuffer(Buffer.concat([zip.subarray(0, zip.length - 22), locator]))).rejects.toMatchObject({ code: "zip64" });
  });

  it("flags unix symlinks and special files", async () => {
    const zip = createZip([{ name: "link", data: text("target") }, { name: "dev", data: Buffer.alloc(0) }]);
    const dirStart = zip.readUInt32LE(zip.length - 22 + 16);
    zip.writeUInt32LE(((0o120777 << 16) >>> 0), dirStart + 38);
    const second = dirStart + 46 + "link".length;
    zip.writeUInt32LE(((0o020644 << 16) >>> 0), second + 38);
    const reader = await openZipBuffer(zip);
    expect(reader.entries[0].isSymlink).toBe(true);
    expect(reader.entries[1].isSpecial).toBe(true);
  });

  it("never hangs or throws a non-ZipError on truncated or random archives", async () => {
    const zip = createZip([
      { name: "skill/SKILL.md", data: text("---\nname: a\n---\n".repeat(50)) },
      { name: "skill/b.txt", data: text("b".repeat(1000)) },
    ]);
    for (let cut = 0; cut < zip.length; cut += 7) {
      try {
        const reader = await openZipBuffer(zip.subarray(0, cut));
        for (const entry of reader.entries) await reader.readEntry(entry, 1e6).catch((e) => { expect(e).toBeInstanceOf(ZipError); });
      } catch (error) { expect(error).toBeInstanceOf(ZipError); }
    }
    let seed = 12345;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let i = 0; i < 200; i++) {
      const mutated = Buffer.from(zip);
      for (let k = 0; k < 4; k++) mutated[rand() % mutated.length] = rand() & 0xff;
      try {
        const reader = await openZipBuffer(mutated);
        for (const entry of reader.entries) await reader.readEntry(entry, 1e6).catch((e) => { expect(e).toBeInstanceOf(ZipError); });
      } catch (error) { expect(error).toBeInstanceOf(ZipError); }
    }
  });

  it("rejects too many entries and oversized archives early", async () => {
    const zip = createZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: text("x") })));
    await expect(openZipBuffer(zip, { maxEntries: 3, maxCentralDirectoryBytes: 1e6 })).rejects.toMatchObject({ code: "too-many" });
  });

  it("crc32 matches the zlib reference value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    expect(zlib.crc32 ? zlib.crc32(Buffer.from("abc")) : crc32(Buffer.from("abc"))).toBe(crc32(Buffer.from("abc")));
  });
});
