/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const resolveRuntimeDepEntry = vi.hoisted(() => vi.fn());
vi.mock("../../../../runtimeDeps", () => ({ resolveRuntimeDepEntry }));
import { loadRuntimeDep, setImporterForTests } from "./lazyRuntime";

afterEach(() => { vi.clearAllMocks(); setImporterForTests(); });

describe("on-demand runtime packages", () => {
  it("imports the entry file that the pinned installer resolved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-lazy-runtime-"));
    try {
      const entry = join(dir, "entry.mjs");
      writeFileSync(entry, "export const createSession = () => 'installed';\n");
      setImporterForTests((specifier) => import(/* @vite-ignore */ specifier));
      resolveRuntimeDepEntry.mockResolvedValue(pathToFileURL(entry).href);
      const loaded = await loadRuntimeDep("wreq-js") as { createSession: () => string };
      expect(resolveRuntimeDepEntry).toHaveBeenCalledWith("wreq-js");
      expect(loaded.createSession()).toBe("installed");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("surfaces an install or integrity failure instead of falling back to another source", async () => {
    resolveRuntimeDepEntry.mockRejectedValue(new Error("Integrity mismatch for wreq-js@3.2.0"));
    await expect(loadRuntimeDep("wreq-js")).rejects.toThrow("Integrity mismatch");
    // A failed load is not cached: the next call asks the installer again.
    resolveRuntimeDepEntry.mockRejectedValue(new Error("Unpinned runtime dependency: left-pad"));
    await expect(loadRuntimeDep("left-pad")).rejects.toThrow("Unpinned runtime dependency");
    expect(resolveRuntimeDepEntry).toHaveBeenCalledTimes(2);
  });

  it("has no ad-hoc npm install or bare-specifier import path", () => {
    const source = readFileSync(join(__dirname, "lazyRuntime.ts"), "utf8");
    expect(source).not.toMatch(/child_process|spawn\(|shell:\s*true|\^\d|dynamicImport\(pkg\)|npmInstall/);
  });
});
