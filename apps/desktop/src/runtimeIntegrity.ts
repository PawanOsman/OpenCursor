/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// An elevated process must not run code that a normal process of the same user could have swapped. The pinned runtime packages are
// installed under the user's profile (sha512-checked once, when downloaded) and could be edited afterwards, so before an elevated
// process imports one, the installed tree is compared with a fresh, sha512-verified install of the same pinned manifest.
// Electron-free; the download and the import are injectable for tests.
import * as crypto from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { installRuntime, type RuntimeManifest, type RuntimePlatform } from "@opencursor/core/runtimeInstaller";

export class RuntimeIntegrityError extends Error {
  constructor(message: string) { super(message); this.name = "RuntimeIntegrityError"; }
}

export interface VerifyOptions {
  /** Test seams: the manifest, platform and downloader `installRuntime` uses for the reference copy. */
  manifest?: RuntimeManifest; platform?: RuntimePlatform; fetch?: typeof fetch;
  /** Where the throw-away reference copy is made (default: the OS temp folder). */
  tempDir?: string;
}

const WIN = process.platform === "win32";

/** A package graph's stamp folder: the nearest folder above `file` that holds the installer's `.complete` marker. */
export async function stampDirOf(file: string): Promise<string | undefined> {
  for (let dir = path.dirname(file), i = 0; i < 12; i++, dir = path.dirname(dir)) {
    if (await fs.access(path.join(dir, ".complete")).then(() => true, () => false)) return dir;
    if (path.dirname(dir) === dir) break;
  }
  return undefined;
}

const hashFile = (file: string): Promise<string> => new Promise((resolve, reject) => {
  const hash = crypto.createHash("sha256");
  createReadStream(file).on("data", chunk => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
});

/**
 * Every entry of a package graph as `relative path -> fingerprint`: files by SHA-256, folders, and links by where they point (inside the
 * graph shown relative to its root, so the same graph installed elsewhere compares equal). Links are never followed.
 */
export async function snapshotTree(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const norm = (value: string) => { const v = value.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, ""); return WIN ? v.toLowerCase() : v; };
  const base = norm(path.resolve(root));
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of (await fs.readdir(dir)).sort()) {
      const full = path.join(dir, entry), key = rel ? `${rel}/${entry}` : entry;
      const info = await fs.lstat(full);
      if (info.isSymbolicLink()) {
        const target = norm(await fs.readlink(full));
        out.set(key, `l:${target === base || target.startsWith(`${base}/`) ? `<root>${target.slice(base.length)}` : target}`);
      } else if (info.isDirectory()) { out.set(key, "d"); await walk(full, key); }
      else if (info.isFile()) out.set(key, `f:${await hashFile(full)}`);
      else out.set(key, "o");
    }
  };
  await walk(path.resolve(root), "");
  return out;
}

/** The first way `actual` differs from `expected`, or undefined when they are the same. */
export function firstDifference(expected: Map<string, string>, actual: Map<string, string>): string | undefined {
  for (const [key, value] of expected) {
    const found = actual.get(key);
    if (found === undefined) return `${key} is missing`;
    if (found !== value) return `${key} was modified`;
  }
  for (const key of actual.keys()) if (!expected.has(key)) return `${key} was added`;
  return undefined;
}

/**
 * Compares the installed graph in `installedStampDir` with a fresh install of the same pinned manifest into a throw-away folder
 * (every tarball is checked against the manifest's sha512 while it is downloaded). Throws RuntimeIntegrityError on any difference.
 */
export async function verifyInstalledRuntime(name: string, installedStampDir: string, options: VerifyOptions = {}): Promise<void> {
  const temp = await fs.mkdtemp(path.join(options.tempDir ?? os.tmpdir(), "oc-runtime-verify-"));
  try {
    const referenceRoot = await installRuntime(name, temp, { manifest: options.manifest, platform: options.platform, fetch: options.fetch });
    const referenceStamp = await stampDirOf(path.join(referenceRoot, "package.json"));
    if (!referenceStamp) throw new RuntimeIntegrityError(`${name}: the reference install is incomplete`);
    const [expected, actual] = await Promise.all([snapshotTree(referenceStamp), snapshotTree(installedStampDir)]);
    const difference = firstDifference(expected, actual);
    if (difference) throw new RuntimeIntegrityError(`${name}: the installed runtime does not match the pinned manifest (${difference})`);
  } finally { await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined); }
}

export interface ImportDeps extends VerifyOptions {
  /** Entry file URL of the package (installs it first when needed); default: core's resolveRuntimeDepEntry. */
  resolveEntry?(name: string): Promise<string>;
  /** Default: a dynamic import of the entry URL. */
  importEntry?(url: string): Promise<unknown>;
}

const verified = new Map<string, Promise<void>>();

/**
 * importRuntimeDep for an elevated process: resolves the pinned package, verifies the whole installed graph against the manifest
 * (once per process), then imports it straight away. A package that is not under a runtime stamp folder is the application's own
 * development copy and is imported as it is. Rejects with RuntimeIntegrityError on a mismatch.
 */
export async function importVerifiedRuntimeDep<T = unknown>(name: string, deps: ImportDeps = {}): Promise<T> {
  const resolveEntry = deps.resolveEntry ?? (async (n: string) => (await import("@opencursor/core/runtimeDeps")).resolveRuntimeDepEntry(n));
  const entryUrl = await resolveEntry(name);
  const verify = async (): Promise<void> => {
    const stamp = await stampDirOf(fileURLToPath(entryUrl));
    if (stamp) await verifyInstalledRuntime(name, stamp, deps);
  };
  // The result is remembered for the process (not for injected test deps); a failed check is retried on the next call.
  let check = deps.resolveEntry ? undefined : verified.get(name);
  if (!check) {
    check = verify();
    if (!deps.resolveEntry) { verified.set(name, check); check.catch(() => { if (verified.get(name) === check) verified.delete(name); }); }
  }
  await check;
  return await (deps.importEntry ? deps.importEntry(entryUrl) : import(entryUrl)) as T;
}
