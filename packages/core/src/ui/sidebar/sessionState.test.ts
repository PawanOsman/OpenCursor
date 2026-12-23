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
import { applyPatch, approvalPresetOf, buildApprovalPolicy, isEmptyUnstarted, isStarted, materialize, overlayModelOptions, resolveSession, sanitizePatch, viewFor, type SessionGlobals } from "./sessionState";
import { DEFAULT_APPROVAL, type ApprovalPolicy } from "../../agent/approvalPolicy";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "../../agent/computer/types";
import type { SessionComposerState, SessionDefaults, SessionSettingPatch } from "../../shared/sessionSettings";

const globals = (computer: Partial<ComputerUseConfig> = {}, policy: ApprovalPolicy = DEFAULT_APPROVAL): SessionGlobals => ({
  model: "api::global", approvalPolicy: structuredClone(policy), computerUse: { ...DEFAULT_COMPUTER_USE, ...computer }, activeTeamIds: ["t-global"], activePersonaId: "default", defaultMode: "agent",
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
const edit = (resolved: ReturnType<typeof resolve>, patch: SessionSettingPatch, g = globals(), opts: { reconfirm?: boolean; master?: boolean; host?: boolean; transient?: any; startedAt?: number } = {}) =>
  applyPatch({ resolved, globals: g, hostAvailable: opts.host ?? true, now: 1000, startedAt: opts.startedAt, transient: opts.transient }, patch, { reconfirm: opts.reconfirm ?? false, master: opts.master ?? g.computerUse.enabled });

describe("started / unstarted", () => {
  it("an empty record is unstarted, anything with content, a queue, a goal, a worktree or a stored start is started", () => {
    expect(isEmptyUnstarted(undefined)).toBe(true);
    expect(isEmptyUnstarted({ steps: [] })).toBe(true);
    expect(isEmptyUnstarted({ steps: [{} as any] })).toBe(false);
    expect(isEmptyUnstarted({ steps: [], queue: [{} as any] })).toBe(false);
    expect(isEmptyUnstarted({ steps: [], goal: {} as any })).toBe(false);
    expect(isEmptyUnstarted({ steps: [], workspaceRoot: "/w" })).toBe(false);
    expect(isEmptyUnstarted({ steps: [], composer: { startedAt: 5 } })).toBe(false);
    expect(isEmptyUnstarted({ steps: [] }, true)).toBe(false);
    expect(isStarted({ steps: [] })).toBe(false);
    expect(isStarted(undefined)).toBe(false);
  });
});

describe("resolveSession", () => {
  it("a new session shows the Settings values (the defaults for new chats)", () => {
    const seeded = resolve(undefined);
    expect(seeded).toMatchObject({ started: false, fromDefaults: true, legacy: false, model: "api::global", mode: "agent", agentApproval: "ask", teamIds: ["t-global"], modelOptions: {} });
    expect(seeded.computer).toEqual({ enabled: false, approval: "ask" });
    const withMaster = resolve(undefined, {}, globals({ enabled: true, approval: "auto" }));
    expect(withMaster.computer).toEqual({ enabled: true, approval: "auto" });
    const custom = resolve({ steps: [] }, { model: "api::m2", mode: "plan", agentApproval: "review", computer: { enabled: true, approval: "new-apps" }, teamIds: ["x"], modelOptions: { "api::m2": { effort: "high" } } });
    expect(custom).toMatchObject({ model: "api::m2", mode: "plan", agentApproval: "review", teamIds: ["x"], modelOptions: {} });
    expect(custom.computer).toEqual({ enabled: true, approval: "new-apps" });
  });
  it("seeds Full access from the global config only when it was acknowledged", () => {
    expect(resolve(undefined, {}, globals({ approval: "full", fullAccessAcknowledged: false })).computer?.approval).toBe("ask");
    expect(resolve(undefined, {}, globals({ approval: "full", fullAccessAcknowledged: true })).computer).toEqual({ enabled: false, approval: "full", fullConfirmed: true });
  });
  it("a started session with a stored composer ignores later changes of the defaults", () => {
    const composer: SessionComposerState = { startedAt: 1, model: "api::mine", mode: "ask", agentApproval: "ask", computer: { enabled: false, approval: "ask" }, teamIds: [] };
    const r = resolve(startedConv(composer), { model: "api::other", mode: "plan", agentApproval: "allow", computer: { enabled: true, approval: "auto" } });
    expect(r).toMatchObject({ started: true, legacy: false, fromDefaults: false, model: "api::mine", mode: "ask", agentApproval: "ask", teamIds: [] });
    expect(r.computer).toEqual({ enabled: false, approval: "ask" });
  });
  it("a partial stored composer (fork of an old session) falls back per field", () => {
    const r = resolve(startedConv({ startedAt: 1, model: "api::mine" }), { mode: "plan", computer: { enabled: true, approval: "auto" } });
    expect(r).toMatchObject({ model: "api::mine", mode: "plan" });
    expect(r.computer).toEqual({ enabled: true, approval: "auto" });
  });
  it("a stored model that is no longer available shows the default model, without rewriting anything", () => {
    const r = resolve(startedConv({ startedAt: 1, model: "api::gone" }), { model: "api::now" }, globals(), { modelValid: (id: string) => id !== "api::gone" });
    expect(r.model).toBe("api::now");
    expect(resolve(startedConv({ startedAt: 1, model: "api::gone" }), {}, globals()).model).toBe("api::gone");
  });
  it("names a missing model, runs a stand-in, and keeps the choice through an unrelated edit", () => {
    const offered = (id: string) => id === "api::first";
    const r = resolve(startedConv({ startedAt: 1, model: "api::gone" }), { model: "api::also-gone" }, globals(), { modelValid: offered, fallbackModel: () => "api::first" });
    expect(r).toMatchObject({ model: "api::first", modelUnavailable: "api::gone" });
    expect(materialize(r, globals(), 2).model).toBe("api::gone");
    const fresh = resolve(undefined, { model: "api::also-gone" }, globals(), { modelValid: offered, fallbackModel: () => "api::first" });
    expect(fresh).toMatchObject({ model: "api::first", modelUnavailable: "api::also-gone" });
    expect(resolve(undefined, { model: "api::first" }, globals(), { modelValid: offered }).modelUnavailable).toBeUndefined();
  });
  it("a legacy session (started, no stored state) follows the global settings and its last turn", () => {
    const turns = [{ role: "user", text: "a", model: "api::old", mode: "plan" }, { role: "assistant", blocks: [] }];
    const r = resolve(startedConv(undefined, turns), { model: "api::default", agentApproval: "allow", computer: { enabled: true, approval: "full", fullConfirmed: true } });
    expect(r).toMatchObject({ started: true, legacy: true, model: "api::old", mode: "plan", agentApproval: undefined, computer: undefined, teamIds: ["t-global"] });
    expect(resolve(startedConv(undefined, []), { model: "api::default" }).model).toBe("api::default");
  });
  it("Full access survives a restart only while its confirmation is honoured when Settings asks to reconfirm", () => {
    const conv = startedConv({ startedAt: 1, computer: { enabled: true, approval: "full", fullConfirmed: true } });
    expect(resolve(conv).computer?.approval).toBe("full");
    expect(resolve(conv, {}, globals(), { reconfirm: true }).computer?.approval).toBe("ask");
    expect(resolve(conv, {}, globals(), { reconfirm: true, confirmedThisRun: true }).computer?.approval).toBe("full");
  });
  it("in-memory Full access of the unsent session shows without being stored", () => {
    const r = resolve(undefined, {}, globals(), { transient: { computerApproval: "full", agentApproval: "allow" }, reconfirm: true });
    expect(r.computer).toMatchObject({ approval: "full", fullConfirmed: true });
    expect(r.agentApproval).toBe("allow");
  });
});

describe("applyPatch: where an edit goes", () => {
  it("an edit in an unsent session becomes a default (touched keys only), never a session record", () => {
    const r = edit(resolve(undefined), { model: "api::m2", agentApproval: "review", computerEnabled: true, computerApproval: "new-apps" }, globals({ enabled: true }));
    expect(r).toMatchObject({ ok: true, target: "settings", write: { model: "api::m2", approvalPreset: "review", computer: { enabled: true, approval: "new-apps" } } });
    if (r.ok && r.target === "settings") expect(Object.keys(r.write).sort()).toEqual(["approvalPreset", "computer", "model"]);
  });
  it("an edit in a started session writes the full resolved state plus the edit to that session only", () => {
    const composer: SessionComposerState = { startedAt: 7, model: "api::mine", mode: "agent", agentApproval: "ask", computer: { enabled: false, approval: "ask" }, teamIds: ["a"] };
    const r = edit(resolve(startedConv(composer), { model: "api::default" }), { model: "api::m3", computerEnabled: true }, globals({ enabled: true }), { startedAt: 7 });
    expect(r).toMatchObject({ ok: true, target: "session" });
    if (r.ok && r.target === "session") expect(r.composer).toEqual({ startedAt: 7, model: "api::m3", mode: "agent", personaId: "default", agentApproval: "ask", computer: { enabled: true, approval: "ask" }, teamIds: ["a"] });
  });
  it("the first edit of a legacy session materialises the whole resolved state and marks it started", () => {
    const g = globals({ enabled: true, approval: "auto" }, { ...DEFAULT_APPROVAL, shell: { mode: "allow", allowlist: [], denylist: [] } });
    const r = edit(resolve(startedConv(undefined, [{ role: "user", model: "api::old", mode: "debug" }]), {}, g), { mode: "agent" }, g);
    expect(r).toMatchObject({ ok: true, target: "session" });
    if (r.ok && r.target === "session") {
      expect(r.composer).toMatchObject({ startedAt: 1000, model: "api::old", mode: "agent", agentApproval: "custom", teamIds: ["t-global"] });
      expect(r.composer.computer).toEqual({ enabled: true, approval: "auto" });
    }
  });
  it("keeps the startedAt of a session that already has one", () => {
    const r = edit(resolve(startedConv({ startedAt: 42 })), { mode: "plan" }, globals(), { startedAt: 42 });
    if (r.ok && r.target === "session") expect(r.composer.startedAt).toBe(42); else throw new Error("expected a session write");
  });
  it("model option edits merge per model", () => {
    const r = edit(resolve(startedConv({ startedAt: 1, modelOptions: { m: { effort: "low", speed: "fast" } } })), { modelOptions: { modelId: "m", values: { effort: "high" } } });
    if (r.ok && r.target === "session") expect(r.composer.modelOptions).toEqual({ m: { effort: "high", speed: "fast" } }); else throw new Error("expected a session write");
  });
  it("drops unknown or invalid values", () => {
    expect(sanitizePatch({ model: 5, mode: "root", agentApproval: "yolo", computerApproval: "free", computerFullConfirmed: "yes", teamIds: [1, "t"], modelOptions: { modelId: 3 }, junk: true })).toEqual({ teamIds: ["t"] });
    expect(sanitizePatch(null)).toEqual({});
    expect(sanitizePatch({ modelOptions: { modelId: "m", values: { a: "1", b: 2 } } }).modelOptions).toEqual({ modelId: "m", values: { a: "1" } });
  });
});

describe("applyPatch: safety rules", () => {
  it("turning computer use on with the master off needs the confirmation flag and asks core to turn the master on", () => {
    const g = globals({ enabled: false });
    expect(edit(resolve(undefined), { computerEnabled: true }, g)).toMatchObject({ ok: false });
    expect(edit(resolve(undefined), { computerEnabled: true, computerMasterConfirmed: true }, g)).toMatchObject({ ok: true, masterEnable: true, write: { computer: { enabled: true } } });
    // With the master already on there is nothing to enable.
    const on = edit(resolve(undefined), { computerEnabled: true }, globals({ enabled: true }));
    expect(on).toMatchObject({ ok: true });
    if (on.ok) expect(on.masterEnable).toBeUndefined();
  });
  it("turning it off never touches the master switch", () => {
    const r = edit(resolve(undefined, { computer: { enabled: true } }, globals({ enabled: true })), { computerEnabled: false }, globals({ enabled: true }));
    expect(r).toMatchObject({ ok: true, write: { computer: { enabled: false } } });
    if (r.ok) expect(r.masterEnable).toBeUndefined();
    // Even with the master off, turning the chip off is fine.
    expect(edit(resolve(undefined), { computerEnabled: false }, globals({ enabled: false }))).toMatchObject({ ok: true });
  });
  it("cannot be enabled where there is no desktop host", () => {
    expect(edit(resolve(undefined), { computerEnabled: true, computerMasterConfirmed: true }, globals({ enabled: true }), { host: false })).toMatchObject({ ok: false });
  });
  it("computer Full access needs its confirmation and reaches the defaults only then", () => {
    expect(edit(resolve(undefined), { computerApproval: "full" })).toMatchObject({ ok: false });
    const ok = edit(resolve(undefined), { computerApproval: "full", computerFullConfirmed: true });
    expect(ok).toMatchObject({ ok: true, target: "settings", confirmedFull: true, write: { computer: { approval: "full", acknowledgeFull: true } } });
  });
  it("with 'reconfirm Full access' computer Full access is never stored as a default, it lasts for the unsent session in memory", () => {
    const r = edit(resolve(undefined), { computerEnabled: true, computerApproval: "full", computerFullConfirmed: true }, globals({ enabled: true }), { reconfirm: true });
    expect(r).toMatchObject({ ok: true, target: "settings", transient: { computerApproval: "full" }, write: { computer: { enabled: true } }, confirmedFull: true });
    if (r.ok && r.target === "settings") expect(r.write.computer?.approval).toBeUndefined();
    // Picking another mode afterwards drops the in-memory Full access.
    const back = edit(resolve(undefined, {}, globals(), { transient: { computerApproval: "full" }, reconfirm: true }), { computerApproval: "ask" }, globals(), { reconfirm: true, transient: { computerApproval: "full" } });
    if (back.ok && back.target === "settings") expect(back.transient?.computerApproval).toBeUndefined(); else throw new Error("expected defaults");
  });
  it("a session that is already on confirmed Full access can come back to it without a second dialog, unless Settings asks to reconfirm", () => {
    const conv = startedConv({ startedAt: 1, computer: { enabled: true, approval: "ask", fullConfirmed: undefined } });
    expect(edit(resolve(conv), { computerApproval: "full" })).toMatchObject({ ok: false });
    const confirmedSession = startedConv({ startedAt: 1, computer: { enabled: true, approval: "full", fullConfirmed: true } });
    expect(edit(resolve(confirmedSession), { computerApproval: "full" })).toMatchObject({ ok: true });
  });
  it("leaving Full access forgets the confirmation, so the next switch asks again", () => {
    const r = edit(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "full", fullConfirmed: true } })), { computerApproval: "ask" });
    if (r.ok && r.target === "session") expect(r.composer.computer).toEqual({ enabled: true, approval: "ask" }); else throw new Error("expected a session write");
  });
  it("agent Full access chosen in an unsent session is never written to the defaults", () => {
    const r = edit(resolve(undefined), { agentApproval: "allow" });
    expect(r).toMatchObject({ ok: true, transient: { agentApproval: "allow" } });
    if (r.ok && r.target === "settings") expect(r.write.approvalPreset).toBeUndefined();
  });
  it("agent Full access from a started session is session-only", () => {
    const r = edit(resolve(startedConv({ startedAt: 1, agentApproval: "ask" })), { agentApproval: "allow" });
    expect(r).toMatchObject({ ok: true, target: "session" });
    if (r.ok && r.target === "session") expect(r.composer.agentApproval).toBe("allow");
  });
});

