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
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { JOURNAL_FLUSH_MS, JOURNAL_ROTATE_BYTES, RunJournal } from "./runJournal";

const roots: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
async function fixture() { const root = await fs.mkdtemp(path.join(os.tmpdir(), "ocursor-journal-")); roots.push(root); return root; }

it("writes a burst of events with a single write and fsync", async () => {
  const journal = new RunJournal(await fixture(), "c");
  for (let i = 0; i < 200; i++) await journal.appendBatched({ type: "tool-intent", at: i });
  expect(journal.stats.syncs).toBe(0);
  await journal.flush();
  expect(journal.stats).toEqual({ writes: 1, syncs: 1 });
  expect((await journal.read()).map((event) => event.at)).toEqual(Array.from({ length: 200 }, (_, i) => i));
});

it("writes buffered events by itself within the flush window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const journal = new RunJournal(await fixture(), "c");
  await journal.appendBatched({ type: "tool-intent", at: 1 });
  await journal.appendBatched({ type: "tool-result", at: 2 });
  expect(journal.stats.writes).toBe(0);
  await vi.advanceTimersByTimeAsync(JOURNAL_FLUSH_MS + 5);
  await journal.flush();
  expect(journal.stats.writes).toBe(1);
  expect((await journal.read()).map((event) => event.type)).toEqual(["tool-intent", "tool-result"]);
});

it("makes decisions and run boundaries durable before returning, in order after buffered events", async () => {
  const journal = new RunJournal(await fixture(), "c");
  await journal.appendBatched({ type: "run-start", at: 1 });
  await journal.appendBatched({ type: "tool-intent", at: 2 });
  await journal.appendBatched({ type: "tool-result", at: 3 });
  // A crash right here loses at most the buffered, non-boundary events
  expect((await journal.read()).map((event) => event.type)).toEqual(["run-start"]);
  await journal.appendBatched({ type: "approval", at: 4, data: { approved: true } });
  expect((await journal.read()).map((event) => event.type)).toEqual(["run-start", "tool-intent", "tool-result", "approval"]);
  await journal.appendBatched({ type: "run-end", at: 5 });
  expect((await journal.read()).at(-1)?.type).toBe("run-end");
});

it("syncs the directory only when the file is created", async () => {
  const journal = new RunJournal(await fixture(), "c");
  await journal.append({ type: "a", at: 1 });
  await journal.append({ type: "b", at: 2 });
  await journal.append({ type: "c", at: 3 });
  expect((await journal.read()).map((event) => event.type)).toEqual(["a", "b", "c"]);
});

it("reports a failed batched write at the next append and keeps working afterwards", async () => {
  const root = await fixture();
  const journal = new RunJournal(root, "c");
  await fs.mkdir(journal.file); // writing to a directory fails
  await journal.appendBatched({ type: "tool-intent", at: 1 });
  await journal.flush();
  await expect(journal.appendBatched({ type: "tool-intent", at: 2 })).rejects.toThrow();
  await fs.rmdir(journal.file);
  await journal.appendBatched({ type: "tool-intent", at: 3 });
  await journal.flush();
  expect((await journal.read()).map((event) => event.at)).toEqual([3]);
});

it("keeps the current run and the previous generation: an oversized journal rotates at the next run start and is deleted with the conversation", async () => {
  const root = await fixture();
  const journal = new RunJournal(root, "c");
  await journal.append({ type: "run-start", at: 1 });
  await journal.append({ type: "tool-result", at: 2, data: { padding: "x".repeat(JOURNAL_ROTATE_BYTES) } });
  await journal.append({ type: "run-start", at: 3 });
  await journal.appendBatched({ type: "tool-intent", at: 4 });
  await journal.flush();
  expect((await journal.read()).map((event) => event.at)).toEqual([3, 4]);
  expect((await fs.readdir(root)).filter((name) => name.endsWith(".prev"))).toHaveLength(1);
  await journal.delete();
  expect(await fs.readdir(root)).toEqual([]);
});
