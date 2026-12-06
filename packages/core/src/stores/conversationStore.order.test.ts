/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Renaming (titleSource) and the pinned order (pinOrder) are session metadata: bookkeeping that never reorders recency lists.
import { describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import { ConversationStore } from "./conversationStore";

function storage() {
  const values = new Map<string, string>();
  return {
    get: <T>(key: string, fallback?: T): T | undefined => values.has(key) ? JSON.parse(values.get(key)!) : fallback,
    update: async (key: string, value: unknown) => { if (value === undefined) values.delete(key); else values.set(key, JSON.stringify(value)); },
  };
}
const make = () => {
  const context = { workspaceState: storage(), globalState: storage() } as unknown as ConstructorParameters<typeof ConversationStore>[0];
  return { context, store: new ConversationStore(context) };
};
const wait = (ms = 15) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("rename", () => {
  it("a user title sets titleSource, survives a reopen and does not move updatedAt", async () => {
    const { context, store } = make();
    const conversation = await store.create();
    await store.update(conversation.id, { title: "Auto title" });
    const stamp = store.get(conversation.id)!.updatedAt;
    await wait();
    await store.update(conversation.id, { title: "My title", titleSource: "user" });
    expect(store.get(conversation.id)).toMatchObject({ title: "My title", titleSource: "user", updatedAt: stamp });
    expect(new ConversationStore(context).get(conversation.id)).toMatchObject({ title: "My title", titleSource: "user" });
    expect(store.listIndexEntries()[0]).toMatchObject({ title: "My title", updatedAt: stamp });
  });

  it("resetting clears titleSource, again without bumping updatedAt; an automatic title alone is activity", async () => {
    const { store } = make();
    const conversation = await store.create();
    await store.update(conversation.id, { title: "Mine", titleSource: "user" });
    const stamp = store.get(conversation.id)!.updatedAt;
    await wait();
    await store.update(conversation.id, { title: "From first message", titleSource: undefined });
    expect(store.get(conversation.id)!.titleSource).toBeUndefined();
    expect(store.get(conversation.id)!.updatedAt).toBe(stamp);
    await wait();
    await store.update(conversation.id, { title: "AI title" });
    expect(store.get(conversation.id)!.updatedAt).toBeGreaterThan(stamp);
  });

  it("a fork keeps the typed title of its parent (with the fork suffix) as an automatic title", async () => {
    const { store } = make();
    const conversation = await store.create();
    await store.update(conversation.id, { title: "Mine", titleSource: "user", pinnedAt: 5, pinOrder: 2 });
    const fork = await store.fork(conversation.id);
    expect(fork.title).toBe("Mine (fork)");
    expect(fork.pinnedAt).toBeUndefined();
    expect(fork.pinOrder).toBeUndefined();
  });
});

describe("pinOrder", () => {
  it("is stored, listed and indexed, is not activity, and clears with the pin", async () => {
    const { context, store } = make();
    const conversation = await store.create();
    await store.update(conversation.id, { title: "x" });
    const stamp = store.get(conversation.id)!.updatedAt;
    await wait();
    await store.update(conversation.id, { pinnedAt: 100, pinOrder: 3 });
    expect(store.get(conversation.id)!.updatedAt).toBe(stamp);
    expect(store.list({ archived: false })[0]).toMatchObject({ pinnedAt: 100, pinOrder: 3 });
    expect(store.listIndexEntries()[0]).toMatchObject({ pinnedAt: 100, pinOrder: 3 });
    expect(new ConversationStore(context).get(conversation.id)!.pinOrder).toBe(3);
    await store.update(conversation.id, { pinnedAt: undefined, pinOrder: undefined });
    expect(store.list({ archived: false })[0].pinOrder).toBeUndefined();
  });

});