describe("approval policy of a session", () => {
  const base = (): ApprovalPolicy => {
    const p = structuredClone(DEFAULT_APPROVAL);
    p.shell = { mode: "ask", allowlist: ["git status"], denylist: ["git push"] };
    return p;
  };
  it("a preset sets every non-computer mode and leaves allow/deny patterns untouched", () => {
    const p = buildApprovalPolicy(base(), "allow", "ask");
    for (const key of ["shell", "edits", "delete", "mcp", "web", "outside"] as const) expect(p[key].mode).toBe("allow");
    expect(p.shell.allowlist).toEqual(["git status"]);
    expect(p.shell.denylist).toEqual(["git push"]);
    expect(approvalPresetOf(p)).toBe("custom");
  });
  it("custom and undefined follow the global per-action modes", () => {
    const b = base();
    b.web.mode = "review";
    expect(buildApprovalPolicy(b, "custom", "ask").web.mode).toBe("review");
    expect(buildApprovalPolicy(b, undefined, "ask").web.mode).toBe("review");
  });
  it("the computer rule follows only the computer approval, never the agent preset", () => {
    expect(buildApprovalPolicy(base(), "allow", "ask").computer).toEqual({ mode: "ask", allowlist: [], denylist: [] });
    expect(buildApprovalPolicy(base(), "ask", "new-apps").computer.mode).toBe("allow");
    expect(buildApprovalPolicy(base(), "ask", "auto").computer.mode).toBe("allow");
    expect(buildApprovalPolicy({ ...base(), computer: { mode: "deny", allowlist: [], denylist: ["*"] } }, undefined, "ask").computer).toEqual({ mode: "ask", allowlist: [], denylist: [] });
  });
  it("derives the preset of a uniform policy", () => {
    expect(approvalPresetOf(structuredClone(DEFAULT_APPROVAL))).toBe("ask");
    expect(approvalPresetOf(buildApprovalPolicy(DEFAULT_APPROVAL, "review", "ask"))).toBe("review");
  });
});

