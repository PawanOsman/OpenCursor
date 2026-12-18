/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { ToolBlock, Turn } from "../../types";
import { countRunning, deriveTasks, formatElapsed, groupTasks } from "./tasksModel";

const tool = (partial: Partial<ToolBlock> & Pick<ToolBlock, "callId" | "name">): ToolBlock => ({ kind: "tool", input: {}, status: "completed", ...partial });
const assistant = (...blocks: ToolBlock[]): Turn => ({ role: "assistant", blocks });

describe("deriveTasks", () => {
  it("keeps only shell, check and subagent calls, in transcript order", () => {
    const turns: Turn[] = [
      { role: "user", text: "go" } as Turn,
      assistant(
        tool({ callId: "a", name: "Read", input: { path: "x" } }),
        tool({ callId: "b", name: "Shell", input: { command: "npm test\n--watch" }, status: "running", startedAt: 5 }),
        tool({ callId: "c", name: "RunChecks", input: { command: "tsc" }, outcome: { status: "failed", exitCode: 2 } }),
      ),
    ];
    const items = deriveTasks(turns, true);
    expect(items.map(i => [i.callId, i.kind, i.status])).toEqual([["b", "shell", "running"], ["c", "checks", "error"]]);
    expect(items[0]).toMatchObject({ title: "npm test", detail: "npm test\n--watch", startedAt: 5, canStop: true, hasTranscript: false });
    expect(items[1].canStop).toBe(false);
  });

  it("reads subagent state from subStatus and walks nested calls", () => {
    const sub = tool({
      callId: "t1", name: "Task", input: { description: "Explore", prompt: "Look around" }, status: "completed", subStatus: "running",
      subBlocks: [tool({ callId: "n1", name: "Shell", input: { command: "ls" }, status: "running" })],
    });
    const done = tool({ callId: "t2", name: "Task", input: { description: "Review" }, subStatus: "finished" });
    const stopped = tool({ callId: "t3", name: "Task", input: {}, subStatus: "cancelled" });
    const items = deriveTasks([assistant(sub, done, stopped)], true);
    expect(items.map(i => [i.callId, i.status, i.depth])).toEqual([["t1", "running", 0], ["n1", "running", 1], ["t2", "completed", 0], ["t3", "cancelled", 0]]);
    expect(items[0]).toMatchObject({ canStop: true, hasTranscript: true, detail: "Look around" });
    expect(items[1]).toMatchObject({ canStop: false, parentTitle: "Explore", hasTranscript: false });
    expect(items[3].title).toBe("Task");
  });

  it("treats a returned call whose process still runs as running, and aborted as stopped", () => {
    const items = deriveTasks([assistant(
      tool({ callId: "bg", name: "Shell", input: { command: "vite" }, outcome: { status: "completed", processStatus: "running" } }),
      tool({ callId: "ab", name: "Shell", input: { command: "sleep 9" }, outcome: { status: "aborted" } }),
    )], true);
    expect(items.map(i => i.status)).toEqual(["running", "cancelled"]);
    expect(items[0].canStop).toBe(false);
  });

  it("does not keep a returned call running after the run is over (its process snapshot is never refreshed)", () => {
    const turns = [assistant(tool({ callId: "bg", name: "Shell", input: { command: "sleep 60" }, outcome: { status: "completed", processStatus: "running" } }))];
    expect(deriveTasks(turns, true)[0].status).toBe("running");
    expect(deriveTasks(turns, false)[0].status).toBe("completed");
    expect(countRunning(turns, true)).toBe(1);
    expect(countRunning(turns, false)).toBe(0);
  });
});

describe("calls whose process has exited during a live run", () => {
  const snapshot = (callId: string, name: string, jobId?: string) => tool({ callId, name, input: { command: "pip install torch" }, outcome: { status: "running", processStatus: "running", jobId } });
  const turns = [assistant(snapshot("s1", "Shell", "sh1"), snapshot("s2", "Shell", "sh2"), snapshot("n", "Shell"))];

  it("counts only the calls whose job the host still reports alive", () => {
    expect(deriveTasks(turns, true, new Set(["sh2"])).map(i => [i.callId, i.status])).toEqual([["s1", "completed"], ["s2", "running"], ["n", "running"]]);
    expect(countRunning(turns, true, new Set())).toBe(1);
    expect(countRunning(turns, true, new Set(["sh1", "sh2"]))).toBe(3);
  });

  it("falls back to the snapshot until the host has reported anything", () => {
    expect(countRunning(turns, true, undefined)).toBe(3);
  });

  it("never lets the host list revive a call that returned finished, or override one still in flight", () => {
    const mixed = [assistant(
      tool({ callId: "done", name: "Shell", input: { command: "ls" }, outcome: { status: "completed", processStatus: "completed", jobId: "sh9" } }),
      tool({ callId: "flight", name: "Shell", input: { command: "sleep 9" }, status: "running" }),
    )];
    expect(deriveTasks(mixed, true, new Set()).map(i => i.status)).toEqual(["completed", "running"]);
    expect(deriveTasks(mixed, true, new Set(["sh9"])).map(i => i.status)).toEqual(["completed", "running"]);
  });
});

