/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { approvalChipLabel, normalizeSessionComposer } from "./sessionSettings";

describe("normalizeSessionComposer", () => {
  it("keeps valid fields and drops everything else without throwing", () => {
    expect(normalizeSessionComposer(undefined)).toEqual({});
    expect(normalizeSessionComposer("x")).toEqual({});
    expect(normalizeSessionComposer([1])).toEqual({});
    expect(normalizeSessionComposer({
      model: "m", mode: "plan", agentApproval: "allow", teamIds: ["a", 2], startedAt: 10,
      computer: { enabled: true, approval: "auto", fullConfirmed: true, junk: 1 },
      modelOptions: { m: { effort: "high", bad: 1 }, empty: {}, notAnObject: 3 }, extra: true,
    })).toEqual({ model: "m", mode: "plan", agentApproval: "allow", teamIds: ["a"], startedAt: 10, computer: { enabled: true, approval: "auto", fullConfirmed: true }, modelOptions: { m: { effort: "high" } } });
    expect(normalizeSessionComposer({ model: "m".repeat(600), mode: "root", agentApproval: "yolo", startedAt: -1 })).toEqual({});
  });
  it("a stored Full access without its confirmation can never be honoured", () => {
    expect(normalizeSessionComposer({ computer: { enabled: true, approval: "full" } }).computer).toEqual({ enabled: true });
    expect(normalizeSessionComposer({ computer: { approval: "full", fullConfirmed: true } }).computer).toEqual({ approval: "full", fullConfirmed: true });
  });
});

describe("approvalChipLabel", () => {
  it("summarises both halves only while computer use is on", () => {
    expect(approvalChipLabel("ask")).toBe("Ask for approval");
    expect(approvalChipLabel("allow", { enabled: false, approval: "full" })).toBe("Full access");
    expect(approvalChipLabel("allow", { enabled: true, approval: "ask" })).toBe("Full access · Computer: Ask");
    expect(approvalChipLabel("review", { enabled: true, approval: "new-apps" })).toBe("Approve for me · Computer: New apps");
    expect(approvalChipLabel(undefined)).toBe("Permissions");
  });
});
