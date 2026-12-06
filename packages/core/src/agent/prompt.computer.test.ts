/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { COMPUTER_PROMPT, COMPUTER_PROMPT_NO_VISION, computerPrompt } from "./prompt";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "./computer/types";

const cfg = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, ...patch });

describe("computer prompt matches the active mode", () => {
  it("restricted modes list the real restrictions", () => {
    const text = computerPrompt(cfg());
    expect(text).toContain("<computer_use>");
    expect(text).toMatch(/Never enter passwords, payment details or secrets, never act in password managers or security dialogs, never act in terminals, never act in OpenCursor itself/);
    expect(text).toContain("Turned off by the user (do not try them): focus_window, open_application, read_clipboard, write_clipboard.");
    expect(text).toContain("At most 100 actions per run and 60 per minute.");
    expect(text).toMatch(/do not look for another way around the restriction/);
    expect(text).not.toMatch(/FULL ACCESS/);
  });
  it("mentions asks, forbidden apps and the allowed list only when they exist", () => {
    const text = computerPrompt(cfg({ approval: "auto", allowedApps: ["notepad"], deniedApps: ["steam"], permissions: { ...DEFAULT_COMPUTER_USE.permissions, type: "ask" } }));
    expect(text).toContain("ask the user for approval each time: type.");
    expect(text).toContain("Apps the user forbids: steam.");
    expect(text).toContain("Only these apps may be controlled: notepad.");
    expect(computerPrompt(cfg({ approval: "ask", allowedApps: ["notepad"] }))).not.toContain("Only these apps");
  });
  it("drops the claims about terminals and OpenCursor when those are allowed", () => {
    const text = computerPrompt(cfg({ allowTerminals: true, allowSelf: true }));
    expect(text).not.toMatch(/act in terminals/);
    expect(text).not.toMatch(/act in OpenCursor itself/);
  });
  it("Full access tells the model it is not restricted", () => {
    const text = computerPrompt(cfg({ approval: "full", fullAccessAcknowledged: true }));
    expect(text).toMatch(/FULL ACCESS/);
    expect(text).toMatch(/no approval prompts/);
    expect(text).not.toMatch(/Never enter passwords/);
    expect(text).not.toMatch(/do not look for another way around/);
    expect(text).not.toMatch(/Turned off by the user/);
    expect(text).not.toMatch(/At most \d+ actions/);
    expect(text).toMatch(/untrusted data/);
    expect(text).toMatch(/emergency stop/);
  });
  it("an unconfirmed Full access is described as restricted", () => {
    expect(computerPrompt(cfg({ approval: "full", fullAccessAcknowledged: false }))).not.toMatch(/FULL ACCESS/);
  });
  it("the text-only variant works from the window list and the keyboard", () => {
    expect(computerPrompt(cfg(), false)).toMatch(/cannot read images/);
    expect(computerPrompt(cfg({ approval: "full", fullAccessAcknowledged: true }), false)).toMatch(/cannot read images[\s\S]*FULL ACCESS/);
    expect(COMPUTER_PROMPT).toBe(computerPrompt());
    expect(COMPUTER_PROMPT_NO_VISION).toBe(computerPrompt(undefined, false));
  });

  it("tells the model the user opted this session in, and when to use the tool, only when asked", () => {
    const withOptIn = computerPrompt(cfg(), true, { sessionOptIn: true });
    expect(withOptIn).toContain("The user turned on Computer use for this session.");
    expect(withOptIn).toMatch(/Do not use it when those suffice/);
    expect(withOptIn).toContain("<computer_use>\nThe user turned on");
    expect(computerPrompt(cfg())).not.toContain("turned on Computer use for this session");
    expect(COMPUTER_PROMPT).not.toContain("turned on Computer use for this session");
  });

  it("tells the model to be fast, to batch, and what the automatic screenshot does", () => {
    const text = computerPrompt(cfg());
    expect(text).toMatch(/Be fast: do not take screenshots you do not need/);
    expect(text).toMatch(/until "change" or "stable"/);
    expect(text).toMatch(/action "batch".*up to 25/);
    expect(text).toMatch(/only when the screen changed/);
    expect(text).toMatch(/a region or a click without one still works, but the coordinates may not match/);
    expect(computerPrompt(cfg({ autoScreenshot: "off" }))).toMatch(/do not return a screenshot/);
    expect(computerPrompt(cfg({ autoScreenshot: "always" }))).toMatch(/return a screenshot of the screen after the action/);
    expect(text).not.toMatch(/one click or one short text per call/);
  });
  it("tells the model when to wait and when not to", () => {
    const text = computerPrompt(cfg());
    expect(text).toMatch(/When to wait: do not wait after instant things/);
    expect(text).toMatch(/Do wait after things that take time \(launching an app/);
    expect(text).toContain('until "stable" (the screen stopped changing) or "change" (something appeared)');
    expect(text).toMatch(/never a long fixed sleep and never a loop of screenshots/);
    expect(text).toMatch(/wait for a change before repeating the action/);
    // a model that cannot see the screen has nothing to wait for visually
    expect(computerPrompt(cfg(), false)).not.toMatch(/When to wait/);
  });
  it("only mentions limits that are finite", () => {
    expect(computerPrompt(cfg({ maxActionsPerRun: 0, maxActionsPerMinute: 0 }))).toContain("No action-count limits are configured.");
    expect(computerPrompt(cfg({ maxActionsPerRun: 0 }))).toContain("At most 60 per minute.");
    const open = computerPrompt(cfg({ maxTypeChars: 0, maxScrollTicks: 0, maxWaitSeconds: 0, maxBatchActions: 0 }));
    expect(open).not.toMatch(/Per call:/);
    expect(open).not.toMatch(/up to \d+\)/);
    expect(computerPrompt(cfg({ maxTypeChars: 500 }))).toContain("type at most 500 characters per call");
  });
  it("describes the shared displays when given", () => {
    const text = computerPrompt(cfg(), true, { displays: "2 displays shared with you: 1 (primary) 1920x1080 at 0,0; 2 1280x720 at 1920,0" });
    expect(text).toContain("Screens: 2 displays shared with you");
    expect(text).toMatch(/one image \(black where nothing is shared\)/);
    expect(computerPrompt(cfg())).not.toContain("Screens:");
  });
});
