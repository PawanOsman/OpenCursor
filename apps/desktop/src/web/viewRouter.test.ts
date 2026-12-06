/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { InactiveViewError, TAKEOVER_CHANNEL, VIEW_CHANNEL, VIEW_STATE_CHANNEL, ViewRouter, remoteViewOf, type IpcMainLike } from "./viewRouter";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
function fakeIpc() {
  const handles = new Map<string, Handler>();
  const listeners = new Map<string, Handler[]>();
  const ipc: IpcMainLike = {
    handle: (channel, listener) => { handles.set(channel, listener); },
    on: (channel, listener) => { listeners.set(channel, [...(listeners.get(channel) ?? []), listener]); },
  };
  return { ipc, handles, listeners };
}

function setup() {
  const onSwitch = vi.fn();
  const router = new ViewRouter({ remoteEvent: () => ({ sender: "desktop-contents" }), onSwitch, graceMs: 50 });
  const { ipc, handles, listeners } = fakeIpc();
  router.install(ipc);
  const localPushes: [string, unknown[]][] = [];
  const contents = { send: (channel: string, ...args: unknown[]) => { localPushes.push([channel, args]); } };
  router.attachDesktop(contents);
  return { router, ipc, handles, listeners, contents, localPushes, onSwitch };
}

describe("ViewRouter", () => {
  it("serves the desktop window until a browser connects, then only the browser", async () => {
    const { router, ipc, handles } = setup();
    const seen: unknown[] = [];
    ipc.handle("desktop:ping", (event, value) => { seen.push(remoteViewOf(event) ?? "desktop"); return `pong ${value}`; });
    expect(await handles.get("desktop:ping")!({}, 1)).toBe("pong 1");

    const pushes: [string, unknown[]][] = [];
    const id = router.addRemote({ id: "1", label: "Chrome on Windows", push: (channel, args) => pushes.push([channel, args]) });
    expect(router.activeView()).toBe(id);
    expect(await router.invoke(id, "desktop:ping", [2])).toBe("pong 2");
    // The desktop window is now refused.
    expect(() => handles.get("desktop:ping")!({}, 3)).toThrow(InactiveViewError);
    expect(seen).toEqual(["desktop", id]);
    expect(pushes.some(([channel, args]) => channel === VIEW_CHANNEL && (args[0] as { active: boolean }).active)).toBe(true);
  });

  it("delivers pushes to the view in use only", () => {
    const { router, contents, localPushes } = setup();
    contents.send("desktop:x", 1);
    const pushes: [string, unknown[]][] = [];
    router.addRemote({ id: "1", label: "b", push: (channel, args) => pushes.push([channel, args]) });
    localPushes.length = 0;
    contents.send("desktop:x", 2);
    expect(localPushes).toEqual([]);
    expect(pushes).toContainEqual(["desktop:x", [2]]);
  });

  it("drops fire-and-forget messages from a view not in use", () => {
    const { router, ipc, listeners } = setup();
    const got: unknown[] = [];
    ipc.on("desktop:note", (_event, value) => { got.push(value); });
    const id = router.addRemote({ id: "1", label: "b", push: () => undefined });
    listeners.get("desktop:note")![0]({}, "from desktop");
    router.post(id, "desktop:note", ["from browser"]);
    expect(got).toEqual(["from browser"]);
  });

  it("lets a view not in use read state and take over", async () => {
    const { router, ipc, handles, onSwitch } = setup();
    ipc.handle(VIEW_STATE_CHANNEL, event => router.stateFor(router.viewOf(event)));
    ipc.handle(TAKEOVER_CHANNEL, () => router.activate("desktop"));
    const id = router.addRemote({ id: "1", label: "Safari on iPhone", push: () => undefined });
    expect(await handles.get(VIEW_STATE_CHANNEL)!({})).toEqual({ active: false, activeKind: "browser", activeLabel: "Safari on iPhone" });
    await handles.get(TAKEOVER_CHANNEL)!({});
    expect(router.activeView()).toBe("desktop");
    expect(onSwitch).toHaveBeenLastCalledWith("desktop", id);
    await router.invoke(id, TAKEOVER_CHANNEL, []);
    expect(router.activeView()).toBe(id);
  });

  it("hands the app back to the desktop window after the browser stays away", async () => {
    const { router } = setup();
    const id = router.addRemote({ id: "1", label: "b", push: () => undefined });
    router.removeRemote(id);
    expect(router.activeView()).toBe(id);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(router.activeView()).toBe("desktop");
  });

  it("keeps a reconnected browser in use", async () => {
    const { router } = setup();
    const first = router.addRemote({ id: "1", label: "b", push: () => undefined });
    router.removeRemote(first);
    const second = router.addRemote({ id: "2", label: "b", push: () => undefined });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(router.activeView()).toBe(second);
  });

  it("drops every browser at once", () => {
    const { router } = setup();
    router.addRemote({ id: "1", label: "b", push: () => undefined });
    router.dropAllRemotes();
    expect(router.activeView()).toBe("desktop");
    expect(router.browserActive()).toBe(false);
  });

  it("refuses unknown channels from a browser", async () => {
    const { router } = setup();
    const id = router.addRemote({ id: "1", label: "b", push: () => undefined });
    await expect(router.invoke(id, "desktop:nope", [])).rejects.toThrow(/Unknown desktop channel/);
  });
});
