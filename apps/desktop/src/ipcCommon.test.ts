/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Fn = (...args: unknown[]) => unknown;
const hoisted = vi.hoisted(() => ({ invoke: new Map<string, (...args: unknown[]) => unknown>(), fire: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: Fn) => { hoisted.invoke.set(channel, fn); },
    on: (channel: string, fn: Fn) => { hoisted.fire.set(channel, fn); },
  },
}));
const { handle, listen } = await import("./ipcCommon");

const main = { id: 1 };
const other = { id: 2 };
const validSender = vi.fn();
const host = {
  window: () => ({ isDestroyed: () => false, webContents: main }) as never,
  workspace: () => undefined, isElevated: () => false, validSender, send: vi.fn(),
};
beforeEach(() => { validSender.mockReset(); hoisted.invoke.clear(); hoisted.fire.clear(); });

describe("handle", () => {
  it("answers the main window and normalizes errors (no paths or stacks leak)", async () => {
    handle(host, "t:ok", (_event, value) => `got ${String(value)}`);
    handle(host, "t:coded", () => { throw new Error("[BAD_PATH] nope\nat secret"); });
    handle(host, "t:raw", () => { throw Object.assign(new Error("ENOENT: C:\secret"), { code: "ENOENT" }); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await hoisted.invoke.get("t:ok")!({ sender: main }, 5)).toBe("got 5");
    await expect(hoisted.invoke.get("t:coded")!({ sender: main })).rejects.toThrow("[BAD_PATH] nope");
    await expect(hoisted.invoke.get("t:raw")!({ sender: main })).rejects.toThrow("[INTERNAL] Unexpected error (ENOENT)");
  });
  it("rejects other windows and untrusted senders before running the handler", async () => {
    const fn = vi.fn();
    handle(host, "t:guard", fn);
    await expect(hoisted.invoke.get("t:guard")!({ sender: other })).rejects.toThrow(/cannot use the desktop API/);
    validSender.mockImplementation(() => { throw new Error("Untrusted desktop IPC sender."); });
    await expect(hoisted.invoke.get("t:guard")!({ sender: main })).rejects.toThrow(/Untrusted/);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("listen", () => {
  it("never throws into Electron and ignores foreign senders", () => {
    const fn = vi.fn(() => { throw new Error("boom"); });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    listen(host, "t:fire", fn);
    expect(() => hoisted.fire.get("t:fire")!({ sender: main })).not.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
    fn.mockClear();
    expect(() => hoisted.fire.get("t:fire")!({ sender: other })).not.toThrow();
    expect(fn).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });
});
