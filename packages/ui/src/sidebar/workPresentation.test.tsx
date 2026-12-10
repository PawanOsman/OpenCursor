/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { splitWork, hasLiveWork } from "./workPresentation";
import type { AssistantBlock, AssistantTurn, ToolBlock } from "./types";

const tool: ToolBlock = { kind: "tool", callId: "test", name: "Shell", input: {}, status: "completed" };
describe("work and conclusion presentation", () => {
  it("keeps the final response outside work and preserves its preceding commentary", () => {
    const turn: AssistantTurn = { role: "assistant", blocks: [{ kind: "text", text: "I will inspect this." }, tool, { kind: "text", text: "Checking results.\n\nThe fix is ready." }], finalText: "The fix is ready." };
    const { activity, conclusion } = splitWork(turn, false);
    expect(activity).toEqual([turn.blocks[0], tool, { kind: "text", text: "Checking results." }]);
    expect(conclusion).toEqual([{ kind: "text", text: "The fix is ready." }]);
    expect(splitWork(turn, true)).toEqual({ activity: turn.blocks, conclusion: [] });
  });
  it("shows the whole answer in legacy text-only chats", () => {
    const turn: AssistantTurn = { role: "assistant", blocks: [{ kind: "text", text: "Hello!" }] };
    expect(splitWork(turn, false)).toEqual({ activity: [], conclusion: turn.blocks });
  });
  it("shows a concluding notice delivered only in the run result", () => {
    const turn: AssistantTurn = { role: "assistant", blocks: [tool], finalText: "Paused at the token budget. Completed work is retained." };
    expect(splitWork(turn, false)).toEqual({ activity: [tool], conclusion: [{ kind: "text", text: turn.finalText }] });
  });
  it("keeps errors and recovery controls available after collapsing", () => {
    const turn: AssistantTurn = { role: "assistant", blocks: [tool, { kind: "max-steps", steps: 10 }, { kind: "error", message: "Request failed" }] };
    expect(splitWork(turn, false)).toEqual({ activity: [tool], conclusion: turn.blocks.slice(1) });
  });
  it("does not treat progress before the last tool as a final response", () => {
    const turn: AssistantTurn = { role: "assistant", blocks: [{ kind: "text", text: "I will change the file." }, tool] };
    expect(splitWork(turn, false)).toEqual({ activity: turn.blocks, conclusion: [] });
  });
  it("keeps live tools from previous steering segments open", () => {
    expect(hasLiveWork([{ ...tool, subStatus: "running" }])).toBe(true);
    expect(hasLiveWork([tool])).toBe(false);
  });
});

describe("presented files", () => {
  const tool = (name: string): AssistantBlock => ({ kind: "tool", callId: name, name, input: {}, status: "completed" });
  it("moves the PresentFiles card out of folded work and after the final reply", () => {
    const turn = { role: "assistant", blocks: [tool("Shell"), tool("PresentFiles"), { kind: "text", text: "Done." }] } as AssistantTurn;
    const { activity, conclusion } = splitWork(turn, false);
    expect(activity.map(b => b.kind === "tool" && b.name)).toEqual(["Shell"]);
    expect(conclusion.map(b => b.kind === "tool" ? b.name : b.kind)).toEqual(["text", "PresentFiles"]);
  });
  it("keeps the plan card after the final reply too", () => {
    const turn = { role: "assistant", blocks: [tool("Read"), tool("WritePlan"), { kind: "text", text: "Plan written." }] } as AssistantTurn;
    const { activity, conclusion } = splitWork(turn, false);
    expect(activity.map(b => b.kind === "tool" && b.name)).toEqual(["Read"]);
    expect(conclusion.map(b => b.kind === "tool" ? b.name : b.kind)).toEqual(["text", "WritePlan"]);
  });
  it("keeps it in the activity while the run is live", () => {
    const turn = { role: "assistant", blocks: [tool("PresentFiles")] } as AssistantTurn;
    expect(splitWork(turn, true).activity).toHaveLength(1);
  });
});
