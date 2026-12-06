/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyEvent, forceSettleOpenWork, type AssistantTurn, type Turn } from "./turns";

const started = (): Turn[] => {
  let turns: Turn[] = [{ role: "user", text: "Investigate" }];
  turns = applyEvent(turns, { type: "run-status", status: "running" });
  turns = applyEvent(turns, { type: "tool-call-started", callId: "worker", name: "Task", input: { description: "Investigator", run_in_background: true } });
  turns = applyEvent(turns, { type: "tool-call-completed", callId: "worker", name: "Task", status: "completed", result: "Launched." });
  turns = applyEvent(turns, { type: "subagent-event", callId: "worker", event: { type: "run-status", status: "running" } });
  return turns;
};
const task = (turns: Turn[]) => (turns.find((turn): turn is AssistantTurn => turn.role === "assistant")!.blocks.find((block) => block.kind === "tool")) as import("./turns").ToolBlock;

describe("subagents that outlive their run", () => {
  it("stays running when the turn settles, and keeps receiving events after later messages", () => {
    let turns = applyEvent(started(), { type: "subagents-detached", callIds: ["worker"] });
    expect(task(turns)).toMatchObject({ subStatus: "running", detached: true });
    turns = applyEvent(turns, { type: "run-status", status: "finished" });
    turns = forceSettleOpenWork(turns, "cancelled");
    expect(task(turns)).toMatchObject({ subStatus: "running", detached: true });

    // The user wrote again, then the subagent streamed.
    turns = [...turns, { role: "user", text: "How is it going?" }];
    turns = applyEvent(turns, { type: "subagent-event", callId: "worker", event: { type: "text-delta", text: "Reading worker.ts" } });
    expect(JSON.stringify(task(turns).subBlocks)).toContain("Reading worker.ts");

    turns = applyEvent(turns, { type: "subagent-event", callId: "worker", event: { type: "run-status", status: "finished" } });
    expect(task(turns)).toMatchObject({ subStatus: "finished" });
    expect(task(turns).detached).toBeUndefined();
  });

  it("settles a detached subagent that no host owns any more, such as after a restart", () => {
    const turns = forceSettleOpenWork(applyEvent(started(), { type: "subagents-detached", callIds: ["worker"] }), "cancelled", Date.now(), true);
    expect(task(turns)).toMatchObject({ subStatus: "cancelled" });
  });

  it("marks a detached subagent interrupted, not cancelled, keeping its transcript", () => {
    let turns = applyEvent(started(), { type: "subagents-detached", callIds: ["worker"] });
    turns = applyEvent(turns, { type: "subagent-event", callId: "worker", event: { type: "text-delta", text: "Half done" } });
    turns = forceSettleOpenWork(turns, "cancelled", Date.now(), true, true);
    expect(task(turns)).toMatchObject({ subStatus: "interrupted", detached: undefined, subBlocks: [{ kind: "text", text: "Half done" }] });
    // A late "running" event does not revive it.
    turns = applyEvent(turns, { type: "subagent-event", callId: "worker", event: { type: "run-status", status: "running" } });
    expect(task(turns).subStatus).toBe("interrupted");
  });

  it("shows a message the user wrote into the subagent as a steering block of its transcript", () => {
    const turns = applyEvent(started(), { type: "subagent-event", callId: "worker", event: { type: "user-steering", text: "Message from the user: stop early" } });
    expect(task(turns).subBlocks).toEqual([{ kind: "steering", text: "Message from the user: stop early", at: expect.any(Number) }]);
  });

  it("settles a background subagent that was not handed over, as before", () => {
    expect(task(forceSettleOpenWork(started(), "cancelled"))).toMatchObject({ subStatus: "cancelled" });
  });
});