describe("viewFor", () => {
  const host = { available: true };
  it("reports intent, master, availability and the effective state", () => {
    const g = globals({ enabled: true, approval: "ask" });
    const gd = withDefaults(g, { computer: { enabled: true, approval: "auto" } });
    const v = viewFor(resolve(undefined, { computer: { enabled: true, approval: "auto" } }, g), gd, host, undefined);
    expect(v).toMatchObject({ convId: undefined, started: false, fromDefaults: true, computer: { available: true, masterEnabled: true, enabled: true, effective: true, approval: "auto" } });
    expect(v.approvalPolicy.computer.mode).toBe("allow");
  });
  it("intent on but the master off is blocked (not effective), and an unavailable host is explained", () => {
    const g = globals({ enabled: false });
    const v = viewFor(resolve(undefined, { computer: { enabled: true } }, g), withDefaults(g, { computer: { enabled: true } }), host, undefined);
    expect(v.computer).toMatchObject({ enabled: true, masterEnabled: false, effective: false });
    const vs = viewFor(resolve(undefined, { computer: { enabled: true } }, globals({ enabled: true })), withDefaults(globals({ enabled: true }), { computer: { enabled: true } }), { available: false, reason: "not-desktop" }, undefined);
    expect(vs.computer).toMatchObject({ available: false, reason: "not-desktop", effective: false });
  });
  it("a legacy session shows the master switch as its intent", () => {
    const g = globals({ enabled: true });
    expect(viewFor(resolve(startedConv(), {}, g), g, host, "c1").computer).toMatchObject({ enabled: true, effective: true });
    expect(viewFor(resolve(startedConv(), {}, globals({ enabled: false })), globals({ enabled: false }), host, "c1").computer).toMatchObject({ enabled: false });
  });
  it("Full access is shown only when it is honoured", () => {
    const g = globals({ enabled: true });
    const v = viewFor(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "full", fullConfirmed: true } }), {}, g), g, host, "c1");
    expect(v.computer).toMatchObject({ approval: "full", fullConfirmed: true });
    expect(viewFor(resolve(startedConv({ startedAt: 1, computer: { enabled: true, approval: "full" } }), {}, g), g, host, "c1").computer.approval).toBe("ask");
  });
});

