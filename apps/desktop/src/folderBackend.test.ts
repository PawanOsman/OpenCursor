/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DesktopFolderBackend, folderKey } from "./folderBackend";

const dirs: string[] = [];
const temp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-fb-")); dirs.push(dir); return dir; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
/** The hash context.ts used inline before the backend existed. */
const legacyKey = (folder?: string) => createHash("sha256").update(folder ? path.resolve(folder) : "no-workspace").digest("hex").slice(0, 24);

describe("folderKey", () => {
  it("matches the namespace hash of existing data, including the no-folder bucket", () => {
    const folder = path.join(os.tmpdir(), "some", "project");
    expect(folderKey(folder)).toBe(legacyKey(folder));
    expect(folderKey(undefined)).toBe(legacyKey());
    expect(folderKey(folder)).toMatch(/^[0-9a-f]{24}$/);
  });
  it("golden value for no-workspace", () => {
    expect(folderKey(undefined)).toBe("8fd0cf4052a5949874dfa71a");
  });
  it("resolves relative spellings to the same namespace", () => {
    const base = temp();
    expect(folderKey(path.join(base, "a", "..", "b"))).toBe(folderKey(path.join(base, "b")));
  });
});

describe("DesktopFolderBackend", () => {
  it("lists only namespace directories under workspaces/", async () => {
    const root = temp(); const backend = new DesktopFolderBackend(root);
    expect(await backend.listKeys()).toEqual([]);
    const key = folderKey(root);
    await backend.open(key);
    fs.mkdirSync(path.join(root, "workspaces", "not-a-key"));
    fs.writeFileSync(path.join(root, "workspaces", "stray.txt"), "x");
    expect(await backend.listKeys()).toEqual([key]);
    expect(backend.workspacesDir).toBe(path.join(root, "workspaces"));
  });
  it("opens idempotently and persists the state under the namespace", async () => {
    const root = temp(); const backend = new DesktopFolderBackend(root); const key = folderKey(root);
    const [a, b] = await Promise.all([backend.open(key), backend.open(key)]);
    expect(a).toBe(b);
    expect(await backend.open(key)).toBe(a);
    expect(a.storageDir).toBe(path.join(root, "workspaces", key));
    await a.workspaceState.update("k", { v: 1 });
    const again = new DesktopFolderBackend(root);
    expect((await again.open(key)).workspaceState.get("k")).toEqual({ v: 1 });
  });
  it("rejects keys that are not 24 hex characters", async () => {
    const backend = new DesktopFolderBackend(temp());
    await expect(backend.open("../escape")).rejects.toThrow("Invalid folder store key");
  });
  it("knows recent folders, the saved folder and remembered folders", async () => {
    const root = temp(); const backend = new DesktopFolderBackend(root);
    const a = path.join(root, "a"), b = path.join(root, "b"), c = path.join(root, "c");
    fs.writeFileSync(path.join(root, "recent-folders.json"), JSON.stringify({ folders: [{ path: a, lastOpenedAt: 1 }, { nope: true }] }));
    fs.writeFileSync(path.join(root, "workspace.json"), JSON.stringify({ workspace: b }));
    backend.remember(c); backend.remember(undefined);
    expect((await backend.knownFolders()).sort()).toEqual([a, b, c].sort());
  });
  it("tolerates missing or corrupt registry files", async () => {
    const root = temp(); fs.writeFileSync(path.join(root, "recent-folders.json"), "{");
    expect(await new DesktopFolderBackend(root).knownFolders()).toEqual([]);
  });
});
