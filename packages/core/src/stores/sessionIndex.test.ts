/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionIndex, transcriptFileName } from "./sessionIndex";
import { journalFile, readTranscriptSync, TranscriptWriter } from "./transcriptFile";
import { createFakeBackend, namespaceKey, seedFolder as seed } from "./fakeFolderBackend";
import { FOLDER_META_KEY, SESSION_SIDECAR_FILE } from "./folderBackend";

const reads = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (async (file: unknown, ...rest: unknown[]) => { reads.files.push(String(file)); return (actual.readFile as (...args: unknown[]) => unknown)(file, ...rest); }) as typeof actual.readFile;
  return { ...actual, readFile, default: { ...actual, readFile } };
});
vi.mock("../logging", () => ({ logError: vi.fn(), getLog: () => ({ appendLine: vi.fn() }) }));

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-index-")); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }); });

describe("SessionIndex", () => {
  it("lists legacy namespaces from workspace-state.json, names them from remembered folders and writes a sidecar once", async () => {
    const folderA = path.join(root, "projects", "alpha");
    const backend = createFakeBackend(root, [folderA]);
    const a = await seed(backend, folderA, ["one", "two"]);
    const none = await seed(backend, undefined, ["loose"]);
    const index = new SessionIndex(backend);
    const found = await index.scan();
    const byKey = new Map(found.map((entry) => [entry.key, entry]));
    expect(byKey.get(a.key)!.folder).toMatchObject({ path: folderA, name: "alpha" });
    expect(byKey.get(a.key)!.sessions.map((s) => s.title).sort()).toEqual(["one", "two"]);
    expect(byKey.get(none.key)!.folder).toMatchObject({ path: null, name: "No folder" });
    await index.flush();
    const sidecar = JSON.parse(fs.readFileSync(path.join(a.storageDir, SESSION_SIDECAR_FILE), "utf8"));
    expect(sidecar).toMatchObject({ version: 1, folder: { path: folderA } });
    expect(sidecar.sessions).toHaveLength(2);
    // The second scan reads the tiny sidecar and never opens the big state file.
    reads.files.length = 0;
    await new SessionIndex(backend).scan();
    const touched = reads.files;
    expect(touched.some((file) => file.endsWith("workspace-state.json"))).toBe(false);
    expect(touched.some((file) => file.endsWith(SESSION_SIDECAR_FILE))).toBe(true);
  });

  it("reads no transcript while scanning", async () => {
    const backend = createFakeBackend(root);
    const seeded = await seed(backend, path.join(root, "p"), ["secret"], { meta: true, sidecar: true });
    reads.files.length = 0;
    const found = await new SessionIndex(backend).scan();
    expect(found).toHaveLength(1);
    expect(reads.files.some((file) => file.includes(`${path.sep}conversations${path.sep}`))).toBe(false);
    expect(fs.existsSync(path.join(seeded.storageDir, "conversations", transcriptFileName(seeded.ids[0])))).toBe(true);
  });

  it("skips a corrupt namespace and keeps the others", async () => {
    const backend = createFakeBackend(root);
    const good = await seed(backend, path.join(root, "good"), ["fine"], { meta: true, sidecar: true });
    const bad = await seed(backend, path.join(root, "bad"), ["x"], { meta: true });
    fs.writeFileSync(path.join(bad.storageDir, "workspace-state.json"), "{ not json");
    fs.writeFileSync(path.join(root, "workspaces", "stray-file"), "");
    const found = await new SessionIndex(backend).scan();
    expect(found.map((entry) => entry.key)).toEqual([good.key]);
  });

  it("ignores a corrupt sidecar by falling back to the state file", async () => {
    const backend = createFakeBackend(root);
    const seeded = await seed(backend, path.join(root, "p"), ["kept"], { meta: true, sidecar: true });
    fs.writeFileSync(path.join(seeded.storageDir, SESSION_SIDECAR_FILE), "oops");
    const found = await new SessionIndex(backend).scan();
    expect(found[0].sessions.map((s) => s.title)).toEqual(["kept"]);
  });

  it("recovers the folder from a recorded run-start, only when the hash matches", async () => {
    const backend = createFakeBackend(root);
    const folder = path.join(root, "hidden", "gamma");
    const seeded = await seed(backend, folder, ["ran"]);
    const transcript = path.join(seeded.storageDir, "conversations", transcriptFileName(seeded.ids[0]));
    const body = JSON.parse(fs.readFileSync(transcript, "utf8"));
    body.runEvents = [{ runId: "r", type: "run-start", at: 1, data: { workspaceRoot: path.join(root, "someone-else") } }, { runId: "r", type: "run-start", at: 2, data: { workspaceRoot: folder } }];
    fs.writeFileSync(transcript, JSON.stringify(body));
    const found = await new SessionIndex(backend).scan();
    expect(found[0].folder).toMatchObject({ path: folder, name: "gamma" });
  });

  it("recovers the folder from a run-start that is only in the transcript's journal", async () => {
    const backend = createFakeBackend(root);
    const folder = path.join(root, "hidden", "delta");
    const seeded = await seed(backend, folder, ["ran"]);
    const transcript = path.join(seeded.storageDir, "conversations", transcriptFileName(seeded.ids[0]));
    const read = readTranscriptSync(transcript);
    const writer = new TranscriptWriter(transcript, seeded.ids[0]);
    writer.adopt(read.body as never, read.disk);
    await writer.save({ ...(read.body as { turns: unknown[]; steps: unknown[] }), runEvents: [{ runId: "r", type: "run-start", at: 2, data: { workspaceRoot: folder } }] });
    // The base file alone does not hold the event.
    expect(fs.readFileSync(transcript, "utf8")).not.toContain("run-start");
    expect(fs.existsSync(journalFile(transcript))).toBe(true);
    const found = await new SessionIndex(backend).scan();
    expect(found[0].folder).toMatchObject({ path: folder, name: "delta" });
  });

  it("labels a store nothing can name as unknown, and heals when the folder is remembered later", async () => {
    const backend = createFakeBackend(root);
    const folder = path.join(root, "mystery");
    const seeded = await seed(backend, folder, ["orphan"]);
    const index = new SessionIndex(backend);
    expect((await index.scan())[0].folder).toBeNull();
    backend.known.push(folder);
    expect((await new SessionIndex(backend).scan())[0]).toMatchObject({ key: seeded.key, folder: { path: folder } });
  });

  it("uses meta written by the hub before any recovery", async () => {
    const backend = createFakeBackend(root, ["C:/elsewhere"]);
    await seed(backend, path.join(root, "p"), ["x"], { meta: true });
    const found = await new SessionIndex(backend).scan();
    expect(found[0].folder).toMatchObject({ path: path.join(root, "p"), lastOpenedAt: 5 });
    expect(JSON.parse(fs.readFileSync(path.join(root, "workspaces", found[0].key, "workspace-state.json"), "utf8"))[FOLDER_META_KEY]).toBeTruthy();
  });

  it("writes sidecars debounced and atomically, skipping identical content", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const backend = createFakeBackend(root);
    const index = new SessionIndex(backend);
    const key = namespaceKey(path.join(root, "p"));
    const entry = { id: "c1", title: "t", createdAt: 1, updatedAt: 2 };
    index.scheduleSidecar(key, { path: "/p", name: "p", lastOpenedAt: 1 }, [entry]);
    index.scheduleSidecar(key, { path: "/p", name: "p", lastOpenedAt: 1 }, [{ ...entry, title: "latest" }]);
    const file = path.join(root, "workspaces", key, SESSION_SIDECAR_FILE);
    expect(fs.existsSync(file)).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
    await index.flush();
    expect(JSON.parse(fs.readFileSync(file, "utf8")).sessions[0].title).toBe("latest");
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const before = fs.statSync(file).mtimeMs;
    index.scheduleSidecar(key, { path: "/p", name: "p", lastOpenedAt: 1 }, [{ ...entry, title: "latest" }]);
    await index.flush();
    expect(fs.statSync(file).mtimeMs).toBe(before);
  });

  it("prefers workspace-state.json over a sidecar it is newer than (crash between the two writes)", async () => {
    const backend = createFakeBackend(root);
    const folder = path.join(root, "p");
    const seeded = await seed(backend, folder, ["kept", "removed"], { meta: true, sidecar: true });
    const stateFile = path.join(seeded.storageDir, "workspace-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    const list = state["ocursor.conversations"] as { id: string; title: string }[];
    state["ocursor.conversations"] = [...list.filter((entry) => entry.title !== "removed"), { id: "late", title: "Late session", createdAt: 9, updatedAt: 9 }];
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(stateFile, future, future);
    const found = await new SessionIndex(backend).scan();
    expect(found[0].sessions.map((entry) => entry.title).sort()).toEqual(["Late session", "kept"]);
    expect(found[0].folder).toMatchObject({ path: folder });
  });
});