describe("ultracode", () => {
  it("is off by default, in unsent, started and legacy sessions", () => {
    expect(resolve(undefined).ultracode).toBe(false);
    expect(resolve(startedConv({ model: "m", mode: "agent" })).ultracode).toBe(false);
    expect(resolve(startedConv(undefined)).ultracode).toBe(false);
    expect(viewFor(resolve(undefined), globals(), { available: true }, undefined).ultracode).toBe(false);
  });
  it("sanitizePatch accepts only a boolean", () => {
    expect(sanitizePatch({ ultracodeEnabled: true })).toEqual({ ultracodeEnabled: true });
    expect(sanitizePatch({ ultracodeEnabled: "yes" })).toEqual({});
  });
  it("in an unsent session it goes to the transient, never to the new-chat defaults", () => {
    const r = edit(resolve(undefined), { ultracodeEnabled: true });
    expect(r).toMatchObject({ ok: true, target: "settings", write: {}, transient: { ultracode: true } });
    const shown = resolve(undefined, {}, globals(), { transient: { ultracode: true } });
    expect(shown.ultracode).toBe(true);
    expect(viewFor(shown, globals(), { available: true }, undefined).ultracode).toBe(true);
    const off = edit(shown, { ultracodeEnabled: false }, globals(), { transient: { ultracode: true } });
    expect(off).toMatchObject({ ok: true, target: "settings", write: {} });
    expect((off as any).transient.ultracode).toBeUndefined();
  });
  it("in a started session it is written to the session's composer and can be turned off", () => {
    const started = resolve(startedConv({ model: "api::m", mode: "agent", startedAt: 5 }));
    const on = edit(started, { ultracodeEnabled: true });
    expect(on).toMatchObject({ ok: true, target: "session", composer: { ultracode: true } });
    const again = resolve(startedConv((on as any).composer));
    expect(again.ultracode).toBe(true);
    const off = edit(again, { ultracodeEnabled: false });
    expect((off as any).composer.ultracode).toBeUndefined();
  });
  it("the first message carries the transient value into the materialised composer", () => {
    const unsent = resolve({ steps: [] }, {}, globals(), { transient: { ultracode: true }, forceUnstarted: true });
    expect(unsent.ultracode).toBe(true);
    expect(materialize(unsent, globals(), 7).ultracode).toBe(true);
    expect(materialize(resolve(undefined), globals(), 7).ultracode).toBeUndefined();
  });
});

