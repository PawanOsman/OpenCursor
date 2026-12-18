/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Turn } from "../shared/turns";

/**
 * Private copies of the elements of a transcript array that a caller hands over. The store must not follow later edits of the
 * caller's objects, but a whole-array structuredClone on every save copied megabytes the store had already copied the save
 * before. Entries are replaced rather than edited, so a caller object that was seen before maps to its earlier copy and only
 * new or replaced entries are cloned. (An entry edited in place after it was handed over and handed over again is not
 * noticed; nothing in the transcript pipeline does that.)
 */
export class IsolatedCopies<T extends object> {
  private readonly copies = new WeakMap<object, T>();
  constructor(private readonly clone: (item: T) => T = (item) => structuredClone(item)) {}

  copyOf(items: readonly T[]): T[] {
    return items.map((item) => {
      let copy = this.copies.get(item);
      if (!copy) { copy = this.clone(item); this.copies.set(item, copy); }
      // A copy handed back later (the next run starts from the stored transcript) is already private: without this every
      // new run cloned and serialised the whole conversation again.
      if (!this.copies.has(copy)) this.copies.set(copy, copy);
      return copy;
    });
  }

  /** Whether `stored` was made from exactly these `items` (nothing to save). */
  matches(items: readonly T[] | undefined, stored: readonly T[] | undefined): boolean {
    if (items === stored) return true;
    if (!items || !stored || items.length !== stored.length) return false;
    for (let i = 0; i < items.length; i++) if (this.copies.get(items[i]) !== stored[i]) return false;
    return true;
  }
}

/** One long run is one assistant turn holding every tool block: copy that turn block by block so a save clones only the new blocks. */
export function turnCopies(): IsolatedCopies<Turn> {
  const blocks = new IsolatedCopies<object>();
  return new IsolatedCopies<Turn>((turn) => {
    if (turn.role !== "assistant" || turn.blocks.length < 8) return structuredClone(turn);
    const copy = structuredClone({ ...turn, blocks: [] }) as typeof turn;
    copy.blocks = blocks.copyOf(turn.blocks) as typeof turn.blocks;
    return copy;
  });
}
