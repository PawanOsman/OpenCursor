/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { encodeWorkflowSnapshot, parseWorkflowSnapshot, type WorkflowSnapshot } from "@opencursor/core/shared/workflowSnapshot";
import type { ToolBlock } from "./types";
import { workflowViewOf } from "./workflowModel";

const snapshot = (rev: number, extra: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot => ({
  v: 1, rev, name: "audit", phases: ["scan"], current: "scan", log: [], startedAt: 10,
  agents: [{ id: 1, label: "one", phase: "scan", state: "running", startedAt: 11 }], ...extra,
});

describe("parseWorkflowSnapshot cache", () => {
  it("returns the same object for the same snapshot line", () => {
    const line = encodeWorkflowSnapshot(snapshot(1));
    const first = parseWorkflowSnapshot(line);
    expect(first).toEqual(snapshot(1));
    expect(parseWorkflowSnapshot(line)).toBe(first);
    // Only the first line is the snapshot: text after it does not change the answer.
    expect(parseWorkflowSnapshot(line + "\nthe rest of the result")).toBe(first);
    // A separately built string with the same characters.
    expect(parseWorkflowSnapshot(JSON.parse(JSON.stringify(line)) as string)).toBe(first);
  });

  it("returns a new object when the snapshot changes", () => {
    const first = parseWorkflowSnapshot(encodeWorkflowSnapshot(snapshot(2)));
    const second = parseWorkflowSnapshot(encodeWorkflowSnapshot(snapshot(3)));
    expect(second).not.toBe(first);
    expect(second?.rev).toBe(3);
  });

  it("still answers undefined for text that is no snapshot, every time", () => {
    for (let pass = 0; pass < 2; pass++) {
      expect(parseWorkflowSnapshot(undefined)).toBeUndefined();
      expect(parseWorkflowSnapshot("plain result")).toBeUndefined();
      expect(parseWorkflowSnapshot("@workflow {broken")).toBeUndefined();
      expect(parseWorkflowSnapshot('@workflow {"v":2,"name":"x","phases":[],"agents":[]}')).toBeUndefined();
    }
  });

  it("is bounded: an old line is parsed again after many others, with equal content", () => {
    const line = encodeWorkflowSnapshot(snapshot(1000));
    const first = parseWorkflowSnapshot(line);
    for (let rev = 2000; rev < 2100; rev++) parseWorkflowSnapshot(encodeWorkflowSnapshot(snapshot(rev)));
    const again = parseWorkflowSnapshot(line);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });

  it("keeps a line that is still being read while others come and go", () => {
    const line = encodeWorkflowSnapshot(snapshot(5000));
    const first = parseWorkflowSnapshot(line);
    for (let rev = 6000; rev < 6100; rev++) {
      parseWorkflowSnapshot(encodeWorkflowSnapshot(snapshot(rev)));
      expect(parseWorkflowSnapshot(line)).toBe(first);
    }
  });

  it("gives the views of two blocks with the same result the same snapshot", () => {
    const result = encodeWorkflowSnapshot(snapshot(7000));
    const block = (extra: Partial<ToolBlock>): ToolBlock => ({ kind: "tool", callId: "w", name: "Workflow", input: {}, status: "running", result, ...extra });
    // An event of one of the workflow's agents replaces the block and leaves its result alone.
    const before = workflowViewOf(block({}));
    const after = workflowViewOf(block({ workflowAgents: { "w.w1": { kind: "tool", callId: "w.w1", name: "Task", input: {}, status: "running" } } }));
    expect(after.snapshot).toBe(before.snapshot);
    expect(after.running).toBe(true);
  });
});
