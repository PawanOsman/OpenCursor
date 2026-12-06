/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */


/** Lets a retrying source restart (or suspend) the pending deadline per attempt. */
export interface DeadlineControl {
  /** Begin a fresh deadline window (a new attempt starts and nothing has been received yet). */
  restart(): void;
  /** Suspend the deadline while the source deliberately waits (retry backoff). */
  pause(): void;
}

export const DEFAULT_FIRST_EVENT_MS = 120_000;
export const DEFAULT_CONNECTION_MS = 45_000;
/** A complete (non-streaming) response only arrives after the whole generation. */
export const NON_STREAMING_TIMEOUT_MS = 600_000;

/** Header timeout: the configured value is honoured; non-streaming requests get at least the long window. */
export function headerTimeoutMs(configured: number | undefined, streaming = true): number {
  const base = Number.isFinite(configured) && configured! > 0 ? configured! : DEFAULT_CONNECTION_MS;
  return streaming ? base : Math.max(base, NON_STREAMING_TIMEOUT_MS);
}

/** A deadline applies to each event, never to the total length of a useful run.
 * The first-event window restarts per retry attempt and is paused during backoff. */
export async function* withStreamDeadline<T>(
  source: (signal: AbortSignal, control: DeadlineControl) => AsyncGenerator<T>, signal: AbortSignal,
  firstEventMs = DEFAULT_FIRST_EVENT_MS, idleMs = 180_000,
): AsyncGenerator<T> {
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  let first = true;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { if (timer) clearTimeout(timer); timer = undefined; };
  const arm = () => {
    clear();
    timer = setTimeout(() => controller.abort(new Error(first
      ? "Provider did not begin responding before the connection deadline. Check the endpoint or local model readiness."
      : "Provider stream stalled before completion. Received output was preserved; no tools were replayed.")), first ? firstEventMs : idleMs);
  };
  const control: DeadlineControl = { restart: () => { if (waiting) arm(); }, pause: clear };
  const iterator = source(combined, control);
  // One abort listener for the whole stream instead of adding and removing one
  // per token event. (A single long-lived race promise would instead retain a
  // reaction per event, so each wait still gets its own short-lived promise.)
  let rejectWait: ((reason: unknown) => void) | undefined;
  const onAbort = () => rejectWait?.(combined.reason ?? new DOMException("Aborted", "AbortError"));
  combined.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      combined.throwIfAborted();
      // The deadline only covers waiting on the provider, never the consumer.
      waiting = true;
      arm();
      let result: IteratorResult<T>;
      try {
        result = await Promise.race([iterator.next(), new Promise<never>((_, reject) => { rejectWait = reject; })]);
      } finally {
        rejectWait = undefined;
        waiting = false;
        clear();
      }
      if (result.done) return;
      first = false;
      yield result.value;
    }
  } finally {
    combined.removeEventListener("abort", onAbort);
    controller.abort();
    // A broken provider must not hold cleanup forever by ignoring cancellation.
    void iterator.return(undefined as never).catch(() => {});
  }
}

export async function fetchWithConnectionTimeout(url: string | URL, init?: RequestInit, timeoutMs = DEFAULT_CONNECTION_MS): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("Provider connection timed out")), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal });
  } finally { clearTimeout(timer); }
}
