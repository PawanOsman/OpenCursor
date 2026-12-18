/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { createPromptHost, PROMPT_CHANNELS, routePrompts } from "./promptHost";

function make(available = true) {
  const sent: { channel: string; payload: any }[] = [];
  const state = { available };
  const host = createPromptHost({ send: (channel, payload) => { sent.push({ channel, payload }); }, available: () => state.available });
  return { host, sent, state };
}
const questions = (sent: { channel: string; payload: any }[]) => sent.filter(item => item.channel === PROMPT_CHANNELS.question).map(item => item.payload);

describe("main-window prompt host", () => {
  it("holds a question until the window announces its prompt host, then sends it", async () => {
    const { host, sent } = make();
    const answer = host.prompt({ kind: "input", prompt: "Name" });
    expect(sent).toEqual([]);
    expect(host.isReady()).toBe(false);
    host.ready();
    expect(host.isReady()).toBe(true);
    const [question] = questions(sent);
    expect(question).toMatchObject({ kind: "input", prompt: "Name" });
    host.receive(question.id, "rule-1");
    expect(await answer).toBe("rule-1");
    expect(host.pendingCount()).toBe(0);
  });

  it("resends what is still waiting when the window reloads and announces itself again", async () => {
    const { host, sent } = make();
    host.ready();
    const answer = host.prompt({ kind: "confirm", level: "warning", message: "Sure?", buttons: ["Yes"] });
    host.reset();
    expect(host.isReady()).toBe(false);
    host.ready();
    const asked = questions(sent);
    expect(asked).toHaveLength(2);
    expect(asked[1].id).toBe(asked[0].id);
    host.receive(asked[1].id, "Yes");
    expect(await answer).toBe("Yes");
  });

  it("treats an answer that does not fit the question as a dismissal", async () => {
    const { host, sent } = make();
    host.ready();
    const pick = host.prompt({ kind: "pick", items: [{ label: "a" }, { label: "b" }] });
    host.receive(questions(sent)[0].id, [5]);
    expect(await pick).toBeUndefined();
    const confirm = host.prompt({ kind: "confirm", level: "info", message: "x", buttons: ["OK"] });
    host.receive(questions(sent)[1].id, "Something else");
    expect(await confirm).toBeUndefined();
    const multi = host.prompt({ kind: "pick", many: true, items: [{ label: "a" }, { label: "b" }] });
    host.receive(questions(sent)[2].id, [1, 0, 1, "x"]);
    expect(await multi).toEqual([1, 0]);
  });

  it("does not let a remote browser answer a security question, only ordinary ones", async () => {
    const { host, sent } = make();
    host.ready();
    const secure = host.prompt({ kind: "confirm", level: "warning", message: "Run these hooks?", buttons: ["Allow and run"] }, { mainWindow: true });
    host.receive(questions(sent)[0].id, "Allow and run", true);
    expect(await secure).toBeUndefined();
    expect(host.pendingCount()).toBe(0);
    const fromDesktop = host.prompt({ kind: "confirm", level: "warning", message: "Run these hooks?", buttons: ["Allow and run"] }, { mainWindow: true });
    host.receive(questions(sent)[1].id, "Allow and run");
    expect(await fromDesktop).toBe("Allow and run");
    const ordinary = host.prompt({ kind: "confirm", level: "info", message: "Open example.com?", buttons: ["Allow", "Block"] });
    host.receive(questions(sent)[2].id, "Allow", true);
    expect(await ordinary).toBe("Allow");
  });

  it("ignores answers with unknown or non-string ids", () => {
    const { host } = make();
    host.ready();
    void host.prompt({ kind: "input" });
    host.receive("nope", "x"); host.receive(undefined, "x"); host.receive({}, "x");
    expect(host.pendingCount()).toBe(1);
  });

  it("answers a viewer with nothing and bounds its text", async () => {
    const { host, sent } = make();
    host.ready();
    const view = host.prompt({ kind: "view", title: "big.txt", text: "x".repeat(1_200_000) });
    const [question] = questions(sent);
    expect(question.text.length).toBe(1_000_000);
    expect(question.truncated).toBe(true);
    host.receive(question.id, "anything");
    expect(await view).toBeUndefined();
  });

  it("dismisses questions on cancel and tells the window", async () => {
    const { host, sent } = make();
    host.ready();
    const first = host.prompt({ kind: "input" });
    const second = host.prompt({ kind: "input" });
    host.cancel(questions(sent)[0].id);
    expect(await first).toBeUndefined();
    host.cancel();
    expect(await second).toBeUndefined();
    expect(sent.filter(item => item.channel === PROMPT_CHANNELS.cancel)).toHaveLength(2);
    expect(host.pendingCount()).toBe(0);
  });

  it("answers dismissed at once when there is no window, and when too many are waiting", async () => {
    const gone = make(false);
    expect(gone.host.canPrompt()).toBe(false);
    expect(await gone.host.prompt({ kind: "input" })).toBeUndefined();
    const busy = make();
    for (let index = 0; index < 24; index++) void busy.host.prompt({ kind: "input" });
    expect(await busy.host.prompt({ kind: "input" })).toBeUndefined();
    expect(busy.host.pendingCount()).toBe(24);
  });

  it("routes the viewer to the main window and other questions to Settings while it is open", async () => {
    const { host } = make();
    host.ready();
    const settingsAsked: string[] = [];
    let open = true;
    const routed = routePrompts({ canPrompt: () => open, prompt: async (request: any) => { settingsAsked.push(request.kind); return "from-settings"; } }, host);
    expect(await routed.prompt({ kind: "input" })).toBe("from-settings");
    void routed.prompt({ kind: "view", title: "a", text: "b" });
    expect(host.pendingCount()).toBe(1);
    open = false;
    void routed.prompt({ kind: "input" });
    expect(settingsAsked).toEqual(["input"]);
    expect(host.pendingCount()).toBe(2);
    expect(routed.canPrompt()).toBe(true);
  });
});

