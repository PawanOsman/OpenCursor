/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@opencursor/host", () => ({}));
vi.mock("./provider", () => ({ streamChat: async function* () {} }));
vi.mock("./docsPlanner", () => ({ abortable: (p: Promise<unknown>) => p, resolveRoute: async () => ({}) }));
vi.mock("../stores/usageStore", () => ({ recordUsage: async () => {} }));
vi.mock("../logging", () => ({ logError: () => {} }));
import { buildFollowUpPrompt, parseFollowUps } from "./followUps";

const option = (label: string, message: string) => ({ label, message });

describe("parseFollowUps", () => {
  it("reads a question with two options and a suggested prompt", () => {
    const raw = JSON.stringify({ question: { text: "Run the full test suite now?", options: [option("Run tests", "Yes, run the full test suite and fix what fails."), option("Not now", "No, leave it as it is.")] }, suggestedPrompt: "Add a test for the empty input case" });
    expect(parseFollowUps(raw)).toEqual({
      question: { text: "Run the full test suite now?", options: [option("Run tests", "Yes, run the full test suite and fix what fails."), option("Not now", "No, leave it as it is.")] },
      suggestedPrompt: "Add a test for the empty input case",
    });
  });

  it("accepts fenced JSON and text around it, and ignores a reasoning block", () => {
    const raw = "<think>hmm</think>Here you go:\n```json\n{\"question\": null, \"suggestedPrompt\": \"Commit these changes\"}\n```";
    expect(parseFollowUps(raw)).toEqual({ suggestedPrompt: "Commit these changes" });
  });

  it("offers nothing for nulls, garbage or an empty answer", () => {
    expect(parseFollowUps("{\"question\": null, \"suggestedPrompt\": null}")).toEqual({});
    expect(parseFollowUps("nothing to suggest")).toEqual({});
    expect(parseFollowUps("")).toEqual({});
    expect(parseFollowUps("{broken")).toEqual({});
  });

  it("drops a question that does not have exactly two different usable options, but keeps the prompt", () => {
    const one = { question: { text: "Do it?", options: [option("Yes", "Yes, do it.")] }, suggestedPrompt: "Next" };
    expect(parseFollowUps(JSON.stringify(one))).toEqual({ suggestedPrompt: "Next" });
    const three = { question: { text: "Do it?", options: [option("A", "a"), option("B", "b"), option("C", "c")] } };
    expect(parseFollowUps(JSON.stringify(three))).toEqual({});
    const same = { question: { text: "Do it?", options: [option("Yes", "Yes, do it."), option("yes", "Yes, really.")] } };
    expect(parseFollowUps(JSON.stringify(same))).toEqual({});
    const empty = { question: { text: "Do it?", options: [option("Yes", ""), option("No", "No.")] } };
    expect(parseFollowUps(JSON.stringify(empty))).toEqual({});
  });

  it("drops over-long fields instead of showing a cut-off sentence", () => {
    const long = "x".repeat(500);
    expect(parseFollowUps(JSON.stringify({ suggestedPrompt: long }))).toEqual({});
    expect(parseFollowUps(JSON.stringify({ question: { text: long, options: [option("A", "a"), option("B", "b")] } }))).toEqual({});
  });
});

describe("buildFollowUpPrompt", () => {
  it("keeps the end of a long reply, where the conclusion is", () => {
    const prompt = buildFollowUpPrompt("do it", `${"a".repeat(10_000)}THE END`);
    expect(prompt).toContain("THE END");
    expect(prompt.length).toBeLessThan(7_500);
  });
});
