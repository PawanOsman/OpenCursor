/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { installProcessGuards, redactText } from "./processGuards";

describe("redactText", () => {
  it("hides tokens, keys and the home folder", () => {
    const text = redactText("failed: Authorization: Bearer abcdef123456 key=sk-abcdefghijklmnop1234 at C:\\Users\\bob\\x.ts password=hunter22", "C:\\Users\\bob");
    expect(text).not.toMatch(/abcdef123456|sk-abcdef|hunter22|bob/);
    expect(text).toContain("~");
  });
});

describe("installProcessGuards", () => {
  const setup = (starting: boolean) => {
    const calls = { logs: [] as string[], dialogs: [] as string[], exits: [] as number[] };
    const handlers: Record<string, (e: unknown) => void> = {};
    installProcessGuards({ on: (event, fn) => { handlers[event] = fn; } }, {
      log: m => calls.logs.push(m), starting: () => starting, showError: (_t, m) => calls.dialogs.push(m), exit: c => calls.exits.push(c),
    });
    return { calls, handlers };
  };
  it("logs a rejection and keeps running", () => {
    const { calls, handlers } = setup(true);
    handlers.unhandledRejection(new Error("boom token=abcdefgh"));
    expect(calls.logs[0]).toMatch(/Unhandled promise rejection: Error: boom/);
    expect(calls.logs[0]).not.toContain("abcdefgh");
    expect(calls.dialogs).toEqual([]);
    expect(calls.exits).toEqual([]);
  });
  it("shows a dialog and exits for an uncaught exception during startup", () => {
    const { calls, handlers } = setup(true);
    handlers.uncaughtException(new Error("no window"));
    handlers.uncaughtException(new Error("again"));
    expect(calls.dialogs).toEqual(["no window"]);
    expect(calls.exits).toEqual([1]);
  });
  it("only logs an uncaught exception once the app is running", () => {
    const { calls, handlers } = setup(false);
    handlers.uncaughtException(new Error("late"));
    expect(calls.logs[0]).toMatch(/Uncaught exception/);
    expect(calls.dialogs).toEqual([]);
    expect(calls.exits).toEqual([]);
  });
});
