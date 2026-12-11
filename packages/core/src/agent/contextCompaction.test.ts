/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { isContextOverflowError, summaryOutputTokens } from "./contextEconomy";
import { splitTranscript, userRequestsDigest } from "./messages";
import type { Step } from "./types";

describe("splitTranscript", () => {
  it("keeps short text whole and cuts long text only between steps", () => {
    expect(splitTranscript("## User\nhi", 100)).toEqual(["## User\nhi"]);
    const text = Array.from({ length: 10 }, (_, i) => `## Step ${i}\n${"x".repeat(40)}`).join("\n\n");
    const pieces = splitTranscript(text, 150);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) { expect(piece.length).toBeLessThanOrEqual(150); expect(piece.startsWith("## Step")).toBe(true); }
    expect(pieces.join("\n\n")).toBe(text);
  });
  it("clips a single step that is longer than a piece", () => {
    const pieces = splitTranscript(`## A\n${"y".repeat(500)}\n\n## B\nok`, 100);
    expect(pieces.every((piece) => piece.length <= 100)).toBe(true);
  });
});

describe("userRequestsDigest", () => {
  it("lists every real user request in order and skips notes", () => {
    const steps: Step[] = [
      { kind: "user", text: "first" }, { kind: "user", text: "system note", synthetic: true },
      { kind: "assistant", text: "a", calls: [] }, { kind: "user", text: "second", steering: true }, { kind: "user", text: "third" },
    ];
    expect(userRequestsDigest(steps)).toBe("1. first\n2. (sent during the task) second\n3. third");
    expect(userRequestsDigest([])).toBe("");
  });
  it("trims each request when there are many, so the digest stays bounded", () => {
    const many: Step[] = Array.from({ length: 100 }, (_, i): Step => ({ kind: "user", text: `${i} ${"word ".repeat(200)}` }));
    expect(userRequestsDigest(many, 8000).length).toBeLessThan(12000);
  });
});

describe("context overflow detection and summary budget", () => {
  it("recognises provider too-long errors and nothing else", () => {
    expect(isContextOverflowError(new Error("This model's maximum context length is 8192 tokens"))).toBe(true);
    expect(isContextOverflowError(new Error("prompt is too long: 250000 tokens > 200000 maximum"))).toBe(true);
    expect(isContextOverflowError(new Error("context_length_exceeded"))).toBe(true);
    expect(isContextOverflowError(new Error("rate limit exceeded, retry later"))).toBe(false);
    expect(isContextOverflowError(new Error("401 unauthorized"))).toBe(false);
  });
  it("scales the summary output with the transcript, within bounds", () => {
    expect(summaryOutputTokens(1000)).toBe(1536);
    expect(summaryOutputTokens(100_000)).toBe(4000);
    expect(summaryOutputTokens(10_000_000)).toBe(6000);
  });
});

describe("overflow detection ignores rate limits", () => {
  it("does not treat token-based rate limits as a too-long prompt", () => {
    expect(isContextOverflowError(new Error("429 rate limit: too many tokens per minute"))).toBe(false);
    expect(isContextOverflowError(new Error("Request exceeds the token limit of your plan, retry later"))).toBe(false);
  });
});
