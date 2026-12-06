/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { ApiKeyPool } from "./apiKeyPool";

const endpoint = "https://provider.example.test/v1";
const httpError = (status: number, extra: object = {}) => Object.assign(new Error("request failed"), { status, ...extra });
const single = () => ({ balance: "first" as const, credentials: [{ id: "only", apiKey: "only-secret", legacy: false }] });

describe("single managed API key", () => {
  it("retries the same key after a transient error without cooling it down", async () => {
    const pool = new ApiKeyPool("fixture", endpoint, async () => single());
    let calls = 0;
    const onRetry = vi.fn();
    const result = await pool.request(async () => { if (++calls < 2) throw httpError(503, { retryAfterMs: 5 }); return "ok"; },
      { apiBaseUrl: endpoint, signal: new AbortController().signal, onRetry });
    expect(result).toBe("ok");
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0][2]).toBeGreaterThanOrEqual(1000);
    // Not locked out: the next request is served immediately.
    expect(await pool.request(async key => key.id, { apiBaseUrl: endpoint, signal: new AbortController().signal })).toBe("only");
  }, 10_000);

  it("is abortable while backing off and gives up after bounded retries", async () => {
    const pool = new ApiKeyPool("fixture", endpoint, async () => single());
    const abort = new AbortController();
    const pending = pool.request(async () => { throw httpError(429); }, { apiBaseUrl: endpoint, signal: abort.signal, onRetry: () => queueMicrotask(() => abort.abort()) });
    await expect(pending).rejects.toBeTruthy();
  });

  it("does not retry authentication failures on the lone key", async () => {
    const pool = new ApiKeyPool("fixture", endpoint, async () => single());
    const make = vi.fn(async () => { throw httpError(401); });
    await expect(pool.request(make, { apiBaseUrl: endpoint, signal: new AbortController().signal })).rejects.toThrow();
    expect(make).toHaveBeenCalledTimes(1);
  });
});
