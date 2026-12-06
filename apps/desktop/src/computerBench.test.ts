/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Latency assertions for batched computer-use actions (loopback / fake only: synthetic screen and a fake input driver, nothing touches the machine).
import { describe, expect, it, vi } from "vitest";

vi.mock("@opencursor/host", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }), workspaceFolders: [], textDocuments: [] } }));

describe("batched actions are faster than the same steps as separate calls", () => {
  const batch = (i: number) => ({ action: "batch", actions: [{ action: "left_click", coordinate: [100 + (i % 50), 100] }, { action: "type", text: "ab" }, { action: "key", text: "a" }, { action: "key", text: "b" }] });
  const RUNS = 4;

  it("a 4-step batch costs no more helper round trips and less time than four calls (p50)", async () => {
    const { measure, measureSequence } = await import("./computerBench");
    const batched = await measure(false, "batch", batch, undefined, RUNS);
    const separate = await measureSequence(false, batch, undefined, RUNS);
    // Deterministic: the batch shares one session and one view lookup (helper round trips are counted, not timed).
    expect(batched.helperCalls).toBeLessThanOrEqual(separate.helperCalls);
    // Timing (the synthetic screen changes after every input, so a screenshot is returned each time): the batch pays the modelled 4K screenshot once,
    // the four calls pay it four times. The saving is far larger than scheduling noise, so a plain "not slower" check cannot flake yet is meaningful.
    expect(batched.p50).toBeLessThan(separate.p50);
    expect(batched.p50).toBeLessThan(1500);
  }, 60_000);

  it("with screenshots off a batch never needs more helper round trips than the same steps as separate calls", async () => {
    const { measure, measureSequence } = await import("./computerBench");
    const off = { autoScreenshot: "off" as const };
    const batched = await measure(false, "batch quiet", batch, off, RUNS);
    const separate = await measureSequence(false, batch, off, RUNS);
    expect(batched.helperCalls).toBeLessThanOrEqual(separate.helperCalls);
    // Without screenshots both are only helper round trips (modelled 8 ms sleeps): allow generous slack, the deterministic check is the call count above.
    expect(batched.p50).toBeLessThanOrEqual(separate.p50 * 1.5 + 50);
  }, 60_000);
});
