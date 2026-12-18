/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import {
  ESTIMATED_GROUP_HEIGHT, EVERYTHING, HeightBook, TAIL_MAX_GROUPS, TAIL_MIN_GROUPS, TAIL_WEIGHT, WINDOW_THRESHOLD,
  groupsNear, hasPlaceholders, isMounted, openWindow, resizeWindow, reveal, scrollShift, tailStart,
} from "./turnWindow";

const heavy = () => TAIL_WEIGHT;
const light = () => 1;

describe("tailStart", () => {
  it("mounts everything at or below the threshold, whatever the weights", () => {
    expect(tailStart(0, heavy)).toBe(0);
    expect(tailStart(1, heavy)).toBe(0);
    expect(tailStart(WINDOW_THRESHOLD, heavy)).toBe(0);
  });
  it("takes the minimum number of groups when they are heavy", () => {
    expect(tailStart(WINDOW_THRESHOLD + 1, heavy)).toBe(WINDOW_THRESHOLD + 1 - TAIL_MIN_GROUPS);
    expect(tailStart(500, heavy)).toBe(500 - TAIL_MIN_GROUPS);
  });
  it("takes more light groups, up to the maximum", () => {
    expect(tailStart(500, light)).toBe(500 - TAIL_MAX_GROUPS);
    // Weight 10 each: six groups reach the target weight of 60 exactly.
    expect(tailStart(500, () => 10)).toBe(500 - 6);
    // Weight 5 each: twelve groups.
    expect(tailStart(500, () => 5)).toBe(500 - 12);
  });
  it("asks only for the weights of the groups it walks, newest first", () => {
    const weightOf = vi.fn((_index: number) => 1);
    tailStart(500, weightOf);
    expect(weightOf).toHaveBeenCalledTimes(TAIL_MAX_GROUPS);
    expect(weightOf.mock.calls[0]).toEqual([499]);
    expect(Math.min(...weightOf.mock.calls.map(([index]) => index))).toBe(500 - TAIL_MAX_GROUPS);
  });
  it("counts a group without weight as one, so the walk always ends", () => {
    expect(tailStart(500, () => 0)).toBe(500 - TAIL_MAX_GROUPS);
    expect(tailStart(500, () => Number.NaN)).toBeGreaterThan(0);
  });
});

describe("the window", () => {
  it("is everything for a short conversation", () => {
    expect(openWindow(WINDOW_THRESHOLD, heavy)).toBe(EVERYTHING);
    expect(hasPlaceholders(EVERYTHING, WINDOW_THRESHOLD)).toBe(false);
    for (let index = 0; index < WINDOW_THRESHOLD; index++) expect(isMounted(EVERYTHING, index)).toBe(true);
  });
  it("mounts the tail of a long conversation and nothing before it", () => {
    const window = openWindow(100, heavy);
    expect(window.start).toBe(94);
    expect(isMounted(window, 93)).toBe(false);
    expect(isMounted(window, 94)).toBe(true);
    expect(isMounted(window, 99)).toBe(true);
    expect(isMounted(window, 0)).toBe(false);
    expect(hasPlaceholders(window, 100)).toBe(true);
  });
  it("mounts pinned groups wherever they are", () => {
    const window = openWindow(100, heavy);
    expect(isMounted(window, 3, (index) => index === 3)).toBe(true);
    expect(isMounted(window, 4, (index) => index === 3)).toBe(false);
  });
  it("reveals groups and keeps them", () => {
    const window = openWindow(100, heavy);
    const next = reveal(window, [93, 92]);
    expect(next).not.toBe(window);
    expect(window.revealed.size).toBe(0);
    expect(isMounted(next, 93)).toBe(true);
    expect(isMounted(next, 92)).toBe(true);
    expect(isMounted(next, 91)).toBe(false);
    expect(isMounted(reveal(next, [10]), 92)).toBe(true);
  });
  it("returns the same window when a reveal changes nothing", () => {
    const window = reveal(openWindow(100, heavy), [50]);
    expect(reveal(window, [])).toBe(window);
    expect(reveal(window, [50, 95, 99])).toBe(window);
    expect(reveal(window, [-1, Number.NaN, 1.5])).toBe(window);
    expect(reveal(EVERYTHING, [0, 1, 2])).toBe(EVERYTHING);
  });
  it("has no placeholders once every older group is revealed", () => {
    let window = openWindow(40, heavy);
    expect(window.start).toBe(34);
    window = reveal(window, Array.from({ length: 33 }, (_, index) => index));
    expect(hasPlaceholders(window, 40)).toBe(true);
    window = reveal(window, [33]);
    expect(hasPlaceholders(window, 40)).toBe(false);
  });
  it("keeps mounted groups mounted as the conversation grows", () => {
    const window = reveal(openWindow(100, heavy), [10]);
    expect(resizeWindow(window, 101, heavy)).toBe(window);
    expect(resizeWindow(window, 400, heavy)).toBe(window);
    expect(isMounted(window, 399)).toBe(true);
    expect(isMounted(window, 94)).toBe(true);
  });
  it("never starts windowing a conversation that grows past the threshold while open", () => {
    const window = openWindow(WINDOW_THRESHOLD, heavy);
    expect(resizeWindow(window, WINDOW_THRESHOLD + 50, heavy)).toBe(EVERYTHING);
  });
  it("mounts the new end when the transcript is cut short", () => {
    const window = reveal(openWindow(500, heavy), [10, 200]);
    const cut = resizeWindow(window, 201, heavy);
    expect(cut.start).toBe(201 - TAIL_MIN_GROUPS);
    expect(isMounted(cut, 200)).toBe(true);
    expect(isMounted(cut, 195)).toBe(true);
    expect(isMounted(cut, 194)).toBe(false);
    // The group revealed earlier stays; the one that is now part of the tail is not listed twice.
    expect([...cut.revealed]).toEqual([10]);
  });
  it("mounts everything when the transcript is cut down to a short conversation", () => {
    const window = reveal(openWindow(500, heavy), [10]);
    expect(resizeWindow(window, 12, heavy)).toBe(EVERYTHING);
    expect(resizeWindow(window, WINDOW_THRESHOLD, heavy)).toBe(EVERYTHING);
  });
  it("leaves the window alone when a cut still ends inside the mounted tail", () => {
    const window = openWindow(500, heavy);
    expect(resizeWindow(window, 500, heavy)).toBe(window);
    expect(resizeWindow(window, 498, heavy).start).toBe(492);
  });
});

