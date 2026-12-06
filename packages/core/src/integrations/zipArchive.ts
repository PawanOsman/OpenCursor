/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Minimal, dependency-free zip reader and writer on node:zlib.
 *
 * The reader never extracts anything by itself: it lists the central directory and returns the bytes of one entry
 * on request, with a hard output cap (zip bomb guard) and a CRC check. It rejects what a skill package must never
 * need: zip64, encryption, split archives and compression methods other than store and deflate.
 * Path safety (zip-slip etc.) is the caller's job (see skillArchive.ts), but symlink detection is exposed here.
 */

import * as fs from "node:fs/promises";
import * as zlib from "node:zlib";

export class ZipError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "ZipError";
  }
}

export interface ZipEntry {
  /** Name exactly as stored (forward slashes expected, but not guaranteed). */
  name: string;
  method: 0 | 8;
  flags: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  externalAttrs: number;
  /** Directory entry (name ends with "/" or "\\", or a unix directory mode). */
  isDirectory: boolean;
  /** Unix symlink mode in the external attributes. */
  isSymlink: boolean;
  /** Unix special file (device, fifo, socket) or other non-regular type. */
  isSpecial: boolean;
}

export interface ZipLimits {
  maxEntries: number;
  maxCentralDirectoryBytes: number;
}
export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 20_000, maxCentralDirectoryBytes: 16 * 1024 * 1024 };

interface ByteSource { size: number; read(offset: number, length: number): Promise<Buffer>; close(): Promise<void>; }

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function bufferSource(buffer: Buffer): ByteSource {
  return {
    size: buffer.length,
    read: async (offset, length) => buffer.subarray(offset, offset + length),
    close: async () => undefined,
  };
}

async function fileSource(file: string): Promise<ByteSource> {
  const handle = await fs.open(file, "r");
  const stat = await handle.stat();
  if (!stat.isFile()) { await handle.close(); throw new ZipError("Not a regular file", "not-file"); }
  return {
    size: stat.size,
    read: async (offset, length) => {
      const out = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(out, done, length - done, offset + done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      return done === length ? out : out.subarray(0, done);
    },
    close: () => handle.close(),
  };
}

export class ZipReader {
  constructor(private readonly source: ByteSource, readonly entries: ZipEntry[]) {}

  /** Read and verify one entry. Throws ZipError("too-large") as soon as the output would exceed maxBytes. */
  async readEntry(entry: ZipEntry, maxBytes: number): Promise<Buffer> {
    if (entry.isDirectory) return Buffer.alloc(0);
    if (entry.uncompressedSize > maxBytes) throw new ZipError(`Entry ${entry.name} is larger than ${maxBytes} bytes`, "too-large");
    const header = await this.source.read(entry.localOffset, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== SIG_LOCAL) throw new ZipError(`Bad local header for ${entry.name}`, "corrupt");
    const flags = header.readUInt16LE(6);
    if (flags & 0x1) throw new ZipError("Encrypted entries are not supported", "encrypted");
    const nameLength = header.readUInt16LE(26);
    const extraLength = header.readUInt16LE(28);
    const dataStart = entry.localOffset + 30 + nameLength + extraLength;
    if (dataStart + entry.compressedSize > this.source.size) throw new ZipError(`Entry ${entry.name} extends past the end of the archive`, "corrupt");
    const compressed = await this.source.read(dataStart, entry.compressedSize);
    if (compressed.length !== entry.compressedSize) throw new ZipError(`Truncated data for ${entry.name}`, "corrupt");
    let data: Buffer;
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.uncompressedSize) throw new ZipError(`Size mismatch for ${entry.name}`, "corrupt");
      data = compressed;
    } else {
      try {
        // maxOutputLength makes inflate abort instead of allocating an unbounded buffer.
        data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, Math.min(maxBytes, entry.uncompressedSize) + 1) });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) throw new ZipError(`Entry ${entry.name} expands beyond its declared size`, "too-large");
        throw new ZipError(`Corrupt compressed data for ${entry.name}`, "corrupt");
      }
    }
    if (data.length !== entry.uncompressedSize) throw new ZipError(`Size mismatch for ${entry.name}`, "corrupt");
    if (crc32(data) !== entry.crc32) throw new ZipError(`Checksum mismatch for ${entry.name}`, "corrupt");
    return data;
  }

  close(): Promise<void> { return this.source.close(); }
}

