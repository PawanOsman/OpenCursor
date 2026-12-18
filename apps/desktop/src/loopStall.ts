/**
 * Main-thread stall meter. Everything in the main process shares one thread: window dragging, menus, every answer to the page and
 * the agent host. A timer that should fire every `intervalMs` measures how late it fires; a delay over `thresholdMs` is a stall
 * (something ran that long without yielding). The numbers say whether work has to leave this thread, and how much.
 */
export interface StallWatch {
  /** Longest stall so far, in milliseconds (0 = none over the threshold). */
  max(): number;
  /** Number of stalls over the threshold. */
  count(): number;
  /** Sum of all stalls over the threshold, in milliseconds. */
  total(): number;
  /** Forget what was measured (e.g. after start-up, to measure only what follows). */
  reset(): void;
  stop(): void;
}

export interface StallOptions {
  thresholdMs?: number;
  intervalMs?: number;
  /** Called for every stall, with its length in milliseconds. Must not throw. */
  onStall?: (ms: number) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void };
  clearTimer?: (handle: unknown) => void;
}

export function watchLoopStalls(options: StallOptions = {}): StallWatch {
  const threshold = options.thresholdMs ?? 200;
  const interval = options.intervalMs ?? 50;
  const now = options.now ?? (() => performance.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setInterval(fn, ms));
  const clearTimer = options.clearTimer ?? (handle => clearInterval(handle as NodeJS.Timeout));
  let max = 0, count = 0, total = 0;
  let last = now();
  const handle = setTimer(() => {
    const at = now();
    const late = at - last - interval;
    last = at;
    if (late < threshold) return;
    const ms = Math.round(late);
    count++; total += ms;
    if (ms > max) max = ms;
    try { options.onStall?.(ms); } catch { /* a meter never breaks the app */ }
  }, interval);
  // The meter alone must not keep the process alive.
  handle.unref?.();
  return {
    max: () => max,
    count: () => count,
    total: () => total,
    reset: () => { max = 0; count = 0; total = 0; last = now(); },
    stop: () => clearTimer(handle),
  };
}