describe("groupsNear", () => {
  const groups = [
    { index: 0, top: -3000, bottom: -2700 },
    { index: 1, top: -2700, bottom: -1300 },
    { index: 2, top: -1300, bottom: -1000 },
    { index: 3, top: -1000, bottom: -200 },
    { index: 4, top: 1500, bottom: 1800 },
    { index: 5, top: 2001, bottom: 2300 },
  ];
  it("returns the groups within the margin of the viewport, above and below", () => {
    expect(groupsNear(groups, { top: 0, bottom: 1000 }, 1000)).toEqual([2, 3, 4]);
  });
  it("counts a group that only touches the margin", () => {
    expect(groupsNear(groups, { top: 0, bottom: 1000 }, 1300)).toEqual([1, 2, 3, 4, 5]);
    expect(groupsNear(groups, { top: 0, bottom: 1000 }, 999)).toEqual([3, 4]);
  });
  it("returns only what overlaps the viewport without a margin", () => {
    expect(groupsNear(groups, { top: 0, bottom: 1000 }, 0)).toEqual([]);
    expect(groupsNear(groups, { top: -250, bottom: 750 }, 0)).toEqual([3]);
  });
  it("returns nothing for a viewport that has no height", () => {
    expect(groupsNear([{ index: 0, top: 0, bottom: 0 }], { top: 0, bottom: 0 }, 1000)).toEqual([]);
    expect(groupsNear(groups, { top: 10, bottom: 10 }, 5000)).toEqual([]);
  });
});

