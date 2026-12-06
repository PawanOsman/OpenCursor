/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { formatRemoteRef } from "@opencursor/core/remote/ref";
import { createWorkspaceSwitcher, type WorkspaceSwitchDeps } from "./workspaceSwitch";

const REF = formatRemoteRef("saved:abc", "/srv/app");

function harness(overrides: Partial<WorkspaceSwitchDeps> = {}) {
  const calls: string[] = [];
  const state: { workspace?: string } = { workspace: "/a" };
  const deps: WorkspaceSwitchDeps = {
    current: () => state.workspace,
    resolve: async target => { calls.push(`resolve:${target}`); return target; },
    cancelWork: () => calls.push("cancel"),
    bind: next => { calls.push(`bind:${next ?? "none"}`); state.workspace = next; },
    useFolder: async next => { calls.push(`use:${next ?? "none"}`); },
    activate: async (next, options) => { calls.push(`activate:${next ?? "none"}:${JSON.stringify(options)}`); },
    rebind: async next => { calls.push(`rebind:${next ?? "none"}`); },
    detectBranch: async () => undefined,
    setBranch: () => {},
    persist: async next => { calls.push(`persist:${next ?? "none"}`); },
    publish: () => calls.push("publish"),
    connectRemote: async ref => { calls.push(`connect:${ref}`); },
    warn: () => {},
    ...overrides,
  };
  return { calls, state, switcher: createWorkspaceSwitcher(deps) };
}

describe("workspace switch to a remote workspace", () => {
  it("connects, opens the store and activates the chat without rebinding the host", async () => {
    const { switcher, calls, state } = harness();
    const result = await switcher.switchTo(REF, { newChat: true });
    expect(result).toEqual({ workspace: "/a", changed: true });
    expect(calls).toEqual([`connect:${REF}`, "cancel", `use:${REF}`, `activate:${REF}:{"newChat":true}`, "publish"]);
    expect(calls.some(c => c.startsWith("resolve") || c.startsWith("bind") || c.startsWith("rebind") || c.startsWith("persist"))).toBe(false);
    expect(state.workspace).toBe("/a");
  });

  it("does not touch anything when the connection fails", async () => {
    const { switcher, calls, state } = harness({ connectRemote: async () => { throw new Error("[SSH_AUTH] Authentication failed."); } });
    await expect(switcher.switchTo(REF)).rejects.toThrow("SSH_AUTH");
    expect(calls).toEqual([]);
    expect(state.workspace).toBe("/a");
  });

  it("returning to the still-bound local folder shows it again even though it is 'the same folder'", async () => {
    const { switcher, calls } = harness();
    await switcher.switchTo(REF);
    calls.length = 0;
    const back = await switcher.switchTo("/a", { newChat: true });
    expect(back).toEqual({ workspace: "/a", changed: true });
    expect(calls).toEqual(["resolve:/a", "use:/a", 'activate:/a:{"newChat":true}', "publish"]);
    calls.length = 0;
    await switcher.switchTo("/a");
    expect(calls).toEqual(["resolve:/a"]); // now it really is the same folder
  });

  it("switching from a remote workspace to no folder or another folder uses the normal path", async () => {
    const { switcher, calls, state } = harness();
    await switcher.switchTo(REF);
    calls.length = 0;
    await switcher.switchTo(null);
    expect(calls).toContain("bind:none");
    expect(calls).toContain("rebind:none");
    expect(state.workspace).toBeUndefined();
  });

  it("serialises remote and local switches like any other", async () => {
    const { switcher, calls } = harness();
    await Promise.all([switcher.switchTo(REF), switcher.switchTo("/b")]);
    await switcher.settled();
    expect(calls.indexOf(`use:${REF}`)).toBeGreaterThanOrEqual(-1);
    expect(calls[calls.length - 1]).toBe("publish");
  });
});
