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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  openPath: vi.fn(async (_file: string) => ""),
  showItemInFolder: vi.fn((_file: string) => undefined),
  showSaveDialog: vi.fn(async (_window: unknown, _options: unknown) => ({ canceled: true, filePath: undefined as string | undefined })),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "downloads" }, clipboard: {},
  dialog: { showSaveDialog: electron.showSaveDialog },
  shell: { openPath: electron.openPath, showItemInFolder: electron.showItemInFolder },
  ipcMain: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => { electron.handlers.set(channel, fn); }, on: () => undefined },
}));
import { fileActionPathProblem, isLaunchable, isViewable, registerSystemApi } from "./systemApi";
import { configureNativeDialogs } from "./web/nativeDialogs";
import type { IpcHost } from "./ipcCommon";

it("opens documents and media but never programs, scripts or macro files", () => {
  for (const file of ["cv.pdf", "photo.PNG", "clip.mp4", "data.csv", "notes.md", "report.docx"]) expect(isLaunchable(file), file).toBe(false);
  for (const file of ["setup.exe", "run.BAT", "x.ps1", "tool.sh", "app.js", "doc.docm", "link.lnk", "Makefile"]) expect(isLaunchable(file), file).toBe(true);
});

it("opens only listed document and media types", () => {
  for (const file of ["cv.pdf", "photo.PNG", "clip.mp4", "song.mp3", "data.csv", "notes.md", "app.log", "pkg.json", "main.ts", "report.docx", "sheet.xlsx", "deck.pptx"]) expect(isViewable(file), file).toBe(true);
  // Types the old denylist let through to the operating system, plus what it already refused.
  for (const file of ["x.msc", "x.appref-ms", "x.application", "x.settingcontent-ms", "x.msix", "x.appinstaller", "x.jnlp", "x.xll", "x.iso", "x.scf", "x.img", "x.vhd", "x.library-ms", "x.search-ms", "x.website", "x.diagcab", "x.unknown"]) expect(isViewable(file), file).toBe(false);
  for (const file of ["setup.exe", "run.BAT", "x.ps1", "tool.sh", "app.js", "app.py", "doc.docm", "sheet.xlsm", "deck.pptm", "old.doc", "old.xls", "link.lnk", "Makefile", "page.html", "page.htm", "pic.svg", "feed.xml", "x.pdf.exe", "x.pdf.", "x.pdf "]) expect(isViewable(file), file).toBe(false);
});

it("refuses network, device, relative and alternate-data-stream paths as text", () => {
  for (const file of ["\\\\host\\share\\x.pdf", "//host/share/x.pdf", "\\\\?\\C:\\x.pdf", "\\\\.\\pipe\\x", "x.pdf", "C:x.pdf", "", "C:\\docs\\x.pdf:evil.exe", "C:\\docs\\x.txt::$DATA"]) expect(fileActionPathProblem(file, true), file).toBeTruthy();
  expect(fileActionPathProblem("C:\\docs\\x.pdf", true)).toBeUndefined();
  expect(fileActionPathProblem("C:/docs/x.pdf", true)).toBeUndefined();
  expect(fileActionPathProblem("/home/me/x.pdf", false)).toBeUndefined();
  expect(fileActionPathProblem("/home/me/a:b.pdf", false)).toBeUndefined();
  expect(fileActionPathProblem("docs/x.pdf", false)).toBeTruthy();
});

describe("desktop:system:fileAction", () => {
  let dir: string;
  const window = { isDestroyed: () => false, webContents: {} };
  const host: IpcHost = { window: () => window as never, workspace: () => undefined, isElevated: () => false, validSender: () => undefined, send: () => undefined };
  const call = (action: string, file: string) => electron.handlers.get("desktop:system:fileAction")!({ sender: window.webContents }, { path: file, action });
  beforeAll(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-fileaction-")));
    for (const name of ["notes.txt", "tool.exe", "x.msc", "page.html"]) await fs.writeFile(path.join(dir, name), "x");
    registerSystemApi(host, { folders: {} as never });
  });
  afterAll(async () => { configureNativeDialogs(() => true); await fs.rm(dir, { recursive: true, force: true }); });
  beforeEach(() => { electron.openPath.mockClear(); electron.showItemInFolder.mockClear(); electron.showSaveDialog.mockClear(); configureNativeDialogs(() => true); });

  it("opens a document at its real path", async () => {
    expect(await call("open", path.join(dir, "notes.txt"))).toEqual({});
    expect(electron.openPath).toHaveBeenCalledWith(path.join(dir, "notes.txt"));
  });

  it("shows anything that is not a listed type in the file manager instead", async () => {
    for (const name of ["tool.exe", "x.msc", "page.html"]) {
      expect(await call("open", path.join(dir, name)), name).toMatchObject({ refused: expect.stringContaining("file manager") });
    }
    expect(electron.openPath).not.toHaveBeenCalled();
    expect(electron.showItemInFolder).toHaveBeenCalledTimes(3);
  });

  it("refuses a network path before touching the file system", async () => {
    // BAD_PATH, not NOT_FOUND: the answer comes from the text of the path, before any lookup that would contact the host.
    for (const action of ["open", "reveal", "save"]) await expect(call(action, process.platform === "win32" ? "\\\\attacker.invalid\\share\\x.pdf" : "relative/x.pdf")).rejects.toThrow(/BAD_PATH/);
    if (process.platform === "win32") await expect(call("open", `${path.join(dir, "notes.txt")}:stream`)).rejects.toThrow(/BAD_PATH/);
    expect(electron.openPath).not.toHaveBeenCalled(); expect(electron.showItemInFolder).not.toHaveBeenCalled();
  });

  it("does not open a link whose target is a program", async () => {
    const link = path.join(dir, "readme.txt");
    try { await fs.symlink(path.join(dir, "tool.exe"), link); } catch { return; /* links not permitted here */ }
    expect(await call("open", link)).toMatchObject({ refused: expect.any(String) });
    expect(electron.openPath).not.toHaveBeenCalled();
  });

  it("reports a missing file and a folder", async () => {
    await expect(call("open", path.join(dir, "gone.txt"))).rejects.toThrow(/NOT_FOUND/);
    await expect(call("open", dir)).rejects.toThrow(/NOT_A_FILE/);
  });

  it("opens the Save dialog for the desktop window but not while a browser has the app", async () => {
    expect(await call("save", path.join(dir, "notes.txt"))).toEqual({});
    expect(electron.showSaveDialog).toHaveBeenCalledTimes(1);
    const blocked: string[] = [];
    configureNativeDialogs(() => false, what => blocked.push(what));
    expect(await call("save", path.join(dir, "notes.txt"))).toEqual({});
    expect(electron.showSaveDialog).toHaveBeenCalledTimes(1);
    expect(blocked).toHaveLength(1);
  });
});
