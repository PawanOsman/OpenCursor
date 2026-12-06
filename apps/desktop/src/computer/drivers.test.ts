/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { decodeWindow, parseStartApps, resolveApp } from "./input/windows";
import { jxa, MacDriver } from "./input/mac";
import { LinuxDriver, parseDesktopEntries, parseStacking, parseWmctrl, xdo } from "./input/linux";
import type { RunFn, RunResult } from "./proc";

const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "", timedOut: false });

describe("Windows driver helpers", () => {
  it("decodes helper windows (base64 UTF-8 titles, bounds, flags)", () => {
    const w = decodeWindow({ id: "0x1f", pid: 7, exe: "Notepad.EXE", t: Buffer.from("Ünïcode - 记事本", "utf8").toString("base64"), x: -10, y: 5, w: 300, ht: 200, fg: true, min: false, el: false });
    expect(w).toEqual({ id: "0x1f", pid: 7, app: "notepad.exe", path: "", title: "Ünïcode - 记事本", bounds: { x: -10, y: 5, width: 300, height: 200 }, focused: true, minimized: false, elevated: false });
  });
  it("carries the full image path of the process, and an empty one when it could not be read", () => {
    const raw = { id: "0x1", pid: 7, exe: "Notepad.EXE", t: "", x: 0, y: 0, w: 1, ht: 1, fg: false, min: false, el: false };
    expect(decodeWindow({ ...raw, path: "C:\\Windows\\System32\\notepad.exe" }).path).toBe("C:\\Windows\\System32\\notepad.exe");
    expect(decodeWindow({ ...raw, path: "" }).path).toBe("");
    expect(decodeWindow({ ...raw, path: 5 as never }).path).toBe("");
    expect(decodeWindow({ ...raw, path: "x".repeat(5000) }).path).toHaveLength(1024);
  });
  it("parses Get-StartApps output and drops malformed or unsafe ids", () => {
    const apps = parseStartApps("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App\tNotepad\r\n{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\notepad.exe\tNotepad Classic\r\nbad line\r\nx;rm -rf\tEvil\r\n");
    expect(apps.map(a => a.name)).toEqual(["Notepad", "Notepad Classic"]);
  });
  it("resolves names: exact, unique prefix, unique substring, ambiguity", () => {
    const apps = [{ id: "a", name: "Notepad" }, { id: "b", name: "Notepad++" }, { id: "c", name: "Calculator" }, { id: "d", name: "Windows Terminal" }];
    expect(resolveApp(apps, "notepad").app?.id).toBe("a");
    expect(resolveApp(apps, "calc").app?.id).toBe("c");
    expect(resolveApp(apps, "terminal").app?.id).toBe("d");
    expect(resolveApp(apps, "note").candidates).toEqual(["Notepad", "Notepad++"]);
    expect(resolveApp(apps, "zzz")).toEqual({ candidates: [] });
  });
});

describe("macOS JXA builders", () => {
  it("builds mouse scripts with the right event types", () => {
    expect(jxa.button("left", "click", 2)).toContain("post(1,p.x,p.y,0,i)");
    expect(jxa.button("right", "down", 1)).toContain("post(3,p.x,p.y,1,1)");
    expect(jxa.button("middle", "up", 1)).toContain("post(26,");
    expect(jxa.move(10.4, 20.6)).toContain("post(5,10,21,0,0)");
    expect(jxa.drag({ x: 1, y: 2 }, { x: 11, y: 12 }, "left", 200)).toContain("post(6,");
  });
  it("inverts our scroll direction for CoreGraphics", () => {
    expect(jxa.wheel(0, 3)).toContain("2,-3,0)");
    expect(jxa.wheel(2, 0)).toContain("2,0,-2)");
  });
  it("encodes typed text as a JSON string literal (no injection)", () => {
    const script = jxa.type("a\"); doShell(\"x");
    expect(script).toBe(`Application('System Events').keystroke(${JSON.stringify("a\"); doShell(\"x")});`);
  });
  it("builds key chords with modifier flags and rejects keys macOS lacks", () => {
    const script = jxa.keys("press", ["ctrl", "shift", "s"]);
    expect(script).toContain("CGEventSetFlags(e,393216)");
    expect(script).toContain("CGEventCreateKeyboardEvent(null,1,true)");
    expect(() => jxa.keys("press", ["insert"])).toThrowError(/not available on macOS/);
  });
  it("runs osascript with argv and maps permission failures", async () => {
    const run = vi.fn<RunFn>(async () => ({ code: 1, stdout: "", stderr: "osascript is not allowed assistive access (1002)", timedOut: false }));
    const driver = new MacDriver(run);
    await expect(driver.button("left", "click")).rejects.toMatchObject({ code: "PERMISSION" });
    expect(run.mock.calls[0][0]).toBe("osascript");
    expect(run.mock.calls[0][1].slice(0, 3)).toEqual(["-l", "JavaScript", "-e"]);
  });
  it("lists windows with the focused app first and hit-tests by bounds", async () => {
    const raw = JSON.stringify([
      { id: "10:0", pid: 10, app: "safari", title: "A", x: 0, y: 0, w: 500, h: 500, focused: false, minimized: false },
      { id: "11:0", pid: 11, app: "notes", title: "B", x: 100, y: 100, w: 200, h: 200, focused: true, minimized: false },
    ]);
    const driver = new MacDriver(async () => ok(raw));
    expect((await driver.windows())[0].app).toBe("notes");
    expect((await driver.windowAt({ x: 150, y: 150 }))?.app).toBe("notes");
    expect((await driver.windowAt({ x: 450, y: 450 }))?.app).toBe("safari");
  });
});

