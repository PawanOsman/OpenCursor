/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({ workspace: { textDocuments: [], workspaceFolders: [] } }));
import { PendingChangesStore, RejectAllError, OWNERLESS_MAX_AGE_MS, fileDigest } from "./pendingChanges";

const directories: string[] = [];
async function fixture() { const root = await fs.mkdtemp(path.join(os.tmpdir(), "ocursor-pending-rb-")); directories.push(root); return root; }
afterEach(async () => { for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true }); });
const digest = (text: string) => fileDigest(Buffer.from(text));

it("discardScope drops only that conversation's records and their backups", async () => {
  const root = await fixture(), a = path.join(root, "a.txt"), b = path.join(root, "b.txt");
  await fs.writeFile(a, "after A"); await fs.writeFile(b, "after B");
  const store = new PendingChangesStore(); await store.initialize(root);
  store.recordBytes(a, Buffer.from("before A"), Buffer.from("after A"), { conversationId: "A" });
  store.recordBytes(b, Buffer.from("before B"), Buffer.from("after B"), { conversationId: "B" });
  await store.flush();
  expect(await fs.readdir(path.join(root, "edit-backups"))).toHaveLength(2);
  expect(await store.discardScope("A")).toBe(1);
  await store.flush();
  expect(store.has(a)).toBe(false); expect(store.has(b)).toBe(true);
  await vi.waitFor(async () => expect(await fs.readdir(path.join(root, "edit-backups"))).toHaveLength(1));
  const restarted = new PendingChangesStore(); await restarted.initialize(root);
  expect(restarted.list().map((item) => item.path)).toEqual([b]);
});

it("quarantines only the unreadable record, not the whole journal", async () => {
  const root = await fixture(), good = path.join(root, "good.txt");
  await fs.writeFile(good, "after");
  const store = new PendingChangesStore(); await store.initialize(root);
  store.recordBytes(good, Buffer.from("before"), Buffer.from("after"), { conversationId: "A" });
  await store.flush();
  const journal = path.join(root, "pending-edits.json");
  const saved = JSON.parse(await fs.readFile(journal, "utf8"));
  saved.records.push({ path: "relative/not-absolute.txt", afterDigest: "nope", before: "", after: "", existedBefore: true });
  await fs.writeFile(journal, JSON.stringify(saved));
  const restarted = new PendingChangesStore();
  const result = await restarted.initialize(root);
  expect(result.quarantinedRecords).toBe(1);
  expect(result.quarantined).toBeTruthy();
  expect(restarted.list().map((item) => item.path)).toEqual([good]);
  const kept = JSON.parse(await fs.readFile(result.quarantined!, "utf8"));
  expect(kept.records).toHaveLength(1);
});

it("ages out ownerless records but keeps owned ones", async () => {
  const root = await fixture(), old = path.join(root, "old.txt"), owned = path.join(root, "owned.txt");
  await fs.writeFile(old, "after"); await fs.writeFile(owned, "after");
  const row = (file: string, extra: object) => ({ path: file, before: "before", after: "after", existedBefore: true, beforeBytes: Buffer.from("before").toString("base64"), beforeDigest: digest("before"), afterDigest: digest("after"), ...extra });
  await fs.writeFile(path.join(root, "pending-edits.json"), JSON.stringify({ version: 1, records: [
    row(old, { createdAt: Date.now() - OWNERLESS_MAX_AGE_MS - 1000 }),
    row(owned, { createdAt: Date.now() - OWNERLESS_MAX_AGE_MS - 1000, owner: { conversationId: "A" } }),
  ] }));
  const store = new PendingChangesStore(); await store.initialize(root);
  expect(store.list().map((item) => item.path)).toEqual([owned]);
});

it("rejectAll keeps going after a file fails and reports every failure", async () => {
  const root = await fixture(), a = path.join(root, "a.txt"), b = path.join(root, "b.txt"), c = path.join(root, "c.txt");
  for (const file of [a, b, c]) await fs.writeFile(file, "after");
  const store = new PendingChangesStore(); await store.initialize(root);
  for (const file of [a, b, c]) store.recordBytes(file, Buffer.from("before"), Buffer.from("after"), { conversationId: "A" });
  await fs.writeFile(a, "user edit");
  const settled = await store.rejectAllSettled({ conversationId: "A" });
  expect(settled.failed.map((item) => item.path)).toEqual([a]);
  expect(settled.reverted.sort()).toEqual([b, c].sort());
  expect(await fs.readFile(b, "utf8")).toBe("before"); expect(await fs.readFile(c, "utf8")).toBe("before");
  const error = await store.rejectAll({ conversationId: "A" }).catch((e) => e);
  expect(error).toBeInstanceOf(RejectAllError);
  expect(error.message).toContain("changed after");
  expect(error.result.failed).toHaveLength(1);
});
