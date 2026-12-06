/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { headerTimeoutMs, withStreamDeadline } from "./deadlines";

describe("per-attempt stream deadline", () => {
  it("does not charge retry backoff against the first-event deadline", async () => {
    const source = withStreamDeadline(async function* (_signal, control) {
      for (let attempt = 0; attempt < 3; attempt++) {
        control.restart();
        await new Promise(resolve => setTimeout(resolve, 30));
        control.pause();
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      control.restart();
      yield "ok";
    }, new AbortController().signal, 100, 100);
    expect((await source.next()).value).toBe("ok");
  });

  it("still fails an attempt that never answers", async () => {
    const source = withStreamDeadline(async function* (_signal, control) { control.restart(); await new Promise(() => {}); yield 1; }, new AbortController().signal, 20, 20);
    await expect(source.next()).rejects.toThrow("connection deadline");
  });
});

describe("header timeout", () => {
  it("honours the configured timeout and extends it for non-streaming", () => {
    expect(headerTimeoutMs(undefined)).toBe(45_000);
    expect(headerTimeoutMs(200_000)).toBe(200_000);
    expect(headerTimeoutMs(30_000, false)).toBeGreaterThanOrEqual(600_000);
  });
});
