/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyEvent, type Turn } from "./turns";

describe("manual compaction events", () => {
  it("keeps the token counts and the manual flag on the transcript block", () => {
    const start: Turn[] = [{ role: "user", text: "/compact" } as Turn];
    const running = applyEvent(start, { type: "compaction", status: "running", manual: true });
    const done = applyEvent(running, { type: "compaction", status: "done", manual: true, summary: "s", tokensBefore: 9000, tokensAfter: 1200 });
    const blocks = (done.at(-1) as Extract<Turn, { role: "assistant" }>).blocks;
    expect(blocks.filter((b) => b.kind === "compaction")).toEqual([
      { kind: "compaction", status: "done", summary: "s", tokensBefore: 9000, tokensAfter: 1200, manual: true },
    ]);
  });
});