describe("misc", () => {
  it("materialize copies every field and does not share references", () => {
    const r = resolve(startedConv({ startedAt: 3, teamIds: ["a"], modelOptions: { m: { e: "1" } } }));
    const m = materialize(r, globals(), 3);
    m.teamIds!.push("b");
    expect(r.teamIds).toEqual(["a"]);
    expect(m.startedAt).toBe(3);
  });
  it("overlayModelOptions only applies known keys with allowed values", () => {
    const options = [
      { key: "effort", label: "E", type: "select" as const, values: ["low", "high"], value: "low" },
      { key: "fast", label: "F", type: "toggle" as const, value: "false" },
    ];
    expect(overlayModelOptions(options, { effort: "high", fast: "true", unknown: "x" }).map((o) => o.value)).toEqual(["high", "true"]);
    expect(overlayModelOptions(options, { effort: "ultra", fast: "maybe" }).map((o) => o.value)).toEqual(["low", "false"]);
    expect(overlayModelOptions(options, undefined)).toBe(options);
    expect(options[0].value).toBe("low");
  });
  it("overlayModelOptions accepts a custom context budget only inside the option's range", () => {
    const context = { key: "max_context", label: "Context budget", type: "select" as const, values: ["128k", "200k"], value: "128k" };
    const pick = (value: string, custom?: { min: number; max?: number }) => overlayModelOptions([{ ...context, custom }], { max_context: value })[0].value;
    expect(pick("262144", { min: 4096 })).toBe("262144");
    expect(pick("150000", { min: 4096, max: 200_000 })).toBe("150000");
    expect(pick("262144", { min: 4096, max: 200_000 })).toBe("128k");
    expect(pick("32", { min: 4096 })).toBe("128k");
    expect(pick("banana", { min: 4096 })).toBe("128k");
    expect(pick("150000")).toBe("128k");
  });
});
