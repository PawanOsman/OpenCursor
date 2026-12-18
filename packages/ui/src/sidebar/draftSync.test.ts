/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDraftSync, DRAFT_SYNC_DELAY_MS } from "./draftSync";

describe("createDraftSync", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("sends once after typing pauses, however many changes there were", () => {
    const send = vi.fn();
    const sync = createDraftSync(send);
    for (let key = 0; key < 20; key++) { sync.schedule(); vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS - 50); }
    expect(send).not.toHaveBeenCalled();
    expect(sync.pending()).toBe(true);
    vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(sync.pending()).toBe(false);
  });

  it("flush sends a waiting change at once and only once", () => {
    const send = vi.fn();
    const sync = createDraftSync(send);
    sync.schedule();
    sync.flush();
    expect(send).toHaveBeenCalledTimes(1);
    sync.flush();
    vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS * 4);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("flush does nothing when no change is waiting", () => {
    const send = vi.fn();
    createDraftSync(send).flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("cancel forgets the waiting send", () => {
    const send = vi.fn();
    const sync = createDraftSync(send);
    sync.schedule();
    sync.cancel();
    vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS * 4);
    expect(send).not.toHaveBeenCalled();
    sync.schedule();
    vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
