/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

type Handler = (...args: unknown[]) => unknown;
const hoisted = vi.hoisted(() => {
  const invoke = new Map<string, (...args: unknown[]) => unknown>();
  const fake = () => ({ write() {}, kill() {}, resize() {}, pause() {}, resume() {}, onData() {}, onExit() {} });
  const spawned = vi.fn(() => fake());
  return {
    invoke, bare: vi.fn(() => fake()), downloaded: vi.fn(() => fake()), spawned,
    verified: vi.fn(async (_name: string) => ({ spawn: spawned })),
  };
});

vi.mock("electron", () => ({ ipcMain: { handle: (channel: string, fn: Handler) => { hoisted.invoke.set(channel, fn); }, on: () => undefined } }));
vi.mock("@lydell/node-pty", () => ({ spawn: hoisted.bare }));
vi.mock("@opencursor/core/runtimeDeps", () => ({ importRuntimeDep: async () => ({ spawn: hoisted.downloaded }) }));
vi.mock("./runtimeIntegrity", () => ({ importVerifiedRuntimeDep: hoisted.verified }));

const { disposeTerminals, registerTerminalApi } = await import("./terminalApi");

let work: string;
const sender = { id: 9, once: vi.fn() };
const event = { sender };
const host = {
  window: () => ({ isDestroyed: () => false, webContents: sender }) as never,
  workspace: () => work, isElevated: () => true, validSender: () => undefined, send: vi.fn(),
};

beforeAll(async () => {
  work = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-term-elev-")));
  registerTerminalApi(host);
});
afterAll(async () => { await disposeTerminals(100); await fs.rm(work, { recursive: true, force: true }); });

describe("terminal runtime in an elevated process (L17)", () => {
  it("only loads node-pty through the integrity-checked path", async () => {
    await hoisted.invoke.get("desktop:terminal:create")!(event, { cols: 80, rows: 24 });
    expect(hoisted.verified).toHaveBeenCalledWith("@lydell/node-pty");
    expect(hoisted.spawned).toHaveBeenCalledTimes(1);
    expect(hoisted.bare).not.toHaveBeenCalled();
    expect(hoisted.downloaded).not.toHaveBeenCalled();
  });
});
