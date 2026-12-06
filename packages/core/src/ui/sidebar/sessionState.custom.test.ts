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
import { applyPatch, buildApprovalPolicy, materialize, resolveSession, sanitizePatch, viewFor, type SessionGlobals } from "./sessionState";
import { DEFAULT_APPROVAL, type ApprovalPolicy } from "../../agent/approvalPolicy";
import { customFromGlobal } from "../../agent/computer/custom";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "../../agent/computer/types";
import type { SessionComposerState, SessionDefaults, SessionSettingPatch } from "../../shared/sessionSettings";

const globals = (computer: Partial<ComputerUseConfig> = {}, policy: ApprovalPolicy = DEFAULT_APPROVAL): SessionGlobals => ({
  model: "api::global", approvalPolicy: structuredClone(policy), computerUse: { ...DEFAULT_COMPUTER_USE, ...computer }, activeTeamIds: [], activePersonaId: "default", defaultMode: "agent",
});
const startedConv = (composer?: SessionComposerState, turns: any[] = []) => ({ steps: [{ kind: "user", text: "hi" }] as any, composer, turns });
/** The values the unsent session shows are the Settings values: a legacy "defaults" argument is folded into the globals. */
function withDefaults(g: SessionGlobals, d: SessionDefaults): SessionGlobals {
  const out: SessionGlobals = { ...g, computerUse: { ...g.computerUse }, approvalPolicy: structuredClone(g.approvalPolicy) };
  if (d.model) out.model = d.model;
  if (d.mode) out.defaultMode = d.mode;
  if (d.personaId) out.activePersonaId = d.personaId;
  if (d.teamIds) out.activeTeamIds = d.teamIds;
  if (d.computer?.enabled !== undefined) out.newChatComputerEnabled = d.computer.enabled;
  if (d.computer?.approval && d.computer.approval !== "custom") { out.computerUse.approval = d.computer.approval; out.computerUse.fullAccessAcknowledged = d.computer.fullConfirmed === true; }
  if (d.agentApproval === "ask" || d.agentApproval === "review" || d.agentApproval === "allow") for (const key of ["shell", "edits", "delete", "mcp", "web", "outside"] as const) out.approvalPolicy[key] = { ...out.approvalPolicy[key], mode: d.agentApproval };
  return out;
}
const resolve = (conv: any, defaults: SessionDefaults = {}, g = globals(), extra: object = {}) => resolveSession({ conv, globals: withDefaults(g, defaults), ...extra });
const edit = (resolved: ReturnType<typeof resolve>, patch: SessionSettingPatch, g = globals(), opts: { host?: boolean; startedAt?: number } = {}) =>
  applyPatch({ resolved, globals: g, hostAvailable: opts.host ?? true, now: 1000, startedAt: opts.startedAt }, patch, { reconfirm: false, master: g.computerUse.enabled });
const host = { available: true };

describe("persona per session", () => {
  it("an unsent session shows the Settings default persona", () => {
    expect(resolve(undefined).personaId).toBe("default");
    expect(resolve(undefined, { personaId: "reviewer" }).personaId).toBe("reviewer");
  });
  it("a started session keeps its own persona; legacy sessions keep conversation.personaId", () => {
    expect(resolve(startedConv({ startedAt: 1, personaId: "mine" }), { personaId: "other" }).personaId).toBe("mine");
    expect(resolve({ ...startedConv(undefined), personaId: "old" }, { personaId: "other" }).personaId).toBe("old");
    // A legacy session follows the Settings persona.
    expect(resolve(startedConv(undefined), { personaId: "other" }).personaId).toBe("other");
  });
  it("an edit in an unsent session becomes the default; in a started session it stays with the session", () => {
    expect(edit(resolve(undefined), { personaId: "reviewer" })).toMatchObject({ ok: true, target: "settings", write: { personaId: "reviewer" } });
    const r = edit(resolve(startedConv({ startedAt: 1, personaId: "a" })), { personaId: "b" }, globals(), { startedAt: 1 });
    expect(r).toMatchObject({ ok: true, target: "session", composer: { personaId: "b" } });
  });
  it("rejects unknown personas and changes after the first step", () => {
    const ctx = (extra: object) => ({ resolved: resolve(startedConv({ startedAt: 1, personaId: "a" })), globals: globals(), hostAvailable: true, now: 1, ...extra });
    expect(applyPatch(ctx({ knownPersona: () => false }), { personaId: "zzz" }, { reconfirm: false, master: false })).toMatchObject({ ok: false });
    expect(applyPatch(ctx({ personaLocked: true }), { personaId: "b" }, { reconfirm: false, master: false })).toMatchObject({ ok: false });
    expect(applyPatch(ctx({ personaLocked: true }), { personaId: "a" }, { reconfirm: false, master: false })).toMatchObject({ ok: true });
  });
  it("the view carries the persona", () => {
    expect(viewFor(resolve(undefined, { personaId: "p" }), globals(), host, undefined).personaId).toBe("p");
  });
});

