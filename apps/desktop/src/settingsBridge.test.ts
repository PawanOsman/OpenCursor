/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { createSettingsBridge, isSettingsMessage, sanitizeSection, SETTINGS_VIEW_TYPE } from "./settingsBridge";

type Panel = {
  webview: { postMessage(message: unknown): Promise<boolean>; onDidReceiveMessage(listener: (message: unknown) => void): { dispose(): void } };
  visible: boolean; reveal(): void; dispose(): void; onDidDispose(listener: () => void): unknown;
  onDidChangeViewState(listener: () => void): unknown;
};

function setup(maxBytes = 1000) {
  const sent: Array<[string, unknown]> = [];
  const bridge = createSettingsBridge({ send: (channel, payload) => { sent.push([channel, payload]); }, maxBytes, log: () => {} });
  const events = () => sent.filter(([channel]) => channel === "desktop:settings:event").map(([, payload]) => payload);
  const messages = () => sent.filter(([channel]) => channel === "desktop:settings:message").map(([, payload]) => payload);
  return { bridge, sent, events, messages };
}

describe("settings bridge", () => {
  it("opens the dialog when the core creates the panel and rejects other view types", () => {
    const { bridge, events } = setup();
    expect(() => bridge.createPanel("something.else")).toThrow();
    expect(events()).toEqual([]);
    bridge.createPanel(SETTINGS_VIEW_TYPE);
    expect(events()).toEqual([{ type: "open" }]);
    expect(bridge.isOpen()).toBe(true);
  });

  it("re-sends open on reveal so the renderer only focuses an open dialog", () => {
    const { bridge, events } = setup();
    const panel = bridge.createPanel() as Panel;
    panel.reveal();
    expect(events()).toEqual([{ type: "open" }, { type: "open" }]);
  });

  it("holds messages until the UI is mounted, keeping only the latest navigate", async () => {
    const { bridge, messages } = setup();
    const panel = bridge.createPanel() as Panel;
    const received: unknown[] = [];
    panel.webview.onDidReceiveMessage(message => { received.push(message); });
    expect(await panel.webview.postMessage({ type: "modelsFetched" })).toBe(false);
    await panel.webview.postMessage({ type: "navigate", section: "providers" });
    await panel.webview.postMessage({ type: "navigate", section: "mcp" });
    expect(messages()).toEqual([]);
    bridge.receive({ type: "getSettings" });
    // the UI message reaches the core first, then the pending section request follows
    expect(received).toEqual([{ type: "getSettings" }]);
    expect(messages()).toEqual([{ type: "navigate", section: "mcp" }]);
    expect(await panel.webview.postMessage({ type: "saveSuccess" })).toBe(true);
    expect(messages().at(-1)).toEqual({ type: "saveSuccess" });
    bridge.receive({ type: "getFeatures" });
    expect(messages()).toHaveLength(2);
  });

  it("drops core messages and ignores UI messages while the dialog is closed, but keeps the panel alive", async () => {
    const { bridge, messages } = setup();
    const panel = bridge.createPanel() as Panel;
    const received = vi.fn();
    panel.webview.onDidReceiveMessage(received);
    const disposed = vi.fn();
    panel.onDidDispose(disposed);
    bridge.receive({ type: "ready" });
    bridge.closed();
    expect(bridge.isOpen()).toBe(false);
    expect(panel.visible).toBe(false);
    expect(await panel.webview.postMessage({ type: "usageData" })).toBe(false);
    bridge.receive({ type: "late" });
    expect(received).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([]);
    expect(disposed).not.toHaveBeenCalled();
    // reopened by the core through reveal(): the same panel is used again
    panel.reveal();
    expect(bridge.isOpen()).toBe(true);
    bridge.receive({ type: "getSettings" });
    expect(received).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid and oversized messages in both directions", async () => {
    const { bridge, messages } = setup(100);
    const panel = bridge.createPanel() as Panel;
    const received = vi.fn();
    panel.webview.onDidReceiveMessage(received);
    for (const bad of [null, "x", [], {}, { type: 1 }, { type: "" }, { type: "a".repeat(65) }, { type: "big", data: "x".repeat(200) }]) bridge.receive(bad);
    expect(received).not.toHaveBeenCalled();
    bridge.receive({ type: "ok" });
    expect(await panel.webview.postMessage({ type: "big", data: "x".repeat(200) })).toBe(false);
    expect(messages()).toEqual([]);
  });

  it("disposes once, tells the dialog to close and ends the panel", () => {
    const { bridge, events } = setup();
    const panel = bridge.createPanel() as Panel;
    const disposed = vi.fn();
    panel.onDidDispose(disposed);
    bridge.dispose();
    bridge.dispose();
    panel.dispose();
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(events().at(-1)).toEqual({ type: "close" });
  });

  it("routes UI messages to the newest panel only", () => {
    const { bridge } = setup();
    const first = bridge.createPanel() as Panel;
    const a = vi.fn(); first.webview.onDidReceiveMessage(a);
    const second = bridge.createPanel() as Panel;
    const b = vi.fn(); second.webview.onDidReceiveMessage(b);
    bridge.receive({ type: "x" });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe("helpers", () => {
  it("validates section ids", () => {
    expect(sanitizeSection("providers")).toBe("providers");
    for (const bad of ["", "Providers", "a-b", "x".repeat(25), 1, undefined, "../x"]) expect(sanitizeSection(bad)).toBeUndefined();
  });
  it("validates message shape", () => {
    expect(isSettingsMessage({ type: "a" }, 100)).toBe(true);
    expect(isSettingsMessage({ type: "a", n: 1n }, 100)).toBe(false);
  });
});

describe("settings prompts", () => {
  function mounted() {
    const ctx = setup(100000);
    const panel = ctx.bridge.createPanel() as Panel;
    const received: unknown[] = [];
    panel.webview.onDidReceiveMessage(message => { received.push(message); });
    return { ...ctx, panel, received };
  }
  const reply = (bridge: ReturnType<typeof setup>["bridge"], id: unknown, value: unknown) => bridge.receive({ type: "hostPromptResult", id, value });

  it("cannot ask anything until the settings page has mounted", async () => {
    const { bridge, messages } = setup(100000);
    expect(bridge.canPrompt()).toBe(false);
    bridge.createPanel();
    expect(bridge.canPrompt()).toBe(false);
    expect(await bridge.prompt({ kind: "input", prompt: "Name" })).toBeUndefined();
    expect(messages()).toEqual([]);
    bridge.receive({ type: "getSettings" });
    expect(bridge.canPrompt()).toBe(true);
  });

  it("sends the question to the page and resolves with its answer, without showing the answer to the core", async () => {
    const { bridge, messages, received } = mounted();
    bridge.receive({ type: "getSettings" });
    const asked = bridge.prompt({ kind: "input", prompt: "Rule name", placeholder: "my-rule" });
    const [question] = messages() as { type: string; id: string; kind: string; prompt: string }[];
    expect(question).toMatchObject({ type: "hostPrompt", kind: "input", prompt: "Rule name" });
    reply(bridge, question.id, "style-guide");
    expect(await asked).toBe("style-guide");
    expect(received).toEqual([{ type: "getSettings" }]);
  });

  it("keeps concurrent questions apart by id and ignores unknown or repeated answers", async () => {
    const { bridge, messages } = mounted();
    bridge.receive({ type: "getSettings" });
    const first = bridge.prompt({ kind: "confirm", level: "warning", message: "Delete rule?", buttons: ["Delete"] });
    const second = bridge.prompt({ kind: "input", prompt: "Skill name" });
    const [a, b] = messages() as { id: string }[];
    expect(a.id).not.toBe(b.id);
    reply(bridge, b.id, "my-skill");
    reply(bridge, "nope", "x");
    reply(bridge, b.id, "again");
    reply(bridge, a.id, "Delete");
    expect(await second).toBe("my-skill");
    expect(await first).toBe("Delete");
  });

  it("accepts only answers that fit the question", async () => {
    const { bridge, messages } = mounted();
    bridge.receive({ type: "getSettings" });
    const ask = async (request: Parameters<typeof bridge.prompt>[0], value: unknown) => {
      const before = messages().length;
      const asked = bridge.prompt(request);
      reply(bridge, (messages()[before] as { id: string }).id, value);
      return asked;
    };
    const confirm = { kind: "confirm", level: "warning", message: "Sure?", buttons: ["Delete"] } as const;
    expect(await ask({ ...confirm, buttons: [...confirm.buttons] }, "Delete")).toBe("Delete");
    expect(await ask({ ...confirm, buttons: [...confirm.buttons] }, "Format disk")).toBeUndefined();
    expect(await ask({ kind: "input" }, 42)).toBeUndefined();
    const pick = { kind: "pick", items: [{ label: "a" }, { label: "b" }] } as const;
    expect(await ask({ ...pick, items: [...pick.items] }, [1])).toEqual([1]);
    expect(await ask({ ...pick, items: [...pick.items] }, [0, 1])).toBeUndefined();
    expect(await ask({ ...pick, items: [...pick.items] }, [5])).toBeUndefined();
    expect(await ask({ ...pick, items: [...pick.items], many: true }, [1, 1, 0, 9])).toEqual([1, 0]);
  });

  it("resolves waiting questions as dismissed when the dialog closes", async () => {
    const { bridge } = mounted();
    bridge.receive({ type: "getSettings" });
    const asked = bridge.prompt({ kind: "input", prompt: "Name" });
    bridge.closed();
    expect(await asked).toBeUndefined();
    expect(bridge.canPrompt()).toBe(false);
  });

  it("resolves waiting questions as dismissed when the panel is disposed", async () => {
    const { bridge } = mounted();
    bridge.receive({ type: "getSettings" });
    const asked = bridge.prompt({ kind: "input", prompt: "Name" });
    bridge.dispose();
    expect(await asked).toBeUndefined();
  });

  it("bounds the text and list sizes it forwards", () => {
    const { bridge, messages } = mounted();
    bridge.receive({ type: "getSettings" });
    void bridge.prompt({ kind: "pick", title: "x".repeat(9000), items: Array.from({ length: 900 }, (_, index) => ({ label: `item ${index}` })) });
    const [question] = messages() as { title: string; items: unknown[] }[];
    expect(question.title).toHaveLength(4000);
    expect(question.items).toHaveLength(500);
  });
});

describe("settings bridge prompts", () => {
  const open = () => {
    const ctx = setup(100000);
    const panel = ctx.bridge.createPanel(SETTINGS_VIEW_TYPE) as Panel;
    ctx.bridge.receive({ type: "ready" });
    return { ...ctx, panel };
  };
  const prompts = (messages: () => unknown[]) => messages().filter(item => (item as { type?: string }).type === "hostPrompt") as { id: string }[];

  it("refuses questions beyond the pending limit and uses unguessable ids", async () => {
    const { bridge, messages } = open();
    for (let index = 0; index < 24; index += 1) void bridge.prompt({ kind: "input" });
    expect(await bridge.prompt({ kind: "input" })).toBeUndefined();
    const ids = prompts(messages).map(item => item.id);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    expect(ids[0]).toMatch(/^p1-[0-9a-f]{12}$/);
  });

  it("knows whether code was started by a settings message, even across awaits", async () => {
    const { bridge, panel } = open();
    const seen: boolean[] = [];
    panel.webview.onDidReceiveMessage(async () => { seen.push(bridge.causedBySettings()); await Promise.resolve(); seen.push(bridge.causedBySettings()); });
    expect(bridge.causedBySettings()).toBe(false);
    bridge.receive({ type: "newRule" });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(seen).toEqual([true, true]);
    expect(bridge.causedBySettings()).toBe(false);
    expect(bridge.runAsSettings(() => bridge.causedBySettings())).toBe(true);
  });
});

describe("settings from a remote browser", () => {
  it("refuses changes that start or configure programs but lets reads through", () => {
    const { bridge } = setup(100000);
    const panel = bridge.createPanel() as Panel;
    const received: Array<{ type: string }> = [];
    panel.webview.onDidReceiveMessage(message => { received.push(message as { type: string }); });
    for (const type of ["saveFeatures", "saveExternalHook", "mcpProjectSave", "portableKeysRpc", "sshSaveHost", "providerKeyAction"]) bridge.receive({ type }, true);
    expect(received).toEqual([]);
    bridge.receive({ type: "getFeatures" }, true);
    bridge.receive({ type: "saveFeatures" }, false);
    expect(received.map(item => item.type)).toEqual(["getFeatures", "saveFeatures"]);
  });

  it("ignores a prompt answer that came from a remote browser, and takes the desktop one", async () => {
    const { bridge, messages } = setup(100000);
    bridge.createPanel();
    bridge.receive({ type: "getFeatures" });
    const answer = bridge.prompt({ kind: "confirm", level: "warning", message: "Run it?", buttons: ["Yes"] } as never);
    let settled = false;
    void answer.then(() => { settled = true; });
    const asked = messages().find(item => (item as { type?: string }).type === "hostPrompt") as { id: string };
    bridge.receive({ type: "hostPromptResult", id: asked.id, value: "Yes" }, true);
    await Promise.resolve();
    expect(settled).toBe(false);
    bridge.receive({ type: "hostPromptResult", id: asked.id, value: "Yes" }, false);
    expect(await answer).toBe("Yes");
  });
});
