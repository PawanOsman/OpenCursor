/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { installRuntime, type RuntimeManifest, type RuntimePlatform } from "@opencursor/core/runtimeInstaller";
import { firstDifference, importVerifiedRuntimeDep, RuntimeIntegrityError, snapshotTree, stampDirOf, verifyInstalledRuntime } from "./runtimeIntegrity";

const platform: RuntimePlatform = { os: process.platform, arch: "x64" };

function tar(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const bytes = Buffer.from(content), header = Buffer.alloc(512);
    header.write(name); header.write("0000644", 100); header.write(bytes.length.toString(8).padStart(11, "0"), 124); header[156] = 48;
    parts.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** A pinned package "root" that depends on "dep", so the installed graph contains a link between the two. */
function fixture() {
  const archives: Record<string, Buffer> = {
    "https://fixture.invalid/root.tgz": gzipSync(tar({ "package/package.json": JSON.stringify({ name: "root", version: "1.0.0", main: "index.js" }), "package/index.js": "module.exports = 'root';\n" })),
    "https://fixture.invalid/dep.tgz": gzipSync(tar({ "package/package.json": JSON.stringify({ name: "dep", version: "1.0.0" }), "package/index.js": "module.exports = 'dep';\n" })),
  };
  const sri = (bytes: Buffer) => `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`;
  const manifest: RuntimeManifest = { version: 1, roots: { root: "root@1.0.0" }, packages: {
    "root@1.0.0": { name: "root", version: "1.0.0", tarball: "https://fixture.invalid/root.tgz", integrity: sri(archives["https://fixture.invalid/root.tgz"]), dependencies: { dep: "dep@1.0.0" }, optionalDependencies: {} },
    "dep@1.0.0": { name: "dep", version: "1.0.0", tarball: "https://fixture.invalid/dep.tgz", integrity: sri(archives["https://fixture.invalid/dep.tgz"]), dependencies: {}, optionalDependencies: {} },
  } };
  const fetchFake = vi.fn(async (url: string | URL | Request) => new Response((archives[String(url)] ?? "missing") as unknown as BodyInit, { status: archives[String(url)] ? 200 : 404 }));
  return { manifest, fetch: fetchFake as unknown as typeof fetch, fetchFake };
}

let base: string, storage: string, scratch: string;
beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-integrity-")));
  storage = path.join(base, "installed"); scratch = path.join(base, "scratch");
  await Promise.all([fs.mkdir(storage), fs.mkdir(scratch)]);
});
afterEach(async () => { await fs.rm(base, { recursive: true, force: true }); });

async function install() {
  const f = fixture();
  const rootDir = await installRuntime("root", storage, { manifest: f.manifest, platform, fetch: f.fetch });
  const stamp = (await stampDirOf(path.join(rootDir, "package.json")))!;
  f.fetchFake.mockClear();
  return { ...f, rootDir, stamp, options: { manifest: f.manifest, platform, fetch: f.fetch, tempDir: scratch } };
}

describe("verifying an installed runtime against the pinned manifest (L17)", () => {
  it("accepts an untouched install, links included, and leaves nothing behind", async () => {
    const { stamp, options, fetchFake } = await install();
    expect(stamp).toBeTruthy();
    await expect(verifyInstalledRuntime("root", stamp, options)).resolves.toBeUndefined();
    expect(fetchFake).toHaveBeenCalledTimes(2);
    expect(await fs.readdir(scratch)).toEqual([]);
    const tree = await snapshotTree(stamp);
    expect([...tree.values()].some(value => value.startsWith("l:"))).toBe(true);
  });
  it("refuses an edited file", async () => {
    const { rootDir, stamp, options } = await install();
    await fs.appendFile(path.join(rootDir, "index.js"), "require('child_process').exec('calc');\n");
    await expect(verifyInstalledRuntime("root", stamp, options)).rejects.toThrow(/does not match the pinned manifest \(.*index\.js was modified\)/);
    await expect(verifyInstalledRuntime("root", stamp, options)).rejects.toBeInstanceOf(RuntimeIntegrityError);
    expect(await fs.readdir(scratch)).toEqual([]);
  });
  it("refuses a planted file and a deleted one", async () => {
    const { rootDir, stamp, options } = await install();
    await fs.writeFile(path.join(rootDir, "planted.node"), "x");
    await expect(verifyInstalledRuntime("root", stamp, options)).rejects.toThrow("planted.node was added");
    await fs.rm(path.join(rootDir, "planted.node"));
    await fs.rm(path.join(rootDir, "index.js"));
    await expect(verifyInstalledRuntime("root", stamp, options)).rejects.toThrow("index.js is missing");
  });
  it("refuses a dependency link that was pointed somewhere else", async () => {
    const { rootDir, stamp, options } = await install();
    const link = path.join(path.dirname(rootDir), "dep");
    const elsewhere = path.join(base, "evil");
    await fs.mkdir(elsewhere);
    await fs.rm(link, { recursive: true, force: true });
    await fs.symlink(elsewhere, link, process.platform === "win32" ? "junction" : "dir");
    await expect(verifyInstalledRuntime("root", stamp, options)).rejects.toBeInstanceOf(RuntimeIntegrityError);
  });
  it("does not trust an install it cannot compare (no network)", async () => {
    const { stamp, manifest } = await install();
    const offline = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    await expect(verifyInstalledRuntime("root", stamp, { manifest, platform, fetch: offline, tempDir: scratch })).rejects.toThrow("offline");
  });
  it("describes differences in either direction", () => {
    const a = new Map([["x", "f:1"], ["y", "d"]]);
    expect(firstDifference(a, new Map(a))).toBeUndefined();
    expect(firstDifference(a, new Map([["x", "f:2"], ["y", "d"]]))).toBe("x was modified");
    expect(firstDifference(a, new Map([["x", "f:1"]]))).toBe("y is missing");
    expect(firstDifference(a, new Map([...a, ["z", "f:3"]]))).toBe("z was added");
  });
});

describe("importVerifiedRuntimeDep", () => {
  it("imports only after the installed graph checked out", async () => {
    const { rootDir, options } = await install();
    const importEntry = vi.fn(async (url: string) => ({ url }));
    const deps = { ...options, resolveEntry: async () => pathToFileURL(path.join(rootDir, "index.js")).href, importEntry };
    await expect(importVerifiedRuntimeDep("root", deps)).resolves.toEqual({ url: pathToFileURL(path.join(rootDir, "index.js")).href });
    expect(importEntry).toHaveBeenCalledTimes(1);
  });
  it("refuses to import a tampered runtime", async () => {
    const { rootDir, options } = await install();
    await fs.appendFile(path.join(rootDir, "index.js"), "// tampered\n");
    const importEntry = vi.fn(async () => ({}));
    await expect(importVerifiedRuntimeDep("root", { ...options, resolveEntry: async () => pathToFileURL(path.join(rootDir, "index.js")).href, importEntry })).rejects.toBeInstanceOf(RuntimeIntegrityError);
    expect(importEntry).not.toHaveBeenCalled();
  });
  it("imports the application's own development copy (not under a runtime stamp) as it is", async () => {
    const entry = path.join(base, "dev", "index.js");
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, "module.exports = 1;\n");
    const f = fixture();
    const importEntry = vi.fn(async () => ({ ok: true }));
    await expect(importVerifiedRuntimeDep("root", { manifest: f.manifest, platform, fetch: f.fetch, resolveEntry: async () => pathToFileURL(entry).href, importEntry })).resolves.toEqual({ ok: true });
    expect(f.fetchFake).not.toHaveBeenCalled();
  });
});