describe("Custom agent rules per session", () => {
  const rules = (over: object = {}) => ({ ...Object.fromEntries(["shell", "edits", "delete", "mcp", "web", "outside"].map((k) => [k, { mode: "ask", allowlist: [], denylist: [] }])), ...over }) as any;
  const mine = rules({ shell: { mode: "allow", allowlist: ["git status"], denylist: ["rm *"] }, web: { mode: "deny", allowlist: [], denylist: [] } });
  it("saved in an unsent session: written to the Settings approval rules", () => {
    expect(edit(resolve(undefined), { agentRules: mine })).toMatchObject({ ok: true, target: "settings", write: { agentRules: mine } });
  });
  it("saved in a started session: only that session, defaults untouched", () => {
    const r = edit(resolve(startedConv({ startedAt: 1, agentApproval: "ask" })), { agentRules: mine }, globals(), { startedAt: 1 });
    expect(r).toMatchObject({ ok: true, target: "session", composer: { agentApproval: "custom", agentRules: mine } });
  });
  it("the policy of a Custom session uses its rules for the six agent actions; the computer rule stays derived", () => {
    const g = globals({}, { ...DEFAULT_APPROVAL, shell: { mode: "ask", allowlist: ["global"], denylist: [] } });
    const policy = buildApprovalPolicy(g.approvalPolicy, "custom", "auto", mine);
    expect(policy.shell).toEqual({ mode: "allow", allowlist: ["git status"], denylist: ["rm *"] });
    expect(policy.web.mode).toBe("deny");
    expect(policy.computer.mode).toBe("allow");
    expect(buildApprovalPolicy(g.approvalPolicy, "custom", "ask").shell.allowlist).toEqual(["global"]);
    expect(buildApprovalPolicy(g.approvalPolicy, "review", "ask", mine).shell).toMatchObject({ mode: "review", allowlist: ["global"] });
  });
  it("sanitizes untrusted rules: bad modes fall back, patterns are trimmed and de-duplicated", () => {
    const patch = sanitizePatch({ agentRules: { shell: { mode: "bogus", allowlist: [" a ", "a", 5, ""], denylist: "x" }, edits: { mode: "deny" } } });
    expect(patch.agentRules!.shell).toEqual({ mode: "ask", allowlist: ["a"], denylist: [] });
    expect(patch.agentRules!.edits.mode).toBe("deny");
    expect(patch.agentRules!.mcp).toEqual({ mode: "ask", allowlist: [], denylist: [] });
    expect(sanitizePatch({ agentRules: "no" }).agentRules).toBeUndefined();
  });
  it("the view offers the session rules, the global rules and whether the session customised", () => {
    const g = globals({}, { ...DEFAULT_APPROVAL, shell: { mode: "review", allowlist: [], denylist: [] } });
    const plain = viewFor(resolve(startedConv({ startedAt: 1, agentApproval: "custom" }), {}, g), g, host, "c");
    expect(plain.agentRulesCustomised).toBe(false);
    expect(plain.agentRules.shell.mode).toBe("review");
    const own = viewFor(resolve(startedConv({ startedAt: 1, agentApproval: "custom", agentRules: mine }), {}, g), g, host, "c");
    expect(own.agentRulesCustomised).toBe(true);
    expect(own.agentRules.shell.mode).toBe("allow");
    expect(own.agentGlobalRules.shell.mode).toBe("review");
    expect(own.approvalPolicy.shell.allowlist).toEqual(["git status"]);
  });
});