describe("scrollShift", () => {
  const viewportTop = 100;
  it("follows a group that lies entirely above the viewport", () => {
    expect(scrollShift([{ before: 300, after: 900, top: -900, bottom: 0, estimateChanged: false }], viewportTop)).toBe(600);
    expect(scrollShift([{ before: 900, after: 300, top: -400, bottom: -100, estimateChanged: true }], viewportTop)).toBe(-600);
  });
  it("counts a group whose bottom edge sits on the viewport's top edge as above it", () => {
    expect(scrollShift([{ before: 300, after: 400, top: -299.5, bottom: 100.5, estimateChanged: false }], viewportTop)).toBe(100);
  });
  it("follows a group that starts above the viewport when it switches between estimate and real height", () => {
    expect(scrollShift([{ before: 300, after: 1200, top: -500, bottom: 700, estimateChanged: true }], viewportTop)).toBe(900);
  });
  it("leaves alone a group that grows where the reader is looking", () => {
    expect(scrollShift([{ before: 600, after: 900, top: -500, bottom: 400, estimateChanged: false }], viewportTop)).toBe(0);
    expect(scrollShift([{ before: 300, after: 900, top: 150, bottom: 1050, estimateChanged: true }], viewportTop)).toBe(0);
  });
  it("leaves alone everything below the viewport", () => {
    expect(scrollShift([{ before: 300, after: 900, top: 2000, bottom: 2900, estimateChanged: true }], viewportTop)).toBe(0);
  });
  it("adds up several groups and ignores unchanged ones", () => {
    expect(scrollShift([
      { before: 300, after: 500, top: -2000, bottom: -1500, estimateChanged: true },
      { before: 300, after: 250, top: -1500, bottom: -1250, estimateChanged: false },
      { before: 300, after: 300, top: -1250, bottom: -950, estimateChanged: true },
      { before: 300, after: 800, top: 400, bottom: 1200, estimateChanged: false },
    ], viewportTop)).toBe(150);
    expect(scrollShift([], viewportTop)).toBe(0);
  });
  it("keeps the content below a mounted group in place: the distance to the end is unchanged", () => {
    // 10 groups of 300 above a 1000 px viewport at the end of the list; three of them mount at 700, 450 and 1200.
    const scrollHeight = 10 * 300 + 1000, scrollTop = scrollHeight - 1000;
    const changes = [700, 450, 1200].map((after, index) => ({ before: 300, after, top: -3000 + index * 300, bottom: -3000 + index * 300 + after, estimateChanged: true }));
    const grown = changes.reduce((sum, change) => sum + change.after - change.before, 0);
    const shift = scrollShift(changes.map((change) => ({ ...change, bottom: Math.min(change.bottom, -1) })), 0);
    expect(shift).toBe(grown);
    expect((scrollHeight + grown) - (scrollTop + shift)).toBe(scrollHeight - scrollTop);
  });
});

describe("HeightBook", () => {
  it("answers the estimate for a group it never measured", () => {
    const book = new HeightBook();
    expect(book.heightOf("A", 800, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
    book.remember("A", 800, 1, 640);
    expect(book.heightOf("A", 800, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
    expect(book.heightOf("B", 800, 1)).toBe(ESTIMATED_GROUP_HEIGHT);
  });
  it("remembers the last measured height, rounded", () => {
    const book = new HeightBook();
    book.remember("A", 800, 3, 640.4);
    expect(book.heightOf("A", 800, 3)).toBe(640);
    book.remember("A", 800, 3, 1210.6);
    expect(book.heightOf("A", 800, 3)).toBe(1211);
  });
  it("ignores heights and widths that are not real measurements", () => {
    const book = new HeightBook();
    book.remember("A", 800, 0, 0);
    book.remember("A", 800, 1, Number.NaN);
    book.remember("A", 0, 2, 500);
    book.remember("A", 800, -1, 500);
    for (const index of [0, 1, 2, -1]) expect(book.heightOf("A", 800, index)).toBe(ESTIMATED_GROUP_HEIGHT);
  });
  it("drops what was measured at another width", () => {
    const book = new HeightBook();
    book.remember("A", 800, 0, 640);
    expect(book.heightOf("A", 800.5, 0)).toBe(640);
    expect(book.heightOf("A", 600, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
    book.remember("A", 600, 1, 900);
    expect(book.heightOf("A", 600, 1)).toBe(900);
    expect(book.heightOf("A", 600, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
    expect(book.heightOf("A", 800, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
  });
  it("forgets the groups a cut removed", () => {
    const book = new HeightBook();
    for (let index = 0; index < 5; index++) book.remember("A", 800, index, 400 + index);
    book.truncate("A", 3);
    expect(book.heightOf("A", 800, 2)).toBe(402);
    expect(book.heightOf("A", 800, 3)).toBe(ESTIMATED_GROUP_HEIGHT);
    expect(book.heightOf("A", 800, 4)).toBe(ESTIMATED_GROUP_HEIGHT);
    book.truncate("missing", 0);
    book.forget("A");
    expect(book.heightOf("A", 800, 2)).toBe(ESTIMATED_GROUP_HEIGHT);
  });
  it("keeps a limited number of conversations, dropping the least recently measured", () => {
    const book = new HeightBook(2);
    book.remember("A", 800, 0, 410);
    book.remember("B", 800, 0, 420);
    book.remember("A", 800, 1, 411);
    book.remember("C", 800, 0, 430);
    expect(book.heightOf("B", 800, 0)).toBe(ESTIMATED_GROUP_HEIGHT);
    expect(book.heightOf("A", 800, 0)).toBe(410);
    expect(book.heightOf("A", 800, 1)).toBe(411);
    expect(book.heightOf("C", 800, 0)).toBe(430);
  });
});
