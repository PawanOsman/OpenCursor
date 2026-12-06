/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { confirmQuit, decideQuit, QUIT_PROMPT } from "./quitPolicy";

const stop = QUIT_PROMPT.buttons[0];
describe("quit with running agents", () => {
  it("closes at once when nothing is running", () => {
    expect(decideQuit({ hadActiveRuns: false, responsive: false, answer: undefined, previouslyUnresponsive: false })).toEqual({ close: true, rememberUnresponsive: false });
  });
  it("closes only when the user presses the stop button in the in-window dialog", () => {
    expect(decideQuit({ hadActiveRuns: true, responsive: true, answer: stop, previouslyUnresponsive: false }).close).toBe(true);
    expect(decideQuit({ hadActiveRuns: true, responsive: true, answer: undefined, previouslyUnresponsive: false }).close).toBe(false);
    expect(decideQuit({ hadActiveRuns: true, responsive: true, answer: "Keep running", previouslyUnresponsive: false }).close).toBe(false);
  });
  it("keeps the app open once when the window cannot show the question, then lets a second attempt close it", () => {
    const first = decideQuit({ hadActiveRuns: true, responsive: false, answer: undefined, previouslyUnresponsive: false });
    expect(first).toEqual({ close: false, rememberUnresponsive: true });
    expect(decideQuit({ hadActiveRuns: true, responsive: false, answer: undefined, previouslyUnresponsive: first.rememberUnresponsive })).toEqual({ close: true, rememberUnresponsive: false });
  });
  it("forgets an earlier unresponsive attempt once the window answers", () => {
    expect(decideQuit({ hadActiveRuns: true, responsive: true, answer: undefined, previouslyUnresponsive: true })).toEqual({ close: false, rememberUnresponsive: false });
  });
});

describe("confirmQuit", () => {
  const base = { isReady: () => true, responds: async () => true, previouslyUnresponsive: false };
  it("closes when the user presses stop", async () => {
    const decision = await confirmQuit({ ...base, ask: async () => stop, watch: () => () => undefined });
    expect(decision.close).toBe(true);
  });
  it("keeps the app open on Cancel", async () => {
    expect((await confirmQuit({ ...base, ask: async () => undefined, watch: () => () => undefined })).close).toBe(false);
  });
  it("withdraws the question when the renderer crashes while it is up, and treats the window as unresponsive", async () => {
    let gone = () => {};
    let unsubscribed = false;
    const decision = await confirmQuit({
      ...base,
      ask: signal => new Promise(resolve => { signal.addEventListener("abort", () => resolve(undefined)); setTimeout(gone, 0); }),
      watch: onGone => { gone = onGone; return () => { unsubscribed = true; }; },
    });
    expect(decision).toEqual({ close: false, rememberUnresponsive: true });
    expect(unsubscribed).toBe(true);
    // The next attempt finds the window unresponsive again and closes instead of waiting forever.
    const second = await confirmQuit({ ...base, isReady: () => false, previouslyUnresponsive: true, ask: async () => undefined, watch: () => () => undefined });
    expect(second.close).toBe(true);
  });
  it("does not ask a window that is already gone", async () => {
    let asked = false;
    const decision = await confirmQuit({ ...base, ask: async () => { asked = true; return stop; }, watch: onGone => { onGone(); return () => undefined; } });
    expect(asked).toBe(false);
    expect(decision.close).toBe(false);
  });
});
