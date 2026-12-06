/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import * as semantic from "./semanticIndex";
import { setDocsStorageDir } from "./docsIndex";
vi.mock("../runtimeDeps", () => ({ importRuntimeDep: vi.fn() }));

let fixture: string, rootA: string, rootB: string, storage: string;
let gate: { promise: Promise<void>; open: () => void } | null;

beforeEach(async () => {
  fixture = await mkdtemp(path.join(tmpdir(), "ocursor-index-multi-"));
  rootA = path.join(fixture, "a"); rootB = path.join(fixture, "b"); storage = path.join(fixture, "storage");
  await mkdir(rootA); await mkdir(rootB);
  semantic.setIndexStorageDir(storage);
  semantic.setIndexingEnabled(true);
  semantic.setRemoteEmbedModel({ id: "fixture-model", baseUrl: "https://one.example.test/v1", apiKey: "fixture-key" });
  setDocsStorageDir(storage);
  gate = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (gate) await gate.promise;
    return new Response(JSON.stringify({ data: body.input.map((_: string, index: number) => ({ index, embedding: [1, 0, 0] })) }));
  }));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rm(fixture, { recursive: true, force: true }); });

function makeGate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => { open = r; });
  return { promise, open };
}

describe("indexing across a folder switch", () => {
  it("builds the new folder after the previous folder's build, instead of silently skipping it", async () => {
    await writeFile(path.join(rootA, "a.ts"), "export const a = 1;");
    await writeFile(path.join(rootB, "b.ts"), "export const b = 2;");
    gate = makeGate();
    const buildA = semantic.buildIndex(rootA);
    await vi.waitFor(() => expect(semantic.isIndexing()).toBe(true));
    const buildB = semantic.buildIndex(rootB);
    gate.open();
    await Promise.all([buildA, buildB]);
    expect(semantic.getStatus(rootB).files).toBe(1);
    expect(semantic.getStatus(rootB).chunks).toBeGreaterThan(0);
    expect(semantic.isIndexing()).toBe(false);
  });

  it("does not start a second build of the same folder", async () => {
    await writeFile(path.join(rootA, "a.ts"), "export const a = 1;");
    gate = makeGate();
    const first = semantic.buildIndex(rootA);
    await vi.waitFor(() => expect(semantic.isIndexing()).toBe(true));
    await semantic.buildIndex(rootA);
    gate.open();
    await first;
    expect(semantic.getStatus(rootA).files).toBe(1);
  });
});

describe("concurrent loads of different folders", () => {
  it("never leaves one folder's index under the other folder's name", async () => {
    for (let i = 0; i < 40; i++) await writeFile(path.join(rootA, `f${i}.ts`), `export const v${i} = ${i};\n`.repeat(20));
    await writeFile(path.join(rootB, "only.ts"), "export const only = 1;");
    await semantic.buildIndex(rootA);
    await semantic.buildIndex(rootB);
    await semantic.setIndexingEnabled(false);
    semantic.setIndexingEnabled(true);
    await Promise.all([semantic.warmIndex(rootA), semantic.warmIndex(rootB)]);
    await semantic.warmIndex(rootB);
    expect(semantic.getStatus(rootB).files).toBe(1);
    const hits = await semantic.search(rootB, "only");
    expect(hits.every((h) => h.path === "only.ts")).toBe(true);
  });
});
