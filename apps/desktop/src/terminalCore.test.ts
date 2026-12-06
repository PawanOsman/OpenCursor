/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { chunkText, discoverProfiles, FlowControl, OutputRing, shellEnvironment, TerminalRegistry } from "./terminalCore";

describe("OutputRing", () => {
  it("keeps only the last characters", () => {
    const ring = new OutputRing(10);
    ring.append("12345"); ring.append("67890"); expect(ring.snapshot()).toBe("1234567890");
    ring.append("abc"); expect(ring.snapshot()).toBe("4567890abc");
    expect(ring.length).toBe(10);
    ring.append("x".repeat(25)); expect(ring.snapshot()).toBe("x".repeat(10));
    ring.append(""); expect(ring.length).toBe(10);
  });
  it("stays bounded under many small appends", () => {
    const ring = new OutputRing(100);
    for (let i = 0; i < 1000; i++) ring.append(String(i % 10).repeat(7));
    expect(ring.length).toBe(100);
    expect(ring.snapshot().length).toBe(100);
  });
});

describe("FlowControl", () => {
  it("pauses above the high mark and resumes at the low mark", () => {
    const flow = new FlowControl(200, 50);
    expect(flow.sent(150)).toBe(false);
    expect(flow.sent(60)).toBe(true);
    expect(flow.paused).toBe(true);
    expect(flow.sent(10)).toBe(false);
    expect(flow.ack(100)).toBe(false);
    expect(flow.ack(100)).toBe(true);
    expect(flow.unacked).toBe(20);
    expect(flow.paused).toBe(false);
  });
  it("never goes negative and resets on re-attach", () => {
    const flow = new FlowControl(10, 5);
    flow.ack(100); expect(flow.unacked).toBe(0);
    flow.sent(50); expect(flow.paused).toBe(true);
    expect(flow.reset()).toBe(true);
    expect(flow.unacked).toBe(0); expect(flow.paused).toBe(false);
  });
});

describe("chunkText", () => {
  it("splits without breaking surrogate pairs", () => {
    expect(chunkText("abcdef", 4)).toEqual(["abcd", "ef"]);
    expect(chunkText("", 4)).toEqual([]);
    const pieces = chunkText("ab😀cd", 3);
    expect(pieces.join("")).toBe("ab😀cd");
    for (const piece of pieces) expect(piece).not.toMatch(/[\ud800-\udbff]$/);
  });
});

describe("TerminalRegistry ownership", () => {
  it("only the creating sender can reach an id", () => {
    const registry = new TerminalRegistry<{ n: number }>(3);
    const a = registry.create(1, () => ({ n: 1 }));
    expect(registry.get(a.id, 1).n).toBe(1);
    expect(() => registry.get(a.id, 2)).toThrow(/NO_SUCH_ID/);
    expect(() => registry.get("t999", 1)).toThrow(/NO_SUCH_ID/);
    expect(() => registry.get({}, 1)).toThrow(/NO_SUCH_ID/);
    expect(registry.find(a.id, 2)).toBeUndefined();
    expect(registry.list(2)).toEqual([]);
    expect(registry.list(1)).toHaveLength(1);
  });
  it("limits terminals per sender and frees slots", () => {
    const registry = new TerminalRegistry<number>(2);
    const first = registry.create(1, () => 1);
    registry.create(1, () => 2);
    expect(() => registry.create(1, () => 3)).toThrow(/LIMIT/);
    registry.create(2, () => 4);
    registry.remove(first.id);
    expect(registry.create(1, () => 5).value).toBe(5);
  });
});

describe("profiles and environment", () => {
  it("offers PowerShell and cmd on Windows, plus Git Bash when installed", async () => {
    const list = await discoverProfiles("win32", { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\System32\\cmd.exe" }, async file => /bash\.exe$/.test(file));
    expect(list.map(p => p.id)).toEqual(["powershell", "cmd", "git-bash"]);
    expect(list[0].args).toEqual(["-NoLogo"]);
  });
  it("uses $SHELL first on unix and skips duplicates", async () => {
    const list = await discoverProfiles("linux", { SHELL: "/usr/bin/zsh" }, async file => file === "/usr/bin/zsh" || file === "/bin/bash" || file === "/bin/sh");
    expect(list.map(p => p.id)).toEqual(["zsh", "bash", "sh"]);
    expect(list.every(p => p.args[0] === "-l")).toBe(true);
  });
  it("builds a string-only environment", () => {
    const env = shellEnvironment({ A: "1", B: undefined, ELECTRON_RUN_AS_NODE: "1" });
    expect(env.A).toBe("1");
    expect("B" in env).toBe(false);
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.TERM).toBe("xterm-256color");
    expect(env.TERM_PROGRAM).toBe("OpenCursor");
  });
});
