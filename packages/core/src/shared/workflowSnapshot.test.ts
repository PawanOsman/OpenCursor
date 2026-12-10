import { describe, expect, it } from "vitest";
import { encodeWorkflowSnapshot, parseWorkflowSnapshot, workflowStages, type WorkflowSnapshot } from "./workflowSnapshot";

const base: WorkflowSnapshot = { v: 1, name: "demo", phases: ["Build", "Review", "Gate"], agents: [], log: [], startedAt: 1000 };

describe("workflow snapshot", () => {
  it("round-trips and ignores other text", () => {
    expect(parseWorkflowSnapshot(encodeWorkflowSnapshot(base) + "\nResult: x")).toMatchObject({ name: "demo", phases: ["Build", "Review", "Gate"] });
    expect(parseWorkflowSnapshot("Running…")).toBeUndefined();
    expect(parseWorkflowSnapshot("@workflow {not json")).toBeUndefined();
    expect(parseWorkflowSnapshot('@workflow {"v":2}')).toBeUndefined();
  });

  it("shows every declared stage before the first agent starts", () => {
    expect(workflowStages(base).map((s) => s.status)).toEqual(["pending", "pending", "pending"]);
  });

  it("derives running, done, failed and pending stages with counts", () => {
    const snapshot: WorkflowSnapshot = {
      ...base, current: "Review",
      agents: [
        { id: 1, label: "a", phase: "Build", state: "ok", startedAt: 1 },
        { id: 2, label: "b", phase: "Build", state: "ok", startedAt: 1 },
        { id: 3, label: "c", phase: "Review", state: "running", startedAt: 1 },
        { id: 4, label: "d", phase: "Review", state: "ok", startedAt: 1 },
      ],
    };
    const stages = workflowStages(snapshot);
    expect(stages[0]).toMatchObject({ title: "Build", status: "done", total: 2, ok: 2 });
    expect(stages[1]).toMatchObject({ title: "Review", status: "running", total: 2, running: 1, ok: 1 });
    expect(stages[2]).toMatchObject({ title: "Gate", status: "pending", total: 0 });
    const failed = workflowStages({ ...base, current: "Gate", endedAt: 5, outcome: "failed", agents: [{ id: 1, label: "a", phase: "Build", state: "failed", startedAt: 1 }] });
    expect(failed[0].status).toBe("failed");
  });

  it("adds stages the script started on its own and works without declared phases", () => {
    const own = workflowStages({ ...base, phases: [], agents: [{ id: 1, label: "a", state: "running", startedAt: 1 }] });
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ status: "running", total: 1 });
  });
});
