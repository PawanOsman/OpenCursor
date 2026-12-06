/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applySessionPatch, computerBlockedReason, overlayModelList } from "./sessionView";
import { view } from "./sessionViewFixtures";
import type { ModelDef } from "./types";

describe("applySessionPatch", () => {
  it("applies plain edits without mutating the input", () => {
    const before = view();
    const after = applySessionPatch(before, { model: "m2", mode: "plan", agentApproval: "allow", teamIds: ["t"] });
    expect(after).toMatchObject({ model: "m2", mode: "plan", agentApproval: "allow", teamIds: ["t"] });
    expect(before).toMatchObject({ model: "m1", mode: "agent" });
    expect(before.agentApproval).toBeUndefined();
  });

  it("turns computer use on and recomputes the effective flag", () => {
    expect(applySessionPatch(view(), { computerEnabled: true }).computer).toMatchObject({ enabled: true, effective: true });
    expect(applySessionPatch(view({}, { available: false, reason: "container" }), { computerEnabled: true }).computer.effective).toBe(false);
  });

  it("ignores an enable the host would reject while the master switch is off, and applies the confirmed one", () => {
    const off = view({}, { masterEnabled: false });
    expect(applySessionPatch(off, { computerEnabled: true }).computer).toMatchObject({ enabled: false, masterEnabled: false });
    expect(applySessionPatch(off, { computerEnabled: true, computerMasterConfirmed: true }).computer).toMatchObject({ enabled: true, masterEnabled: true, effective: true });
  });

  it("never shows Full access that was not confirmed", () => {
    const on = view({}, { enabled: true, effective: true });
    expect(applySessionPatch(on, { computerApproval: "full" }).computer.approval).toBe("ask");
    const confirmed = applySessionPatch(on, { computerApproval: "full", computerFullConfirmed: true });
    expect(confirmed.computer).toMatchObject({ approval: "full", fullConfirmed: true });
    expect(applySessionPatch(confirmed, { computerApproval: "auto" }).computer.approval).toBe("auto");
    expect(applySessionPatch(on, { computerApproval: "new-apps" }).computer.approval).toBe("new-apps");
  });

  it("merges model option values per model", () => {
    const a = applySessionPatch(view(), { modelOptions: { modelId: "m1", values: { effort: "high" } } });
    const b = applySessionPatch(a, { modelOptions: { modelId: "m1", values: { speed: "fast" } } });
    expect(b.modelOptions).toEqual({ m1: { effort: "high", speed: "fast" } });
  });
});

describe("overlayModelList", () => {
  const list: ModelDef[] = [{ id: "m1", name: "M1", kind: "openai", options: [
    { key: "effort", label: "Effort", type: "select", values: ["low", "high"], value: "low" },
    { key: "speed", label: "Speed", type: "toggle", value: "off" },
  ] }, { id: "m2", name: "M2", kind: "openai", options: [] }];

  it("overlays values of known keys only and keeps identity when nothing applies", () => {
    expect(overlayModelList(list, undefined)).toBe(list);
    const out = overlayModelList(list, { m1: { effort: "high", bogus: "x" } });
    expect(out[0].options.map((o) => o.value)).toEqual(["high", "off"]);
    expect(out[0].options).toHaveLength(2);
    expect(out[1]).toBe(list[1]);
    expect(list[0].options[0].value).toBe("low");
  });
});

describe("computerBlockedReason", () => {
  it("explains why computer use cannot run", () => {
    expect(computerBlockedReason(view({}, { available: false, reason: "container" }).computer)).toBe("Not available in container mode");
    expect(computerBlockedReason(view({}, { masterEnabled: false }).computer)).toBe("Turned off in Settings > Computer use");
    expect(computerBlockedReason(view().computer)).toBeUndefined();
  });
});

describe("modeBlocked", () => {
  it("follows a mode edit and drives effective", () => {
    const on = view({ mode: "agent" }, { enabled: true, effective: true });
    const ask = applySessionPatch(on, { mode: "ask" });
    expect(ask.computer).toMatchObject({ modeBlocked: true, effective: false });
    expect(computerBlockedReason(ask.computer)).toBe("Computer use only works in Agent mode");
    expect(applySessionPatch(ask, { mode: "debug" }).computer).toMatchObject({ effective: true });
  });
});

describe("applySessionPatch: persona and Custom rules", () => {
  it("applies the persona", () => {
    expect(applySessionPatch(view(), { personaId: "reviewer" }).personaId).toBe("reviewer");
  });
  it("saved agent rules become the session's rules with the Custom preset", () => {
    const rules = { ...view().agentRules, shell: { mode: "allow" as const, allowlist: ["git status"], denylist: [] } };
    const next = applySessionPatch(view(), { agentRules: rules });
    expect(next).toMatchObject({ agentApproval: "custom", agentRulesCustomised: true });
    expect(next.agentRules.shell.allowlist).toEqual(["git status"]);
    expect(view().agentRulesCustomised).toBe(false);
  });
  it("saved computer rules switch the computer approval to Custom", () => {
    const base = view({}, { enabled: true });
    const next = applySessionPatch(base, { computerApproval: "custom", computerCustom: { ...base.computer.custom, maxActionsPerRun: 3 } });
    expect(next.computer).toMatchObject({ approval: "custom", customised: true });
    expect(next.computer.custom.maxActionsPerRun).toBe(3);
    expect(applySessionPatch(base, { computerApproval: "custom" }).computer.approval).toBe("custom");
  });
});
