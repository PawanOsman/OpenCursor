/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { createWorkspaceSwitcher, type WorkspaceSwitchDeps } from "./workspaceSwitch";

function harness(overrides: Partial<WorkspaceSwitchDeps> = {}) {
  const calls: string[] = [];
  const state: { workspace?: string; branch?: string; stored?: string | null } = { workspace: "/a" };
  const deps: WorkspaceSwitchDeps = {
    current: () => state.workspace,
    resolve: async target => { calls.push(`resolve:${target}`); if (target.includes("missing")) throw new Error("[NOT_FOUND] gone"); return target; },
    cancelWork: () => calls.push("cancel"),
    bind: next => { calls.push(`bind:${next ?? "none"}`); state.workspace = next; },
    useFolder: async next => { calls.push(`use:${next ?? "none"}`); },
    activate: async (next, options) => { calls.push(`activate:${next ?? "none"}:${JSON.stringify(options)}`); },
    rebind: async next => { calls.push(`rebind:${next ?? "none"}`); },
    detectBranch: async next => next ? `branch-${next.slice(1)}` : undefined,
    setBranch: value => { state.branch = value; calls.push(`branch:${value ?? "none"}`); },
    persist: async next => { calls.push(`persist:${next ?? "none"}`); state.stored = next ?? null; },
    publish: () => calls.push("publish"),
    warn: () => {},
    ...overrides,
  };
  return { deps, calls, state, switcher: createWorkspaceSwitcher(deps) };
}

describe("workspace switch", () => {
  it("runs the steps in order and reports the new folder", async () => {
    const { switcher, calls, state } = harness();
    const result = await switcher.switchTo("/b", { selectConversationId: "c1" });
    expect(result).toEqual({ workspace: "/b", changed: true });
    // The switch itself ends after publishing; services and the branch follow.
    await switcher.settled();
    expect(calls).toEqual(["resolve:/b", "cancel", "bind:/b", "use:/b", 'activate:/b:{"selectConversationId":"c1"}', "persist:/b", "publish", "rebind:/b", "branch:branch-b", "publish"]);
    expect(state.workspace).toBe("/b"); expect(state.stored).toBe("/b");
  });
  it("switches to no folder and persists null", async () => {
    const { switcher, calls, state } = harness();
    expect(await switcher.switchTo(null)).toEqual({ workspace: undefined, changed: true });
    await switcher.settled();
    expect(calls).toContain("bind:none"); expect(calls).toContain("persist:none"); expect(state.branch).toBeUndefined(); expect(state.stored).toBeNull();
  });
  it("leaves state untouched when the folder cannot be resolved", async () => {
    const { switcher, calls, state } = harness();
    await expect(switcher.switchTo("/missing")).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual(["resolve:/missing"]); expect(state.workspace).toBe("/a");
  });
  it("closing the folder asks for a fresh chat, also when no folder is already open", async () => {
    const { CLOSE_FOLDER_SWITCH } = await import("./noFolder");
    expect(CLOSE_FOLDER_SWITCH).toEqual({ newChat: true });
    const away = harness();
    await away.switcher.switchTo(null, CLOSE_FOLDER_SWITCH);
    expect(away.calls).toContain('activate:none:{"newChat":true}');
    const already = harness();
    already.state.workspace = undefined;
    expect(await already.switcher.switchTo(null, CLOSE_FOLDER_SWITCH)).toEqual({ workspace: undefined, changed: false });
    expect(already.calls).toEqual(['activate:none:{"newChat":true}']);
  });

  it("same folder: not changed, no rebind, but a requested session is still activated", async () => {
    const { switcher, calls } = harness();
    expect(await switcher.switchTo("/a")).toEqual({ workspace: "/a", changed: false });
    expect(calls).toEqual(["resolve:/a"]);
    calls.length = 0;
    expect(await switcher.switchTo("/a", { newChat: true })).toEqual({ workspace: "/a", changed: false });
    expect(calls).toEqual(["resolve:/a", 'activate:/a:{"newChat":true}']);
  });
  it("switching to no folder while already in none is a no-op", async () => {
    const { switcher, calls } = harness({ current: () => undefined });
    expect(await switcher.switchTo(null)).toEqual({ workspace: undefined, changed: false });
    expect(calls).toEqual([]);
  });
  it("rolls back to the previous folder when activation fails, and persists nothing", async () => {
    const activations: string[] = [];
    let failOnce = true;
    const { switcher, calls, state } = harness({
      activate: async next => { activations.push(`${next}`); if (failOnce && next === "/b") { failOnce = false; throw new Error("boom"); } },
    });
    await expect(switcher.switchTo("/b")).rejects.toThrow("boom");
    expect(state.workspace).toBe("/a");
    expect(activations).toEqual(["/b", "/a"]);
    expect(calls).not.toContain("persist:/b"); expect(calls).not.toContain("publish");
    expect(state.branch).toBe("branch-a");
  });
  it("a persistence failure does not fail the switch", async () => {
    const { switcher, calls } = harness({ persist: async () => { throw new Error("disk full"); } });
    expect(await switcher.switchTo("/b")).toEqual({ workspace: "/b", changed: true });
    expect(calls).toContain("publish");
  });
  it("serializes calls and lets the last queued request win", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let first = true;
    const activations: string[] = [];
    const { switcher } = harness({ activate: async next => { activations.push(`${next}`); if (first) { first = false; await gate; } } });
    const one = switcher.switchTo("/b");
    const two = switcher.switchTo("/c");
    const three = switcher.switchTo("/d");
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(activations).toEqual(["/b"]);
    release();
    const [r1, r2, r3] = await Promise.all([one, two, three]);
    expect(r1).toEqual({ workspace: "/b", changed: true });
    expect(r2).toEqual({ workspace: "/d", changed: true }); expect(r3).toEqual(r2);
    expect(activations).toEqual(["/b", "/d"]);
  });
  it("does not wait for slow services before the switch is done", async () => {
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const { switcher, calls } = harness({ rebind: async () => { await slow; } });
    expect(await switcher.switchTo("/b")).toEqual({ workspace: "/b", changed: true });
    expect(calls).toContain("publish");
    expect(calls).not.toContain("branch:branch-b");
    release();
    await switcher.settled();
    expect(calls).toContain("branch:branch-b");
  });
  it("a failing service rebind does not undo the switch", async () => {
    const { switcher, state } = harness({ rebind: async () => { throw new Error("mcp down"); } });
    expect(await switcher.switchTo("/b")).toEqual({ workspace: "/b", changed: true });
    await switcher.settled();
    expect(state.workspace).toBe("/b"); expect(state.branch).toBe("branch-b");
  });
  it("keeps serving requests after a failure", async () => {
    const { switcher } = harness();
    await expect(switcher.switchTo("/missing")).rejects.toThrow();
    expect(await switcher.switchTo("/b")).toEqual({ workspace: "/b", changed: true });
  });
});