export async function openZipBuffer(buffer: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ZipReader> {
  return parse(bufferSource(buffer), limits);
}

export async function openZipFile(file: string, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ZipReader> {
  return parse(await fileSource(file), limits);
}

async function parse(source: ByteSource, limits: ZipLimits): Promise<ZipReader> {
  try {
    if (source.size < 22) throw new ZipError("Not a zip archive (too small)", "not-zip");
    const tailLength = Math.min(source.size, 22 + 0xffff + 20);
    const tailStart = source.size - tailLength;
    const tail = await source.read(tailStart, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== SIG_EOCD) continue;
      const commentLength = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLength === tail.length) { eocd = i; break; }
    }
    if (eocd < 0) throw new ZipError("Not a zip archive (no end-of-central-directory record)", "not-zip");
    if (eocd >= 20 && tail.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) throw new ZipError("Zip64 archives are not supported", "zip64");
    const disk = tail.readUInt16LE(eocd + 4);
    const cdDisk = tail.readUInt16LE(eocd + 6);
    const entriesOnDisk = tail.readUInt16LE(eocd + 8);
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== total) throw new ZipError("Split or multi-disk archives are not supported", "split");
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError("Zip64 archives are not supported", "zip64");
    if (total > limits.maxEntries) throw new ZipError(`The archive has ${total} entries (limit ${limits.maxEntries})`, "too-many");
    if (cdSize > limits.maxCentralDirectoryBytes) throw new ZipError("The central directory is too large", "too-large");
    if (cdOffset + cdSize > source.size) throw new ZipError("The central directory is out of bounds (truncated archive?)", "corrupt");
    const directory = await source.read(cdOffset, cdSize);
    if (directory.length !== cdSize) throw new ZipError("Truncated central directory", "corrupt");
    const entries: ZipEntry[] = [];
    let pos = 0;
    for (let n = 0; n < total; n++) {
      if (pos + 46 > directory.length || directory.readUInt32LE(pos) !== SIG_CENTRAL) throw new ZipError("Corrupt central directory", "corrupt");
      const versionMadeBy = directory.readUInt16LE(pos + 4);
      const flags = directory.readUInt16LE(pos + 8);
      const method = directory.readUInt16LE(pos + 10);
      const crc = directory.readUInt32LE(pos + 16);
      const compressedSize = directory.readUInt32LE(pos + 20);
      const uncompressedSize = directory.readUInt32LE(pos + 24);
      const nameLength = directory.readUInt16LE(pos + 28);
      const extraLength = directory.readUInt16LE(pos + 30);
      const commentLength = directory.readUInt16LE(pos + 32);
      const diskStart = directory.readUInt16LE(pos + 34);
      const externalAttrs = directory.readUInt32LE(pos + 38);
      const localOffset = directory.readUInt32LE(pos + 42);
      const end = pos + 46 + nameLength + extraLength + commentLength;
      if (end > directory.length) throw new ZipError("Corrupt central directory (entry overruns)", "corrupt");
      if (flags & 0x1 || flags & 0x40) throw new ZipError("Encrypted archives are not supported", "encrypted");
      if (diskStart !== 0) throw new ZipError("Split or multi-disk archives are not supported", "split");
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new ZipError("Zip64 archives are not supported", "zip64");
      const rawName = directory.subarray(pos + 46, pos + 46 + nameLength);
      let name: string;
      try { name = new TextDecoder("utf-8", { fatal: true }).decode(rawName); } catch { throw new ZipError("An entry name is not valid UTF-8", "bad-name"); }
      if (method !== 0 && method !== 8) throw new ZipError(`Unsupported compression method ${method} for ${name}`, "bad-method");
      const unixMode = (versionMadeBy >> 8) === 3 ? (externalAttrs >>> 16) & 0o170000 : 0;
      const dosDirectory = (externalAttrs & 0x10) !== 0;
      const isDirectory = /[\\/]$/.test(name) || unixMode === 0o040000 || (dosDirectory && uncompressedSize === 0);
      const isSymlink = unixMode === 0o120000;
      const isSpecial = unixMode !== 0 && unixMode !== 0o100000 && unixMode !== 0o040000 && unixMode !== 0o120000;
      if (localOffset >= source.size) throw new ZipError(`Entry ${name} points outside the archive`, "corrupt");
      entries.push({ name, method: method as 0 | 8, flags, crc32: crc, compressedSize, uncompressedSize, localOffset, externalAttrs, isDirectory, isSymlink, isSpecial });
      pos = end;
    }
    return new ZipReader(source, entries);
  } catch (error) {
    await source.close().catch(() => undefined);
    if (error instanceof ZipError) throw error;
    throw new ZipError(`Could not read the archive: ${(error as Error).message}`, "io");
  }
}

// --- CRC32 ---------------------------------------------------------------------------------------------------------

let table: Uint32Array | undefined;
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// --- Writer --------------------------------------------------------------------------------------------------------

export interface ZipWriteEntry {
  name: string;
  data: Buffer;
  /** Unix permission bits (default 0o644, directories 0o755). */
  mode?: number;
  mtime?: Date;
  /** Store without compression. */
  store?: boolean;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Build a zip archive in memory. Entry names ending in "/" are directories. Limited to 4 GiB / 65534 entries (no zip64). */
export function createZip(entries: ZipWriteEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  if (entries.length >= 0xffff) throw new ZipError("Too many entries to write", "too-many");
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const isDirectory = entry.name.endsWith("/");
    const data = isDirectory ? Buffer.alloc(0) : entry.data;
    const deflated = isDirectory || entry.store || data.length < 64 ? undefined : zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated !== undefined && deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const checksum = crc32(data);
    const { time, day } = dosDateTime(entry.mtime ?? new Date());
    const method = useDeflate ? 8 : 0;
    const mode = (isDirectory ? 0o040000 | (entry.mode ?? 0o755) : 0o100000 | (entry.mode ?? 0o644)) & 0xffff;
    if (payload.length >= 0xffffffff || offset >= 0xffffffff) throw new ZipError("Archive too large to write", "too-large");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(SIG_CENTRAL, 0);
    header.writeUInt16LE((3 << 8) | 20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(payload.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(((mode << 16) | (isDirectory ? 0x10 : 0)) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, payload);
    central.push(header, name);
    offset += 30 + name.length + payload.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_EOCD, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
