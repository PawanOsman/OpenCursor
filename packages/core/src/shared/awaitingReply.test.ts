/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { replyNeeded } from "./awaitingReply";

describe("replyNeeded", () => {
  it("is true when the last line is a question", () => {
    expect(replyNeeded("What's your favorite color?")).toBe(true);
    expect(replyNeeded("Here are two options.\n\nWhich do you prefer?")).toBe(true);
    expect(replyNeeded("Should I continue (yes or no)?\n")).toBe(true);
    expect(replyNeeded("Do you want **the long version**?")).toBe(true);
  });

  it("is false for a finished answer or a question that is not the last line", () => {
    expect(replyNeeded("All done. The tests pass.")).toBe(false);
    expect(replyNeeded("Why did it fail? The cache was stale.\nFixed it.")).toBe(false);
    expect(replyNeeded("")).toBe(false);
  });

  it("ignores a question mark that only sits inside code", () => {
    expect(replyNeeded("Run:\n```sql\nselect 1 where x = ?\n```")).toBe(false);
    expect(replyNeeded("Run this:\n```sql\nselect 1 where x = ?\n```\nThen tell me what you see.")).toBe(false);
  });
});
