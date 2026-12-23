/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import { DEFAULT_APPROVAL, type ApprovalPolicy } from "../agent/approvalPolicy";
import { customFromGlobal } from "../agent/computer/custom";
import { DEFAULT_COMPUTER_USE } from "../agent/computer/types";
import { migrateLegacyDefaults, normalizeNewChat, toSettingsWrite, type NewChatHelpers, type NewChatSource } from "./newChatDefaults";
import { SESSION_DEFAULTS_KEY, SESSION_DEFAULTS_MIGRATED_KEY, clearLegacySessionDefaults, readLegacySessionDefaults } from "./sessionDefaults";

const helpers: NewChatHelpers = {
  optionsKeyFor: (id) => id.replace("::", ":"),
  optionsFor: () => [{ key: "reasoning_effort", label: "Effort", type: "select", values: ["low", "high"], value: "low" }],
};
const source = (over: Partial<NewChatSource> = {}): NewChatSource => ({ approvalPolicy: structuredClone(DEFAULT_APPROVAL), computerUse: { ...DEFAULT_COMPUTER_USE }, newChat: { mode: "agent" }, ...over });
const modes = (policy?: Partial<ApprovalPolicy>) => (["shell", "edits", "delete", "mcp", "web", "outside"] as const).map((type) => policy?.[type]?.mode);

describe("normalizeNewChat", () => {
  it("accepts valid data and drops everything else", () => {
    expect(normalizeNewChat(undefined)).toEqual({ mode: "agent" });
    expect(normalizeNewChat({ mode: "plan", computerEnabled: true, customModes: { shell: "allow", edits: "bogus", nope: "ask" } })).toEqual({ mode: "plan", computerEnabled: true, customModes: { shell: "allow" } });
    expect(normalizeNewChat({ mode: "root", computerEnabled: "yes", customModes: [] })).toEqual({ mode: "agent" });
  });
});

describe("toSettingsWrite", () => {
  it("writes model, persona, teams and mode to their Settings keys", () => {
    const out = toSettingsWrite(source(), { model: "api::m", personaId: "researcher", teamIds: ["t"], mode: "plan" }, helpers);
    expect(out).toEqual({ model: "api::m", features: { activePersonaId: "researcher", activeTeamIds: ["t"], newChat: { mode: "plan" } } });
    expect(toSettingsWrite(source(), { mode: "agent" }, helpers).features).toEqual({});
  });
  it("an approval preset flattens the modes, keeps the lists and remembers a mixed policy once", () => {
    const mixed = structuredClone(DEFAULT_APPROVAL);
    mixed.shell = { mode: "allow", allowlist: ["git status"], denylist: [] };
    mixed.edits = { mode: "review", allowlist: [], denylist: ["*.env"] };
    const out = toSettingsWrite(source({ approvalPolicy: mixed }), { approvalPreset: "ask" }, helpers);
    expect(modes(out.features.approvalPolicy)).toEqual(["ask", "ask", "ask", "ask", "ask", "ask"]);
    expect(out.features.approvalPolicy!.shell.allowlist).toEqual(["git status"]);
    expect(out.features.approvalPolicy!.edits.denylist).toEqual(["*.env"]);
    expect(out.features.approvalPolicy!.computer).toEqual(mixed.computer);
    expect(out.features.newChat!.customModes).toMatchObject({ shell: "allow", edits: "review" });
    // Custom without rules brings the modes back and forgets the stash.
    const back = toSettingsWrite(source({ approvalPolicy: out.features.approvalPolicy, newChat: out.features.newChat }), { restoreCustomModes: true }, helpers);
    expect(back.features.approvalPolicy!.shell.mode).toBe("allow");
    expect(back.features.approvalPolicy!.edits.mode).toBe("review");
    expect(back.features.newChat!.customModes).toBeUndefined();
    // A uniform policy is not stashed again.
    const uniform = toSettingsWrite(source(), { approvalPreset: "review" }, helpers);
    expect(uniform.features.newChat).toBeUndefined();
    expect(modes(uniform.features.approvalPolicy)).toEqual(Array(6).fill("review"));
  });
  it("Custom rules replace modes and lists of the six types and drop the stash", () => {
    const rules = Object.fromEntries(["shell", "edits", "delete", "mcp", "web", "outside"].map((k) => [k, { mode: "deny", allowlist: ["a"], denylist: ["b"] }])) as any;
    const out = toSettingsWrite(source({ newChat: { mode: "agent", customModes: { shell: "allow" } } }), { agentRules: rules }, helpers);
    expect(out.features.approvalPolicy!.web).toEqual({ mode: "deny", allowlist: ["a"], denylist: ["b"] });
    expect(out.features.newChat).toEqual({ mode: "agent" });
  });
  it("computer approval, Full access acknowledgement and the on/off flag", () => {
    expect(toSettingsWrite(source(), { computer: { approval: "auto" } }, helpers).features.computerUse).toMatchObject({ approval: "auto", fullAccessAcknowledged: false });
    expect(toSettingsWrite(source(), { computer: { approval: "full", acknowledgeFull: true } }, helpers).features.computerUse).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
    const out = toSettingsWrite(source(), { computer: { enabled: true } }, helpers);
    expect(out.features.newChat).toEqual({ mode: "agent", computerEnabled: true });
    expect(out.features.computerUse).toBeUndefined();
    expect(toSettingsWrite(source(), { computer: { approval: "custom" } }, helpers).features).toEqual({});
  });
  it("computer Custom rules land in the global config through every rule key", () => {
    const custom = { ...customFromGlobal(DEFAULT_COMPUTER_USE), approval: "auto" as const, allowedApps: ["calc"], maxActionsPerRun: 9 };
    const cu = toSettingsWrite(source(), { computer: { custom } }, helpers).features.computerUse!;
    expect(cu).toMatchObject({ approval: "auto", allowedApps: ["calc"], maxActionsPerRun: 9, fullAccessAcknowledged: false });
    expect(cu.enabled).toBe(DEFAULT_COMPUTER_USE.enabled);
  });
  it("model options are written under the Settings > Models key and respect allowed values", () => {
    const out = toSettingsWrite(source(), { modelOptions: [{ modelId: "api::m", values: { reasoning_effort: "high", other: "x" } }] }, helpers);
    expect(out.features.modelOptions!["api:m"]).toEqual([{ key: "reasoning_effort", label: "Effort", type: "select", values: ["low", "high"], value: "high" }]);
    const bad = toSettingsWrite(source(), { modelOptions: [{ modelId: "api::m", values: { reasoning_effort: "nope" } }] }, helpers);
    expect(bad.features.modelOptions?.["api:m"]?.[0].value).toBe("low");
    const context = { ...helpers, optionsFor: () => [{ key: "max_context", label: "Context budget", type: "select" as const, values: ["128k"], value: "128k", custom: { min: 4096 } }] };
    const custom = toSettingsWrite(source(), { modelOptions: [{ modelId: "api::m", values: { max_context: "262144" } }] }, context);
    expect(custom.features.modelOptions!["api:m"][0].value).toBe("262144");
  });
});

