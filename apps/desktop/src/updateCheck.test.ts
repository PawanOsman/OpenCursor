/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { UpdateChecker, compareVersions, parseUpdateMetadata, releaseUrl, updateFor, type UpdateContext } from "./updateCheck";

const REL = "https://github.com/PawanOsman/OpenCursor/releases";
const entry = (file: string) => ({ file, url: `${REL}/download/0.3.0/${file}`, sha256: "a".repeat(64), size: 1234 });
const metadata = () => JSON.stringify({ desktop: {
  version: "0.3.0", releasedAt: "2027-01-02", notesUrl: `${REL}/tag/0.3.0`,
  downloads: {
    "win32-x64": { installer: entry("OpenCursor-0.3.0-Setup.exe"), portable: entry("OpenCursor-0.3.0-portable.exe") },
    "linux-x64": { installer: entry("OpenCursor-0.3.0-linux-x86_64.AppImage") },
  },
} });
const ctx = (over: Partial<UpdateContext> = {}): UpdateContext => ({ current: "0.2.2", platform: "win32", arch: "x64", portable: false, ...over });

describe("compareVersions", () => {
  it("orders numerically, not as text", () => {
    expect(compareVersions("0.2.2", "0.2.10")).toBeLessThan(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });
  it("sorts a pre-release before its release", () => {
    expect(compareVersions("0.3.0-beta.1", "0.3.0")).toBeLessThan(0);
    expect(compareVersions("0.3.0", "0.3.0-beta.1")).toBeGreaterThan(0);
  });
});

describe("parseUpdateMetadata", () => {
  it("accepts a well-formed file", () => {
    const meta = parseUpdateMetadata(metadata())!;
    expect(meta.version).toBe("0.3.0");
    expect(Object.keys(meta.downloads)).toEqual(["win32-x64", "linux-x64"]);
    expect(meta.downloads["win32-x64"].portable?.file).toBe("OpenCursor-0.3.0-portable.exe");
  });
  it("rejects malformed text, versions and non-object bodies", () => {
    expect(parseUpdateMetadata("not json")).toBeUndefined();
    expect(parseUpdateMetadata("[]")).toBeUndefined();
    expect(parseUpdateMetadata(JSON.stringify({ desktop: { version: "latest" } }))).toBeUndefined();
    expect(parseUpdateMetadata(JSON.stringify({ desktop: { version: "0.3" } }))).toBeUndefined();
    expect(parseUpdateMetadata(JSON.stringify({ version: "0.3.0" }))).toBeUndefined();
  });
  it("drops download links that do not point at this repository's releases", () => {
    const raw = JSON.parse(metadata());
    raw.desktop.downloads["win32-x64"].installer.url = "https://evil.example/OpenCursor-Setup.exe";
    raw.desktop.downloads["linux-x64"].installer.url = "http://github.com/PawanOsman/OpenCursor/releases/download/0.3.0/x.AppImage";
    raw.desktop.notesUrl = "https://github.com/someone-else/OpenCursor/releases/tag/0.3.0";
    const meta = parseUpdateMetadata(JSON.stringify(raw))!;
    expect(meta.downloads).toEqual({});
    expect(meta.notesUrl).toBeUndefined();
  });
  it("checks the address the browser would open, not the text of the link", () => {
    for (const link of [
      "https://github.com/PawanOsman/OpenCursor/releases/../../../evil/repo/releases/download/v1/x.exe",
      "https://github.com/PawanOsman/OpenCursor/releases/%2e%2e/%2E%2E/%2e%2e/evil/repo/releases/download/v1/x.exe",
      "https://github.com/PawanOsman/OpenCursor/releases/..\\..\\..\\evil\\repo\\x.exe",
      "https://github.com/PawanOsman/OpenCursor/releases/download/..%2f..%2f..%2f..%2fevil/x.exe",
      "https://github.com/PawanOsman/OpenCursor/releases/./../x",
      "https://github.com/PawanOsman/OpenCursor/releases",
      "https://github.com/PawanOsman/OpenCursorX/releases/tag/1",
      "https://user:pw@github.com/PawanOsman/OpenCursor/releases/tag/1",
      "https://user@github.com/PawanOsman/OpenCursor/releases/tag/1",
      "https://github.com:8443/PawanOsman/OpenCursor/releases/tag/1",
      "https://github.com.evil.example/PawanOsman/OpenCursor/releases/tag/1",
      "https://github.com@evil.example/PawanOsman/OpenCursor/releases/tag/1",
      "http://github.com/PawanOsman/OpenCursor/releases/tag/1",
      "javascript:alert(1)//github.com/PawanOsman/OpenCursor/releases/", "", 5, null,
    ]) expect(releaseUrl(link), String(link)).toBeUndefined();
    expect(releaseUrl(`${REL}/download/0.3.0/OpenCursor-0.3.0-Setup.exe`)).toBe(`${REL}/download/0.3.0/OpenCursor-0.3.0-Setup.exe`);
    expect(releaseUrl(`${REL}/download/0.3.0/../0.3.1/x.exe`)).toBe(`${REL}/download/0.3.1/x.exe`);
    expect(releaseUrl(`${REL}/tag/0.3.0?x=1#notes`)).toBe(`${REL}/tag/0.3.0?x=1#notes`);
    const raw = JSON.parse(metadata());
    raw.desktop.downloads["win32-x64"].installer.url = "https://github.com/PawanOsman/OpenCursor/releases/../../../evil/repo/releases/download/v1/x.exe";
    expect(parseUpdateMetadata(JSON.stringify(raw))!.downloads["win32-x64"]).toBeUndefined();
  });
  it("ignores other sections of the file", () => {
    const raw = JSON.parse(metadata());
    raw.extension = { version: "9.9.9" };
    expect(parseUpdateMetadata(JSON.stringify(raw))!.version).toBe("0.3.0");
  });
  it("ignores a malformed checksum instead of trusting it", () => {
    const raw = JSON.parse(metadata());
    raw.desktop.downloads["win32-x64"].installer.sha256 = "zzz";
    expect(parseUpdateMetadata(JSON.stringify(raw))!.downloads["win32-x64"].installer.sha256).toBeUndefined();
  });
});

describe("updateFor", () => {
  const meta = parseUpdateMetadata(metadata())!;
  it("offers the installer for the running platform", () => {
    expect(updateFor(meta, ctx())).toMatchObject({ version: "0.3.0", current: "0.2.2", fileName: "OpenCursor-0.3.0-Setup.exe", url: `${REL}/download/0.3.0/OpenCursor-0.3.0-Setup.exe` });
    expect(updateFor(meta, ctx({ platform: "linux" }))?.fileName).toBe("OpenCursor-0.3.0-linux-x86_64.AppImage");
  });
  it("offers the single-file build to a portable install", () => {
    expect(updateFor(meta, ctx({ portable: true }))?.fileName).toBe("OpenCursor-0.3.0-portable.exe");
    expect(updateFor(meta, ctx({ platform: "linux", portable: true }))?.fileName).toBe("OpenCursor-0.3.0-linux-x86_64.AppImage");
  });
  it("is silent when up to date or ahead", () => {
    expect(updateFor(meta, ctx({ current: "0.3.0" }))).toBeUndefined();
    expect(updateFor(meta, ctx({ current: "0.4.0" }))).toBeUndefined();
  });
  it("points a platform without a build at the release notes", () => {
    const info = updateFor(meta, ctx({ platform: "darwin", arch: "arm64" }))!;
    expect(info.url).toBe(`${REL}/tag/0.3.0`);
    expect(info.fileName).toBeUndefined();
  });
  it("says nothing when there is neither a build nor a notes page", () => {
    expect(updateFor({ version: "0.3.0", downloads: {} }, ctx())).toBeUndefined();
  });
});

describe("UpdateChecker", () => {
  const make = (fetchText: (url: string) => Promise<string>, over: { enabled?: () => boolean; now?: () => number } = {}) =>
    new UpdateChecker({ url: "https://example.test/metadata.json", context: () => ctx(), enabled: over.enabled ?? (() => true), fetchText: (url) => fetchText(url), now: over.now });

  it("returns the update and shares one request across callers and for an hour", async () => {
    let now = 1_000;
    const fetchText = vi.fn(async () => metadata());
    const checker = make(fetchText, { now: () => now });
    const [a, b] = await Promise.all([checker.check(), checker.check()]);
    expect(a?.version).toBe("0.3.0");
    expect(b).toEqual(a);
    expect(fetchText).toHaveBeenCalledTimes(1);
    now += 30 * 60 * 1000;
    await checker.check();
    expect(fetchText).toHaveBeenCalledTimes(1);
    now += 31 * 60 * 1000;
    await checker.check();
    expect(fetchText).toHaveBeenCalledTimes(2);
  });

  it("never touches the network while checking is turned off", async () => {
    const fetchText = vi.fn(async () => metadata());
    let on = false;
    const checker = make(fetchText, { enabled: () => on });
    expect(await checker.check()).toBeUndefined();
    expect(fetchText).not.toHaveBeenCalled();
    on = true;
    expect((await checker.check())?.version).toBe("0.3.0");
    on = false;
    expect(await checker.check()).toBeUndefined();
  });

  it("treats a failed or invalid answer as no update and retries after ten minutes", async () => {
    let now = 0;
    const fetchText = vi.fn<(url: string) => Promise<string>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("<html>captive portal</html>").mockResolvedValue(metadata());
    const checker = make(fetchText, { now: () => now });
    expect(await checker.check()).toBeUndefined();
    now += 5 * 60 * 1000;
    expect(await checker.check()).toBeUndefined();
    expect(fetchText).toHaveBeenCalledTimes(1);
    now += 6 * 60 * 1000;
    expect(await checker.check()).toBeUndefined();
    expect(fetchText).toHaveBeenCalledTimes(2);
    now += 11 * 60 * 1000;
    expect((await checker.check())?.version).toBe("0.3.0");
  });
});

describe("the committed metadata.json", () => {
  const file = path.resolve(__dirname, "../../../metadata.json");
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8")) as { version: string };
  const meta = parseUpdateMetadata(fs.readFileSync(file, "utf8"));
  // The file is regenerated only after a release is published (pnpm release:metadata), so a version bump commit
  // legitimately carries the previous release's metadata: it may lag the app version but must never be ahead of it.
  it("parses, is not ahead of the app, and has a build for every shipped platform", () => {
    expect(meta).toBeDefined();
    expect(compareVersions(meta!.version, pkg.version)).toBeLessThanOrEqual(0);
    expect(Object.keys(meta!.downloads).sort()).toEqual(["linux-arm64", "linux-x64", "win32-x64"]);
    for (const entry of Object.values(meta!.downloads)) expect(entry.installer.url).toContain(`/download/${meta!.version}/`);
  });
  it("makes no banner for the version it describes", () => {
    expect(updateFor(meta!, ctx({ current: meta!.version }))).toBeUndefined();
  });
});
