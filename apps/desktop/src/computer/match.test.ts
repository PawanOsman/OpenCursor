/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { DEFAULT_BLOCKED_APPS } from "@opencursor/core/agent/computer/types";
import { matchAny, matchApp, maskedWindows } from "./match";

const win = (app: string, title: string, minimized = false): ComputerWindowInfo => ({ id: "0x1", pid: 1, app, title, bounds: { x: 0, y: 0, width: 10, height: 10 }, focused: false, minimized });

describe("matchApp", () => {
  it("matches process names with or without .exe", () => {
    expect(matchApp("notepad", { app: "notepad.exe", title: "" })).toBe(true);
    expect(matchApp("notepad.exe", { app: "notepad.exe", title: "" })).toBe(true);
    expect(matchApp("NOTEPAD", { app: "notepad.exe", title: "" })).toBe(true);
    expect(matchApp("note", { app: "notepad.exe", title: "" })).toBe(false);
  });
  it("supports * wildcards and title: patterns", () => {
    expect(matchApp("note*", { app: "notepad.exe", title: "" })).toBe(true);
    expect(matchApp("title:*Invoice*", { app: "x.exe", title: "March Invoice 12.pdf - Reader" })).toBe(true);
    expect(matchApp("title:*Invoice*", { app: "x.exe", title: "Report" })).toBe(false);
    expect(matchApp("*", { app: "anything.exe", title: "" })).toBe(true);
  });
  it("treats regex characters literally", () => {
    expect(matchApp("a.b", { app: "axb.exe", title: "" })).toBe(false);
    expect(matchApp("title:(x)", { app: "a", title: "(x)" })).toBe(true);
  });
  it("ignores empty patterns", () => {
    expect(matchApp("  ", { app: "a", title: "" })).toBe(false);
  });
});

describe("maskedWindows with the default blocked list", () => {
  it("covers password managers and security prompts, not ordinary apps", () => {
    const wins = [win("1password.exe", "1Password"), win("consent.exe", "User Account Control"), win("notepad.exe", "Untitled"), win("bitwarden.exe", "Bitwarden", true), win("chrome.exe", "Windows Security alert")];
    const hit = maskedWindows(wins, DEFAULT_BLOCKED_APPS).map(w => w.app);
    expect(hit).toEqual(["1password.exe", "consent.exe", "chrome.exe"]);
    expect(matchAny(DEFAULT_BLOCKED_APPS, { app: "keepassxc.exe", title: "" })).toBe(true);
  });
  it("returns nothing for an empty pattern list", () => {
    expect(maskedWindows([win("a.exe", "t")], [])).toEqual([]);
  });
});