describe("legacy defaults migration", () => {
  it("moves every stored key into Settings values; the stored value wins", () => {
    const stored = {
      model: "api::old", mode: "debug", personaId: "reviewer", teamIds: ["x"], agentApproval: "review",
      computer: { enabled: true, approval: "full", fullConfirmed: true }, modelOptions: { "api::old": { reasoning_effort: "high" } },
    };
    const out = migrateLegacyDefaults(stored, source({ newChat: { mode: "ask" } }), helpers);
    expect(out.model).toBe("api::old");
    expect(out.features).toMatchObject({ activePersonaId: "reviewer", activeTeamIds: ["x"], newChat: { mode: "debug", computerEnabled: true } });
    expect(modes(out.features.approvalPolicy)).toEqual(Array(6).fill("review"));
    expect(out.features.computerUse).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
    expect(out.features.modelOptions!["api:old"][0].value).toBe("high");
  });
  it("is harmless for garbage and never migrates unconfirmed Full access or agent Full access", () => {
    expect(migrateLegacyDefaults("garbage", source(), helpers).features).toEqual({});
    const out = migrateLegacyDefaults({ agentApproval: "allow", computer: { approval: "full" } }, source(), helpers);
    expect(out.features.approvalPolicy).toBeUndefined();
    expect(out.features.computerUse).toBeUndefined();
  });
  it("reads the legacy record once and remembers that it migrated", async () => {
    const values = new Map<string, unknown>([[SESSION_DEFAULTS_KEY, { model: "m" }]]);
    const memento = { get: <T>(k: string) => values.get(k) as T | undefined, update: async (k: string, v: unknown) => { if (v === undefined) values.delete(k); else values.set(k, v); } };
    expect(readLegacySessionDefaults(memento)).toEqual({ model: "m" });
    await clearLegacySessionDefaults(memento);
    expect(values.has(SESSION_DEFAULTS_KEY)).toBe(false);
    expect(values.get(SESSION_DEFAULTS_MIGRATED_KEY)).toBe(true);
    values.set(SESSION_DEFAULTS_KEY, { model: "again" });
    expect(readLegacySessionDefaults(memento)).toBeUndefined();
  });
});
