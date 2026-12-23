/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { beginNativeEmbedder, embeddingSuspended, endNativeEmbedder, processAlive, resumeNativeEmbedder, STRIKE_WINDOW_MS } from "./embedGuard";

let dir: string;
const file = () => join(dir, "embedder-guard.json");
/** Only the listed processes exist. */
const only = (...pids: number[]) => (pid: number) => pids.includes(pid);
const MINUTE = 60_000;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "oc-guard-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("embedding crash-loop guard", () => {
  it("leaves nothing behind after a clean load and release", () => {
    expect(beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) })).toBe(true);
    expect(existsSync(file())).toBe(true);
    endNativeEmbedder(dir, true, { pid: 10 });
    expect(existsSync(file())).toBe(false);
    expect(embeddingSuspended(dir)).toBe(false);
  });

  it("suspends local embedding after the host died twice in a row with a session alive", () => {
    expect(beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) })).toBe(true);
    // Host 10 is gone without releasing: one strike, the next host may still try.
    expect(beginNativeEmbedder(dir, { pid: 11, now: MINUTE, alive: only(11) })).toBe(true);
    expect(embeddingSuspended(dir)).toBe(false);
    // Host 11 died too: stop loading the native session.
    expect(beginNativeEmbedder(dir, { pid: 12, now: 2 * MINUTE, alive: only(12) })).toBe(false);
    expect(embeddingSuspended(dir)).toBe(true);
    // It stays off for later hosts, however long they wait.
    expect(beginNativeEmbedder(dir, { pid: 13, now: 50 * MINUTE, alive: only(13) })).toBe(false);
  });

  it("starts again when the user turns it back on", () => {
    beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) });
    beginNativeEmbedder(dir, { pid: 11, now: MINUTE, alive: only(11) });
    beginNativeEmbedder(dir, { pid: 12, now: 2 * MINUTE, alive: only(12) });
    resumeNativeEmbedder(dir);
    expect(embeddingSuspended(dir)).toBe(false);
    expect(beginNativeEmbedder(dir, { pid: 13, now: 3 * MINUTE, alive: only(13) })).toBe(true);
  });

  it("does not count unclean ends that are far apart, such as a forced quit now and then", () => {
    beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) });
    expect(beginNativeEmbedder(dir, { pid: 11, now: MINUTE, alive: only(11) })).toBe(true);
    expect(beginNativeEmbedder(dir, { pid: 12, now: MINUTE + STRIKE_WINDOW_MS + 1, alive: only(12) })).toBe(true);
    expect(embeddingSuspended(dir)).toBe(false);
  });

  it("forgets a strike once a session was released cleanly", () => {
    beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) });
    beginNativeEmbedder(dir, { pid: 11, now: MINUTE, alive: only(11) });
    endNativeEmbedder(dir, true, { pid: 11 });
    beginNativeEmbedder(dir, { pid: 11, now: 2 * MINUTE, alive: only(11) });
    // One more unclean end is a first strike again, not the second.
    expect(beginNativeEmbedder(dir, { pid: 12, now: 3 * MINUTE, alive: only(12) })).toBe(true);
  });

  it("keeps a strike when the host only shuts down, which proves nothing about the teardown", () => {
    beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) });
    beginNativeEmbedder(dir, { pid: 11, now: MINUTE, alive: only(11) });
    endNativeEmbedder(dir, false, { pid: 11 });
    beginNativeEmbedder(dir, { pid: 12, now: 2 * MINUTE, alive: only(12) });
    expect(beginNativeEmbedder(dir, { pid: 13, now: 3 * MINUTE, alive: only(13) })).toBe(false);
  });

  it("does not blame another window that is still running", () => {
    beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) });
    expect(beginNativeEmbedder(dir, { pid: 20, now: MINUTE, alive: only(10, 20) })).toBe(true);
    expect(beginNativeEmbedder(dir, { pid: 21, now: 2 * MINUTE, alive: only(10, 20, 21) })).toBe(true);
    endNativeEmbedder(dir, true, { pid: 20 });
    endNativeEmbedder(dir, true, { pid: 21 });
    endNativeEmbedder(dir, true, { pid: 10 });
    expect(existsSync(file())).toBe(false);
  });

  it("treats a damaged record as no record", () => {
    writeFileSync(file(), "{not json");
    expect(embeddingSuspended(dir)).toBe(false);
    expect(beginNativeEmbedder(dir, { pid: 10, now: 0, alive: only(10) })).toBe(true);
  });

  it("knows this process exists and a made-up one does not", () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 30)).toBe(false);
  });
});
