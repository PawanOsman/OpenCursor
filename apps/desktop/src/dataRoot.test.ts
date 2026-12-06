/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { applyDataRoot, currentDataRoot, relaunchOptions, resolveDataRoot, type DataRootInput } from "./dataRoot";

const abs = (...parts: string[]) => path.resolve(path.parse(process.cwd()).root, ...parts);
const base = (over: Partial<DataRootInput> = {}): DataRootInput => ({
  env: {}, argv: [], execPath: abs("Apps", "OC", "OpenCursor Desktop.exe"), appPath: abs("repo", "apps", "desktop"), isPackaged: true,
  defaultUserData: abs("Users", "u", "AppData", "Roaming", "OpenCursor Desktop"), tempDir: abs("tmp"), pid: 42, smoke: false, exists: () => false, ...over,
});

describe("resolveDataRoot", () => {
  it("defaults to the app data directory untouched", () => {
    expect(resolveDataRoot(base())).toMatchObject({ mode: "appdata", root: base().defaultUserData });
  });
  it("prefers OPENCURSOR_DATA_DIR over everything", () => {
    const dir = abs("custom", "data");
    const result = resolveDataRoot(base({ smoke: true, env: { OPENCURSOR_DATA_DIR: dir, PORTABLE_EXECUTABLE_DIR: abs("x"), OPENCURSOR_PORTABLE: "1" } }));
    expect(result).toMatchObject({ mode: "custom", root: dir });
  });
  it("rejects a relative OPENCURSOR_DATA_DIR", () => {
    expect(() => resolveDataRoot(base({ env: { OPENCURSOR_DATA_DIR: "data" } }))).toThrow(/absolute/);
  });
  it("uses a throwaway temp directory for smoke runs, ahead of portable detection", () => {
    const result = resolveDataRoot(base({ smoke: true, env: { PORTABLE_EXECUTABLE_DIR: abs("x") } }));
    expect(result).toEqual({ mode: "smoke", root: path.join(abs("tmp"), "opencursor-desktop-smoke-42"), source: "--smoke-test" });
  });
  it("uses data beside the real exe for the electron-builder portable exe", () => {
    const dir = abs("Users", "u", "Desktop", "portable");
    expect(resolveDataRoot(base({ execPath: abs("tmp", "extracted", "app.exe"), env: { PORTABLE_EXECUTABLE_DIR: dir } })))
      .toMatchObject({ mode: "portable", root: path.join(dir, "data") });
  });
  it("detects the portable.flag marker beside a packaged exe", () => {
    const input = base({ exists: (p) => p === path.join(abs("Apps", "OC"), "portable.flag") });
    expect(resolveDataRoot(input)).toMatchObject({ mode: "portable", root: path.join(abs("Apps", "OC"), "data"), source: "portable.flag" });
  });
  it("supports OPENCURSOR_PORTABLE=1 and --portable", () => {
    expect(resolveDataRoot(base({ env: { OPENCURSOR_PORTABLE: "1" } })).mode).toBe("portable");
    expect(resolveDataRoot(base({ argv: ["--portable"] })).mode).toBe("portable");
  });
  it("unpackaged portable uses the app directory, never the electron binary directory", () => {
    const input = base({ isPackaged: false, execPath: abs("repo", "node_modules", "electron", "dist", "electron.exe"), argv: ["--portable"], exists: () => true });
    expect(resolveDataRoot(input).root).toBe(path.join(abs("repo", "apps", "desktop"), "data"));
  });
  it("ignores a portable.flag next to an unpackaged electron binary", () => {
    expect(resolveDataRoot(base({ isPackaged: false, exists: () => true })).mode).toBe("appdata");
  });
});

describe("applyDataRoot", () => {
  const temps: string[] = [];
  const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "oc-dataroot-")); temps.push(d); return d; };
  afterEach(() => { for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const fakeApp = () => { const paths: Record<string, string> = {}; return { paths, app: { setPath: (name: string, value: string) => { paths[name] = value; } } as never }; };

  it("redirects userData, sessionData, logs and crashDumps and exports OPENCURSOR_HOME in portable mode", () => {
    const root = path.join(tmp(), "data"); const { app, paths } = fakeApp(); const env: NodeJS.ProcessEnv = {};
    applyDataRoot(app, { mode: "portable", root, source: "test" }, env, "win32");
    expect(paths).toEqual({ userData: root, sessionData: root, logs: path.join(root, "logs"), crashDumps: path.join(root, "crashDumps") });
    expect(env.OPENCURSOR_HOME).toBe(path.join(root, "home"));
    expect(fs.readdirSync(root)).toEqual([]);
    expect(currentDataRoot()?.root).toBe(root);
  });
  it("also redirects the cache on linux", () => {
    const root = tmp(); const { app, paths } = fakeApp();
    applyDataRoot(app, { mode: "custom", root, source: "test" }, {}, "linux");
    expect(paths.cache).toBe(path.join(root, "cache"));
  });
  it("leaves paths and OPENCURSOR_HOME alone in appdata mode", () => {
    const root = tmp(); const { app, paths } = fakeApp(); const env: NodeJS.ProcessEnv = {};
    applyDataRoot(app, { mode: "appdata", root, source: "default" }, env, "win32");
    expect(paths).toEqual({}); expect(env.OPENCURSOR_HOME).toBeUndefined();
    expect(env.OPENCURSOR_CONTENT_DIR).toBe(path.join(root, "content"));
  });
  it("keeps user content inside the data folder for smoke runs but uses OPENCURSOR_HOME in portable mode", () => {
    const root = tmp(); const { app } = fakeApp(); const env: NodeJS.ProcessEnv = {};
    applyDataRoot(app, { mode: "smoke", root, source: "test" }, env, "win32");
    expect(env.OPENCURSOR_CONTENT_DIR).toBe(path.join(root, "content"));
    const portableEnv: NodeJS.ProcessEnv = {};
    applyDataRoot(app, { mode: "portable", root, source: "test" }, portableEnv, "win32");
    expect(portableEnv.OPENCURSOR_CONTENT_DIR).toBeUndefined();
    expect(portableEnv.OPENCURSOR_HOME).toBe(path.join(root, "home"));
  });
  it("fails loudly when the root is not writable", () => {
    const file = path.join(tmp(), "file"); fs.writeFileSync(file, "x"); const { app, paths } = fakeApp();
    expect(() => applyDataRoot(app, { mode: "portable", root: path.join(file, "data"), source: "test" }, {}, "win32")).toThrow(/not writable/);
    expect(paths).toEqual({});
  });
});

describe("relaunchOptions", () => {
  it("targets the real portable exe when set", () => {
    const file = abs("Users", "u", "OpenCursor-Desktop-portable.exe");
    expect(relaunchOptions({ PORTABLE_EXECUTABLE_FILE: file })).toEqual({ execPath: file, args: [] });
  });
  it("is undefined otherwise", () => {
    expect(relaunchOptions({})).toBeUndefined();
    expect(relaunchOptions({ PORTABLE_EXECUTABLE_FILE: "rel.exe" })).toBeUndefined();
  });
});