describe("Custom computer rules per session", () => {
  const g = globals({ enabled: true });
  const custom = { ...customFromGlobal(g.computerUse), approval: "auto" as const, allowedApps: ["notepad"], maxActionsPerRun: 7 };
  custom.permissions = { ...custom.permissions, left_click: "ask", key: "deny" };
  it("saving in an unsent session writes the rules to the Settings computer config", () => {
    expect(edit(resolve(undefined, {}, g), { computerCustom: custom }, g)).toMatchObject({ ok: true, target: "settings", write: { computer: { custom } } });
  });
  it("saving in a started session changes only that session", () => {
    const r = edit(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "ask" } }), {}, g), { computerCustom: custom }, g, { startedAt: 1 });
    expect(r).toMatchObject({ ok: true, target: "session", composer: { computer: { enabled: true, approval: "custom", custom } } });
  });
  it("clamps and completes untrusted rules", () => {
    const p = sanitizePatch({ computerCustom: { approval: "full", maxActionsPerRun: 99999, permissions: { key: "deny", bogus: "allow" }, allowedApps: ["a", "a ", 3] } });
    expect(p.computerCustom).toMatchObject({ approval: "ask", maxActionsPerRun: 1000, allowedApps: ["a"] });
    expect(p.computerCustom!.permissions.key).toBe("deny");
    expect(p.computerCustom!.permissions.screenshot).toBe("allow");
    expect(sanitizePatch({ computerApproval: "custom" }).computerApproval).toBe("custom");
  });
  it("is refused when the desktop host is missing", () => {
    expect(edit(resolve(undefined, {}, g), { computerCustom: custom }, g, { host: false })).toMatchObject({ ok: false });
  });
  it("the view shows approval custom, the rules in force and the global ones", () => {
    const v = viewFor(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "custom", custom } }), {}, g), g, host, "c");
    expect(v.computer).toMatchObject({ approval: "custom", customised: true, effective: true });
    expect(v.computer.custom.allowedApps).toEqual(["notepad"]);
    expect(v.computer.globalCustom.allowedApps).toEqual([]);
    expect(v.approvalPolicy.computer.mode).toBe("allow");
    const seeded = viewFor(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "custom" } }), {}, g), g, host, "c");
    expect(seeded.computer.customised).toBe(false);
    expect(seeded.computer.custom).toEqual(seeded.computer.globalCustom);
  });
  it("a started session does not follow later changes of the defaults", () => {
    const defaults: SessionDefaults = { computer: { enabled: true, approval: "auto" } };
    const started = resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "ask" } }), defaults, g);
    expect(started.computer?.approval).toBe("ask");
  });
  it("materialize keeps the custom rules and the persona without sharing references", () => {
    const r = resolve(startedConv({ startedAt: 3, personaId: "p", agentApproval: "custom", computer: { enabled: true, approval: "custom", custom } }), {}, g);
    const m = materialize(r, g, 3);
    expect(m).toMatchObject({ personaId: "p", computer: { approval: "custom", custom } });
    m.computer!.custom!.allowedApps.push("x");
    expect(custom.allowedApps).toEqual(["notepad"]);
  });
});

describe("review fixes", () => {
  const rules = (): any => { const r: any = {}; for (const k of ["shell", "edits", "delete", "mcp", "web", "outside"]) r[k] = { mode: "allow", allowlist: ["*"], denylist: [] }; return r; };
  const customCu = { approval: "auto", permissions: {} } as any;

  it("a started session on Custom without rules of its own has no rules of its own, and a new chat has none either (the Settings rules are the rules)", () => {
    const conv = startedConv({ startedAt: 1, agentApproval: "custom", computer: { enabled: true, approval: "custom" } });
    const r = resolve(conv);
    expect(r.agentRules).toBeUndefined();
    expect(r.computer?.custom).toBeUndefined();
    expect(resolve(undefined).agentRules).toBeUndefined();
  });

  it("saving the rules unchanged (follow global) clears the session's own rules", () => {
    const own = startedConv({ startedAt: 1, agentApproval: "custom", agentRules: rules(), computer: { enabled: true, approval: "custom", custom: customFromGlobal(DEFAULT_COMPUTER_USE) } });
    const r = edit(resolve(own), { agentApproval: "custom", agentRulesFollowGlobal: true, computerApproval: "custom", computerCustomFollowGlobal: true }, globals(), { startedAt: 1 });
    expect(r).toMatchObject({ ok: true, target: "session", composer: { agentApproval: "custom", computer: { approval: "custom" } } });
    if (r.ok && r.target === "session") { expect(r.composer.agentRules).toBeUndefined(); expect(r.composer.computer?.custom).toBeUndefined(); }
    const d = edit(resolve(undefined), { agentApproval: "custom", agentRulesFollowGlobal: true });
    expect(d).toMatchObject({ ok: true, target: "settings", write: { restoreCustomModes: true } });
    if (d.ok && d.target === "settings") expect(d.write.agentRules).toBeUndefined();
  });
});
