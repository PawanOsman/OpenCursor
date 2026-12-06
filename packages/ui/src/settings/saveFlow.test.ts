/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { INITIAL_SAVE_STATE, saveLabel, saveReducer } from "./saveFlow";

describe("saveReducer", () => {
  it("goes idle -> saving -> saved", () => {
    const saving = saveReducer(INITIAL_SAVE_STATE, { type: "start" });
    expect(saveLabel(saving)).toBe("Saving…");
    const saved = saveReducer(saving, { type: "success" });
    expect(saved.phase).toBe("saved");
    expect(saveLabel(saved)).toBe("Saved");
  });
  it("keeps the dialog open with the error on failure and allows a retry", () => {
    const failed = saveReducer(saveReducer(INITIAL_SAVE_STATE, { type: "start" }), { type: "failure", error: "disk full" });
    expect(failed).toEqual({ phase: "error", error: "disk full" });
    expect(saveReducer(failed, { type: "start" }).phase).toBe("saving");
  });
  it("accepts a late success after a timeout", () => {
    const timedOut = saveReducer(saveReducer(INITIAL_SAVE_STATE, { type: "start" }), { type: "failure", error: "Saving timed out. Try again." });
    expect(saveReducer(timedOut, { type: "success" }).phase).toBe("saved");
  });
  it("ignores stray replies and double clicks", () => {
    expect(saveReducer(INITIAL_SAVE_STATE, { type: "success" })).toBe(INITIAL_SAVE_STATE);
    const saving = saveReducer(INITIAL_SAVE_STATE, { type: "start" });
    expect(saveReducer(saving, { type: "start" })).toBe(saving);
  });
});
