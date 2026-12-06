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
  const fire = new Map<string, (...args: unknown[]) => unknown>();
  interface FakePty {
    write: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>;
    onData(cb: (data: string) => void): void; onExit(cb: (event: { exitCode: number }) => void): void; exitNow(): void;
  }
  const state: { ptys: FakePty[]; exitOnKill: boolean } = { ptys: [], exitOnKill: true };
  const spawn = () => {
    const exits: Array<(event: { exitCode: number }) => void> = [];
    const pty: FakePty = {
      write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(),
      kill: vi.fn(() => { if (state.exitOnKill) setTimeout(() => pty.exitNow(), 25); }),
      onData() { /* unused */ }, onExit(cb) { exits.push(cb); },
      exitNow() { for (const cb of exits) cb({ exitCode: 0 }); },
    };
    state.ptys.push(pty);
    return pty;
  };
  return { invoke, fire, state, spawn };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => { hoisted.invoke.set(channel, fn); },
    on: (channel: string, fn: Handler) => { hoisted.fire.set(channel, fn); },
  },
}));
vi.mock("@lydell/node-pty", () => ({ spawn: hoisted.spawn }));
vi.mock("@opencursor/core/runtimeDeps", () => ({ importRuntimeDep: async () => ({ spawn: hoisted.spawn }) }));

const { disposeTerminals, registerTerminalApi } = await import("./terminalApi");

let work: string;
const sender = { id: 7, once: vi.fn() };
const event = { sender };
const host = {
  window: () => ({ isDestroyed: () => false, webContents: sender }) as never,
  workspace: () => work, isElevated: () => false, validSender: () => undefined, send: vi.fn(),
};

beforeAll(async () => {
  work = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-term-")));
  registerTerminalApi(host);
});
afterAll(async () => { await disposeTerminals(100); await fs.rm(work, { recursive: true, force: true }); });

const create = async () => (await hoisted.invoke.get("desktop:terminal:create")!(event, { cols: 80, rows: 24 })) as { id: string };
const lastPty = () => hoisted.state.ptys[hoisted.state.ptys.length - 1];

describe("terminal write", () => {
  it("passes keystrokes containing NUL (Ctrl+Space) through and ignores non-strings", async () => {
    const { id } = await create();
    const pty = lastPty();
    hoisted.fire.get("desktop:terminal:write")!(event, id, "\u0000");
    expect(pty.write).toHaveBeenCalledWith("\u0000");
    hoisted.fire.get("desktop:terminal:write")!(event, id, 5);
    expect(pty.write).toHaveBeenCalledTimes(1);
    await disposeTerminals(500);
  });
});

describe("terminal teardown", () => {
  it("still kills the pty of a shell that exited on its own (releases its conhost)", async () => {
    const { id } = await create();
    const pty = lastPty();
    pty.exitNow();
    expect((await hoisted.invoke.get("desktop:terminal:list")!(event) as Array<{ alive: boolean }>)[0].alive).toBe(false);
    await hoisted.invoke.get("desktop:terminal:kill")!(event, id);
    expect(pty.kill).toHaveBeenCalledTimes(1);
    expect(await hoisted.invoke.get("desktop:terminal:list")!(event)).toEqual([]);
  });

  it("disposeTerminals resolves only after every shell has exited", async () => {
    hoisted.state.exitOnKill = true;
    await create(); await create();
    const [a, b] = hoisted.state.ptys.slice(-2);
    let exited = 0;
    for (const pty of [a, b]) { const original = pty.exitNow; pty.exitNow = () => { exited++; original(); }; }
    const started = Date.now();
    await disposeTerminals(2000);
    expect(a.kill).toHaveBeenCalled(); expect(b.kill).toHaveBeenCalled();
    expect(exited).toBe(2);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("gives up waiting for a shell that never exits", async () => {
    hoisted.state.exitOnKill = false;
    await create();
    const started = Date.now();
    await disposeTerminals(80);
    expect(Date.now() - started).toBeLessThan(1000);
    hoisted.state.exitOnKill = true;
  });

  it("is safe to call twice", async () => {
    await expect(Promise.all([disposeTerminals(50), disposeTerminals(50)])).resolves.toBeDefined();
  });
});
