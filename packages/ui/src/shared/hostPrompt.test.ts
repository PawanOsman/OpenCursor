/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { checkAnswer, confirmDefaultIndex, HOST_PROMPT_LIMITS, isDestructiveLabel, parseQuestionMessage, sanitizeQuestion } from "./hostPrompt";

describe("host prompt protocol", () => {
  it("bounds every string and list of a question", () => {
    const long = "x".repeat(HOST_PROMPT_LIMITS.text + 50);
    const input = sanitizeQuestion({ kind: "input", title: long, value: long });
    expect(input).toMatchObject({ title: "x".repeat(HOST_PROMPT_LIMITS.text), password: false });
    const pick = sanitizeQuestion({ kind: "pick", items: Array.from({ length: 800 }, (_, index) => ({ label: String(index) })) });
    expect(pick.kind === "pick" && pick.items).toHaveLength(HOST_PROMPT_LIMITS.items);
    const confirm = sanitizeQuestion({ kind: "confirm", level: "info", message: "m", buttons: Array.from({ length: 12 }, (_, index) => `b${index}`) });
    expect(confirm.kind === "confirm" && confirm.buttons).toHaveLength(HOST_PROMPT_LIMITS.buttons);
  });

  it("cuts viewer text, flags it and normalises the line", () => {
    const view = sanitizeQuestion({ kind: "view", title: "f", text: "y".repeat(HOST_PROMPT_LIMITS.viewChars + 1), line: 3.7 });
    expect(view).toMatchObject({ kind: "view", truncated: true, line: 3 });
    expect(view.kind === "view" && view.text.length).toBe(HOST_PROMPT_LIMITS.viewChars);
    expect(sanitizeQuestion({ kind: "view", title: "f", text: "ok", line: -4 })).toMatchObject({ truncated: false, line: 0 });
  });

  it("accepts only answers that fit the question", () => {
    expect(checkAnswer({ kind: "input" }, "abc")).toBe("abc");
    expect(checkAnswer({ kind: "input" }, 5)).toBeUndefined();
    expect(checkAnswer({ kind: "confirm", level: "info", message: "m", buttons: ["Yes"] }, "No")).toBeUndefined();
    expect(checkAnswer({ kind: "pick", items: [{ label: "a" }, { label: "b" }] }, [0, 1])).toBeUndefined();
    expect(checkAnswer({ kind: "pick", many: true, items: [{ label: "a" }, { label: "b" }] }, [1, 1, 0])).toEqual([1, 0]);
    expect(checkAnswer({ kind: "view", title: "t", text: "" }, "x")).toBeUndefined();
  });

  it("recognises only well-formed question messages", () => {
    expect(parseQuestionMessage({ id: "m1", kind: "input" })).toBeDefined();
    expect(parseQuestionMessage({ id: "m1", kind: "pick" })).toBeUndefined();
    expect(parseQuestionMessage({ id: "m1", kind: "confirm", buttons: [] })).toBeUndefined();
    expect(parseQuestionMessage({ id: 4, kind: "input" })).toBeUndefined();
    expect(parseQuestionMessage(null)).toBeUndefined();
  });
});

describe("viewer windowing and confirmation defaults", () => {
  const lines = Array.from({ length: 150000 }, (_, index) => "line " + index).join("\n");
  it("cuts a long text around the requested line, not at the start", () => {
    const view = sanitizeQuestion({ kind: "view", title: "big", text: lines, line: 149990, endLine: 149992 });
    expect(view.kind === "view" && view.truncated).toBe(true);
    if (view.kind !== "view") return;
    expect(view.text.length).toBeLessThanOrEqual(HOST_PROMPT_LIMITS.viewChars);
    const index = view.text.split("\n").indexOf("line 149990");
    expect(index).toBeGreaterThanOrEqual(0);
    expect((view.firstLine ?? 0) + index).toBe(149990);
    expect(view.totalLines).toBe(150000);
    expect(view.endLine).toBe(149992);
  });
  it("keeps the start when no line is requested and a short text whole", () => {
    const view = sanitizeQuestion({ kind: "view", title: "big", text: lines });
    expect(view.kind === "view" && view.text.startsWith("line 0\n")).toBe(true);
    expect(view.kind === "view" && view.firstLine).toBe(0);
    expect(sanitizeQuestion({ kind: "view", title: "s", text: "a\nb", line: 1 })).not.toHaveProperty("firstLine");
  });
  it("dedupes button labels and keeps long confirmation details", () => {
    const confirm = sanitizeQuestion({ kind: "confirm", level: "warning", message: "m", detail: "d".repeat(20000), buttons: ["A", "A", "B"] });
    expect(confirm.kind === "confirm" && confirm.buttons).toEqual(["A", "B"]);
    expect(confirm.kind === "confirm" && confirm.detail?.length).toBe(20000);
  });
  it("starts on Cancel unless the single choice is harmless", () => {
    expect(confirmDefaultIndex([])).toBe(0);
    expect(confirmDefaultIndex(["Open File"])).toBe(0);
    expect(confirmDefaultIndex(["Delete"])).toBe(-1);
    expect(confirmDefaultIndex(["Allow once", "Always allow"])).toBe(-1);
    expect(isDestructiveLabel("Stop and close")).toBe(true);
  });
});
