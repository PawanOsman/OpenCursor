/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Composer drafts are saved by sending every draft (with its attachments) to the host. Doing that on each keystroke
// copies megabytes per key once an image is attached, so the send waits for a pause in typing. Whoever owns the
// drafts flushes when the user leaves (blur, switching conversation, closing): nothing typed is lost.

/** How long typing must pause before the drafts are sent. */
export const DRAFT_SYNC_DELAY_MS = 250;

export interface DraftSync {
  /** The drafts changed: send them once typing pauses. */
  schedule(): void;
  /** Send now if a send is waiting. */
  flush(): void;
  /** Forget a waiting send (the caller has just sent the drafts itself). */
  cancel(): void;
  pending(): boolean;
}

export function createDraftSync(send: () => void, delayMs = DRAFT_SYNC_DELAY_MS): DraftSync {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  const flush = () => {
    if (timer === undefined) return;
    cancel();
    send();
  };
  return {
    schedule() {
      cancel();
      timer = setTimeout(() => { timer = undefined; send(); }, delayMs);
    },
    flush,
    cancel,
    pending: () => timer !== undefined,
  };
}
