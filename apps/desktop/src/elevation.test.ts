/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { detectElevation, integrityLevelOf, type RunProgram } from "./elevation";

const csv = (sid: string) => `"Everyone","Well-known group","S-1-1-0","Mandatory group"\r\n"Mandatory Label\X Mandatory Level","Label","${sid}","Mandatory group, Enabled by default, Enabled group"\r\n`;
const env = { SystemRoot: "C:\\Windows" } as NodeJS.ProcessEnv;

describe("detectElevation", () => {
  it("reads the integrity label from whoami and never starts PowerShell", async () => {
    const run = vi.fn<RunProgram>(async () => ({ stdout: csv("S-1-16-12288") }));
    expect(await detectElevation(run, env, "win32")).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toBe("C:\\Windows\\System32\\whoami.exe");
    for (const [sid, expected] of [["S-1-16-8192", false], ["S-1-16-4096", false], ["S-1-16-16384", true]] as const) {
      expect(await detectElevation(async () => ({ stdout: csv(sid) }), env, "win32")).toBe(expected);
    }
  });

  it("falls back to PowerShell when whoami fails or prints no label", async () => {
    const run = vi.fn<RunProgram>(async (file) => { if (file.endsWith("whoami.exe")) throw new Error("missing"); return { stdout: "True\r\n" }; });
    expect(await detectElevation(run, env, "win32")).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    const noLabel = vi.fn<RunProgram>(async (file) => ({ stdout: file.endsWith("whoami.exe") ? "garbage" : "False" }));
    expect(await detectElevation(noLabel, env, "win32")).toBe(false);
    expect(noLabel).toHaveBeenCalledTimes(2);
  });

  it("uses the uid elsewhere without spawning anything", async () => {
    const run = vi.fn<RunProgram>();
    expect(await detectElevation(run, env, "linux", () => 0)).toBe(true);
    expect(await detectElevation(run, env, "darwin", () => 501)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("parses the label SID", () => {
    expect(integrityLevelOf(csv("S-1-16-12288"))).toBe(12288);
    expect(integrityLevelOf("nothing")).toBeUndefined();
  });
});
