/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import { forbiddenDebugSwitch, setPackaged, smokeEnabled } from "./smokeMode";

afterEach(() => setPackaged(false));

describe("smoke mode", () => {
  it("works for an unpackaged app only", () => {
    setPackaged(false);
    expect(smokeEnabled(["electron", ".", "--smoke-test"])).toBe(true);
    expect(smokeEnabled(["electron", "."])).toBe(false);
    setPackaged(true);
    expect(smokeEnabled(["OpenCursor.exe", "--smoke-test"])).toBe(false);
  });
});

describe("forbiddenDebugSwitch", () => {
  it("finds switches that open a debugger", () => {
    expect(forbiddenDebugSwitch(["a.exe", "--remote-debugging-port=9222"])).toBe("--remote-debugging-port=9222");
    expect(forbiddenDebugSwitch(["a.exe", "--inspect=0"])).toBe("--inspect=0");
    expect(forbiddenDebugSwitch(["a.exe", "--inspect-brk"])).toBe("--inspect-brk");
    expect(forbiddenDebugSwitch(["a.exe", "--remote-debugging-pipe"])).toBe("--remote-debugging-pipe");
  });
  it("ignores everything else", () => {
    expect(forbiddenDebugSwitch(["a.exe", "--portable", "C:/x"])).toBeUndefined();
    expect(forbiddenDebugSwitch(["--inspect"])).toBeUndefined(); // argv[0] is the executable
  });
});

describe("forbiddenDebugSwitch spellings", () => {
  it("also finds single-dash and slash forms and the sandbox switches", () => {
    for (const arg of ["-remote-debugging-port=1", "/remote-debugging-port=1", "--no-sandbox", "--disable-web-security", "--renderer-cmd-prefix=x"]) {
      expect(forbiddenDebugSwitch(["a.exe", arg]), arg).toBe(arg);
    }
  });
  it("does not mistake a longer switch name", () => {
    expect(forbiddenDebugSwitch(["a.exe", "--inspector-theme"])).toBeUndefined();
  });
});