describe("Linux parsers and command builders", () => {
  it("parses wmctrl -lGp and skips sticky/desktop windows", () => {
    const rows = parseWmctrl("0x04200007  0 1234  100  50  800  600  host My Terminal\n0x04200008 -1 99 0 0 1920 1080 host Desktop\n");
    expect(rows).toEqual([{ id: "0x04200007", pid: 1234, x: 100, y: 50, w: 800, h: 600, title: "My Terminal" }]);
  });
  it("parses the stacking order top first", () => {
    expect(parseStacking("_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x1, 0x2, 0x3")).toEqual(["0x3", "0x2", "0x1"]);
  });
  it("reads visible Application desktop entries", () => {
    const apps = parseDesktopEntries([
      { file: "gedit.desktop", text: "[Desktop Entry]\nType=Application\nName=Text Editor\n" },
      { file: "hidden.desktop", text: "[Desktop Entry]\nType=Application\nName=Hidden\nNoDisplay=true\n" },
      { file: "link.desktop", text: "[Desktop Entry]\nType=Link\nName=Link\n" },
    ]);
    expect(apps).toEqual([{ name: "Text Editor", id: "gedit" }]);
  });
  it("builds xdotool argv (text after --, wheel buttons, chords)", () => {
    expect(xdo.type("-rf; x", 12)).toEqual(["type", "--clearmodifiers", "--delay", "12", "--", "-rf; x"]);
    expect(xdo.wheel(0, 3)).toEqual([["click", "--repeat", "3", "--delay", "20", "5"]]);
    expect(xdo.wheel(-2, -1)).toEqual([["click", "--repeat", "1", "--delay", "20", "4"], ["click", "--repeat", "2", "--delay", "20", "6"]]);
    expect(xdo.keys("press", ["ctrl", "shift", "t"])).toEqual(["key", "--clearmodifiers", "ctrl+shift+t"]);
    expect(xdo.button("right", "click", 2)).toEqual(["click", "--repeat", "2", "--delay", "40", "3"]);
  });
  it("is unavailable under Wayland or without xdotool, and says so", async () => {
    const wayland = new LinuxDriver(async () => ok("xdotool version 3"), { sessionType: "wayland", display: ":0" });
    expect((await wayland.start()).ready).toBe(false);
    await expect(wayland.cursor()).rejects.toMatchObject({ code: "UNSUPPORTED", message: expect.stringMatching(/Wayland/) });
    const missing = new LinuxDriver(async () => ({ code: null, stdout: "", stderr: "", timedOut: false, error: "ENOENT" }), { sessionType: "x11", display: ":0" });
    const state = await missing.start();
    expect(state.ready).toBe(false);
    expect(state.detail).toMatch(/xdotool/);
    const noDisplay = new LinuxDriver(async () => ok(), { sessionType: "x11", display: "" });
    expect((await noDisplay.start()).detail).toMatch(/DISPLAY/);
  });
  it("reads the cursor from xdotool and sends clicks", async () => {
    const calls: string[][] = [];
    const run: RunFn = async (_file, args) => { calls.push(args); return ok(args[0] === "getmouselocation" ? "X=12\nY=34\nSCREEN=0\nWINDOW=1\n" : "xdotool version 3"); };
    const driver = new LinuxDriver(run, { sessionType: "x11", display: ":0" });
    expect(await driver.cursor()).toEqual({ x: 12, y: 34 });
    await driver.button("left", "click", 1);
    expect(calls.at(-1)).toEqual(["click", "--repeat", "1", "--delay", "40", "1"]);
  });
});

describe("macOS and Linux resolve a typed application name before it is launched (so the host judges the real name)", () => {
  it("both drivers expose resolveApp, and an unknown name is refused without starting anything", async () => {
    const calls: string[][] = [];
    const run: RunFn = async (file, args) => { calls.push([file, ...args]); return ok("xdotool version 3"); };
    const mac = new MacDriver(run);
    const linux = new LinuxDriver(run, { sessionType: "x11", display: ":0" });
    expect(typeof mac.resolveApp).toBe("function");
    expect(typeof linux.resolveApp).toBe("function");
    await expect(mac.resolveApp("zzz-no-such-application-zzz")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(linux.resolveApp("zzz-no-such-application-zzz")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mac.launch("zzz-no-such-application-zzz")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls.some(c => c[0] === "open" || c[0] === "gtk-launch")).toBe(false);
  });
});
