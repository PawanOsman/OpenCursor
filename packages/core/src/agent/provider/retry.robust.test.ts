/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} } }));
vi.mock("../../stores/featureStore", () => ({ MODEL_CATALOG: [] }));
import { listModels, retryDelayMs, ChatHTTPError } from "../provider";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("retry delay", () => {
  it("uses exponential backoff but never less than Retry-After", () => {
    expect(retryDelayMs(1)).toBe(1000);
    expect(retryDelayMs(3)).toBe(4000);
    expect(retryDelayMs(1, new ChatHTTPError(429, "slow down", 20_000))).toBe(20_000);
    expect(retryDelayMs(6, new ChatHTTPError(429, "slow down", 2_000))).toBe(30_000);
  });
});

describe("listModels", () => {
  it("bounds discovery with its own timeout when no signal is supplied", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new Error("discovery timed out")));
    vi.stubGlobal("fetch", (_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      if (init?.signal?.aborted) reject(init.signal.reason);
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    }));
    await expect(listModels("https://models.example.test/v1", "key", false)).rejects.toThrow("discovery timed out");
    expect(timeout).toHaveBeenCalledWith(30_000);
    timeout.mockRestore();
  });
});