describe("interrupted subagents", () => {
  it("are neither running nor stoppable, and carry the id to resume", () => {
    const turns = [assistant(tool({ callId: "w1", name: "Task", input: { description: "Worker" }, subStatus: "interrupted" }), tool({ callId: "w2", name: "Task", input: { description: "Again", resume: "w0" }, subStatus: "interrupted" }))];
    const [first, second] = deriveTasks(turns, false);
    expect(first).toMatchObject({ status: "interrupted", canStop: false, resumeId: "w1" });
    expect(second.resumeId).toBe("w0");
    expect(countRunning(turns, true)).toBe(0);
  });
});

describe("groupTasks", () => {
  it("splits running and finished, hiding cleared ids, newest finished first", () => {
    const items = deriveTasks([assistant(
      tool({ callId: "1", name: "Shell", input: { command: "a" } }),
      tool({ callId: "2", name: "Shell", input: { command: "b" }, status: "running" }),
      tool({ callId: "3", name: "Shell", input: { command: "c" } }),
    )], true);
    const groups = groupTasks(items, new Set(["1"]));
    expect(groups.running.map(i => i.callId)).toEqual(["2"]);
    expect(groups.finished.map(i => i.callId)).toEqual(["3"]);
  });
});

describe("formatElapsed", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatElapsed(-5)).toBe("0s");
    expect(formatElapsed(42_900)).toBe("42s");
    expect(formatElapsed(185_000)).toBe("3m 05s");
    expect(formatElapsed(3_720_000)).toBe("1h 02m");
  });
});

describe("deriveTasks cache", () => {
  const turns = (): Turn[] => [assistant(
    tool({ callId: "s", name: "Shell", input: { command: "sleep 10" }, outcome: { status: "running", processStatus: "running", jobId: "j1" } }),
    tool({ callId: "t", name: "Task", input: { description: "look" }, status: "running", subStatus: "running" }),
  )];

  it("scans a transcript once for the same arguments", () => {
    const list = turns();
    const live = new Set(["j1"]);
    const first = deriveTasks(list, true, live);
    expect(deriveTasks(list, true, live)).toBe(first);
    // countRunning goes through the same result.
    expect(countRunning(list, true, live)).toBe(2);
    expect(deriveTasks(list, true, live)).toBe(first);
  });

  it("derives again when the run state or the live jobs change", () => {
    const list = turns();
    const running = deriveTasks(list, true);
    const idle = deriveTasks(list, false);
    expect(idle).not.toBe(running);
    expect(running.map(i => i.status)).toEqual(["running", "running"]);
    expect(idle.map(i => i.status)).toEqual(["completed", "running"]);
    const none = new Set<string>();
    const exited = deriveTasks(list, true, none);
    expect(exited.map(i => i.status)).toEqual(["completed", "running"]);
    expect(deriveTasks(list, true, none)).toBe(exited);
    // Another set with the same ids is another argument: correct, just not shared.
    expect(deriveTasks(list, true, new Set<string>())).toEqual(exited);
  });

  it("derives again for a new transcript array, as the reducer produces on every change", () => {
    const list = turns();
    const first = deriveTasks(list, true);
    const next = [...list, assistant(tool({ callId: "c", name: "RunChecks", input: { command: "tsc" }, status: "running" }))];
    const second = deriveTasks(next, true);
    expect(second).not.toBe(first);
    expect(second.map(i => i.callId)).toEqual(["s", "t", "c"]);
    expect(deriveTasks(list, true)).toBe(first);
  });

  it("does not let one caller's grouping disturb another's list", () => {
    const list = [assistant(tool({ callId: "a", name: "Shell" }), tool({ callId: "b", name: "Shell" }))];
    const first = deriveTasks(list, false);
    expect(groupTasks(first, new Set()).finished.map(i => i.callId)).toEqual(["b", "a"]);
    expect(deriveTasks(list, false).map(i => i.callId)).toEqual(["a", "b"]);
  });
});
