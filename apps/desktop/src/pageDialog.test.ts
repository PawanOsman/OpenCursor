/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { questionForPageDialog, replyForPageDialog } from "./pageDialog";

describe("page dialogs in the browser pane", () => {
  it("turns alert, confirm and prompt into in-window questions that name the page", () => {
    expect(questionForPageDialog({ type: "alert", message: "hi", url: "http://example.com/a" })).toEqual({ kind: "confirm", level: "info", message: "example.com says:\nhi", buttons: [] });
    expect(questionForPageDialog({ type: "confirm", message: "sure?", url: "https://x.test/" })).toMatchObject({ kind: "confirm", buttons: ["OK"] });
    expect(questionForPageDialog({ type: "prompt", message: "name?", defaultPrompt: "bob", url: "https://x.test/" })).toMatchObject({ kind: "input", title: "x.test says", prompt: "name?", value: "bob" });
  });
  it("never asks for beforeunload and lets the page go", () => {
    expect(questionForPageDialog({ type: "beforeunload", message: "" })).toBeUndefined();
    expect(replyForPageDialog({ type: "beforeunload" }, undefined)).toEqual({ accept: true });
  });
  it("maps the answers to the reply Chromium needs", () => {
    expect(replyForPageDialog({ type: "alert" }, undefined)).toEqual({ accept: true });
    expect(replyForPageDialog({ type: "confirm" }, "OK")).toEqual({ accept: true });
    expect(replyForPageDialog({ type: "confirm" }, undefined)).toEqual({ accept: false });
    expect(replyForPageDialog({ type: "prompt" }, "typed")).toEqual({ accept: true, promptText: "typed" });
    expect(replyForPageDialog({ type: "prompt" }, undefined)).toEqual({ accept: false });
  });
  it("bounds hostile input", () => {
    const question = questionForPageDialog({ type: "alert", message: "x".repeat(100000), url: 42 });
    expect(question?.kind === "confirm" && question.message.length).toBeLessThan(2100);
    expect(questionForPageDialog({ type: "weird" })).toBeUndefined();
  });
});