describe("main-window prompt host: priority, abort and caps", () => {
  it("sends a priority question flagged, keeps it when the queue is full, and aborting withdraws it", async () => {
    const { host, sent } = make();
    host.ready();
    for (let index = 0; index < 24; index += 1) void host.prompt({ kind: "input", prompt: "Q" + index });
    expect(await host.prompt({ kind: "input", prompt: "refused" })).toBeUndefined();
    const abort = new AbortController();
    const quit = host.prompt({ kind: "confirm", level: "warning", message: "Quit?", buttons: ["Stop and close"] }, { priority: true, signal: abort.signal });
    expect(host.pendingCount()).toBe(25);
    expect(questions(sent).at(-1)).toMatchObject({ message: "Quit?", priority: true });
    abort.abort();
    expect(await quit).toBeUndefined();
    expect(host.pendingCount()).toBe(24);
    expect(sent.at(-1)).toMatchObject({ channel: PROMPT_CHANNELS.cancel });
  });

  it("does not ask when the signal is already aborted", async () => {
    const { host } = make();
    const abort = new AbortController();
    abort.abort();
    expect(await host.prompt({ kind: "input" }, { signal: abort.signal })).toBeUndefined();
    expect(host.pendingCount()).toBe(0);
  });

  it("holds only a few text viewers at once", async () => {
    const { host } = make();
    for (let index = 0; index < 3; index += 1) void host.prompt({ kind: "view", title: "f", text: "x" });
    expect(await host.prompt({ kind: "view", title: "f", text: "x" })).toBeUndefined();
    expect(host.pendingCount()).toBe(3);
    void host.prompt({ kind: "input" });
    expect(host.pendingCount()).toBe(4);
  });

  it("asks the Settings dialog only for what the settings page caused; everything else goes to the main window", async () => {
    const { host } = make();
    let caused = false;
    const settingsAsked: string[] = [];
    const routed = routePrompts({ canPrompt: () => true, causedBySettings: () => caused, prompt: async (request: any) => { settingsAsked.push(request.kind); return "from-settings"; } }, host);
    void routed.prompt({ kind: "confirm", level: "info", message: "from the chat", buttons: [] });
    expect(settingsAsked).toEqual([]);
    expect(host.pendingCount()).toBe(1);
    caused = true;
    expect(await routed.prompt({ kind: "input" })).toBe("from-settings");
    expect(settingsAsked).toEqual(["input"]);
  });
});
