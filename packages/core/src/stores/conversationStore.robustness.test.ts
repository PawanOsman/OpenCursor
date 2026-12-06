/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ConversationStore, migrateBody, BODY_VERSION } from "./conversationStore";
import type { Turn } from "../shared/turns";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function memento() {
  const values: Record<string, string> = {};
  const stats = { writes: 0, keys: [] as string[] };
  return {
    stats,
    get: <T>(key: string, fallback?: T): T | undefined => key in values ? JSON.parse(values[key]) : fallback,
    update: async (key: string, value: unknown) => {
      if (value === undefined) delete values[key]; else values[key] = JSON.stringify(value);
      stats.writes++; stats.keys.push(key);
    },
  };
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-store-rb-"));
  roots.push(root);
  const workspaceState = memento();
  const context = { workspaceState, globalState: memento(), storageUri: { fsPath: root } };
  return { context, root, workspaceState, dir: path.join(root, "conversations") };
}
function restart(context: ReturnType<typeof fixture>["context"]) {
  const state = context.workspaceState;
  return new ConversationStore({ ...context, workspaceState: { get: state.get.bind(state), update: state.update.bind(state) } } as any);
}
const turns = (label: string): Turn[] => [{ role: "user", text: label }, { role: "assistant", blocks: [], startedAt: 1, endedAt: 2 }];

it("migrateBody accepts current and legacy versions and refuses newer ones", () => {
  expect(migrateBody({ version: BODY_VERSION, turns: [] }).turns).toEqual([]);
  expect(migrateBody({ turns: [1] }).turns).toEqual([1]);
  expect(() => migrateBody({ version: BODY_VERSION + 1 })).toThrow(/newer OpenCursor/);
});

it("does not overwrite a transcript written by a newer format", async () => {
  const { context, dir } = fixture();
  const store = new ConversationStore(context as any);
  const a = await store.create();
  await store.update(a.id, { turns: turns("hello"), steps: [] });
  await store.flush();
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  const original = JSON.stringify({ version: BODY_VERSION + 1, id: a.id, turns: turns("future"), steps: [] });
  fs.writeFileSync(file, original);
  const second = restart(context);
  await expect(second.update(a.id, { turns: turns("clobber") })).rejects.toThrow(/newer OpenCursor/);
  await second.flush();
  expect(fs.readFileSync(file, "utf8")).toBe(original);
});

it("does not queue a metadata-list write when only the transcript changed", async () => {
  const { context, workspaceState } = fixture();
  const store = new ConversationStore(context as any);
  const a = await store.create();
  await store.update(a.id, { turns: turns("one"), steps: [] });
  await store.flush();
  const before = workspaceState.stats.keys.filter((key) => key === "ocursor.conversations").length;
  await store.update(a.id, { turns: turns("two"), steps: [] });
  await store.flush();
  // Only the deferred refresh (flush of stale metadata) may add a write; never one per save.
  for (let i = 0; i < 5; i++) await store.update(a.id, { turns: turns("n" + i), steps: [] });
  const after = workspaceState.stats.keys.filter((key) => key === "ocursor.conversations").length;
  expect(after - before).toBeLessThanOrEqual(1);
  await store.flush();
  expect(restart(context).get(a.id)!.turns).toHaveLength(2);
});

it("keeps an unsaved transcript in memory while its file write is running", async () => {
  const { context } = fixture();
  const store = new ConversationStore(context as any);
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push((await store.create()).id);
  await store.flush();
  const pending = store.update(ids[0], { turns: turns("unsaved"), steps: [] });
  // A search during the write trims clean transcripts; the dirty one must survive.
  store.list({ query: "zzz" });
  await pending;
  await store.flush();
  expect(restart(context).get(ids[0])!.turns).toEqual(turns("unsaved"));
});
