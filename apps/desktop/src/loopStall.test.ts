import { describe, expect, it } from "vitest";
import { watchLoopStalls } from "./loopStall";

function harness(options: { thresholdMs?: number; onStall?: (ms: number) => void } = {}) {
  let clock = 0; let tick: () => void = () => undefined; let cleared = false;
  const watch = watchLoopStalls({ ...options, intervalMs: 50, now: () => clock, setTimer: fn => { tick = fn; return {}; }, clearTimer: () => { cleared = true; } });
  return { watch, fire: (elapsed: number) => { clock += elapsed; tick(); }, cleared: () => cleared };
}

describe("watchLoopStalls", () => {
  it("ignores timers that fire on time or a little late", () => {
    const h = harness();
    h.fire(50); h.fire(60); h.fire(249);
    expect([h.watch.count(), h.watch.max(), h.watch.total()]).toEqual([0, 0, 0]);
  });

  it("counts a late timer as a stall of the extra time", () => {
    const seen: number[] = [];
    const h = harness({ onStall: ms => seen.push(ms) });
    h.fire(50); h.fire(550); h.fire(50); h.fire(1250);
    expect(seen).toEqual([500, 1200]);
    expect([h.watch.count(), h.watch.max(), h.watch.total()]).toEqual([2, 1200, 1700]);
  });

  it("starts again after reset and survives a throwing listener", () => {
    const h = harness({ thresholdMs: 100, onStall: () => { throw new Error("no"); } });
    h.fire(400);
    expect(h.watch.max()).toBe(350);
    h.watch.reset();
    expect([h.watch.count(), h.watch.max()]).toEqual([0, 0]);
    h.fire(50);
    expect(h.watch.count()).toBe(0);
    h.watch.stop();
    expect(h.cleared()).toBe(true);
  });
});
