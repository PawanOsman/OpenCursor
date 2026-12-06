/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { vi } from "vitest";

vi.mock("electron", () => ({
  ipcMain: { handle() {}, on() {} }, app: { getAppPath: () => "", getLocale: () => "en" }, clipboard: {}, shell: {}, dialog: {}, BrowserWindow: class {}, Menu: {},
  safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "dpapi", encryptString: (v: string) => Buffer.from(v), decryptString: (b: Buffer) => b.toString() },
}));

import { createDesktopContext } from "./context";

const dirs: string[] = [];
const temp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-ctx-")); dirs.push(dir); return dir; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const namespaces = (dir: string) => fs.readdirSync(path.join(dir, "workspaces"));

describe("desktop context workspace namespace", () => {
  it("uses the saved folder when it exists", async () => {
    const dir = temp(); const project = temp();
    fs.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ workspace: project }));
    const withFolder = await createDesktopContext(dir, dir);
    const none = await createDesktopContext(temp(), dir);
    expect(path.basename(withFolder.storagePath)).not.toBe(path.basename(none.storagePath));
  });
  it("falls back to the no-folder namespace when the saved folder no longer exists or is null", async () => {
    const missing = temp(); fs.writeFileSync(path.join(missing, "workspace.json"), JSON.stringify({ workspace: path.join(missing, "gone") }));
    const cleared = temp(); fs.writeFileSync(path.join(cleared, "workspace.json"), JSON.stringify({ workspace: null }));
    const fresh = temp();
    const [a, b, c] = await Promise.all([createDesktopContext(missing, missing), createDesktopContext(cleared, cleared), createDesktopContext(fresh, fresh)]);
    expect(path.basename(a.storagePath)).toBe(path.basename(c.storagePath));
    expect(path.basename(b.storagePath)).toBe(path.basename(c.storagePath));
    expect(namespaces(missing)).toHaveLength(1);
  });
  it("treats a saved path that is a file as no folder", async () => {
    const dir = temp(); const file = path.join(dir, "f.txt"); fs.writeFileSync(file, "x");
    fs.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ workspace: file }));
    const fresh = temp();
    expect(path.basename((await createDesktopContext(dir, dir)).storagePath)).toBe(path.basename((await createDesktopContext(fresh, fresh)).storagePath));
  });
});

describe("desktop context live folder delegates", () => {
  it("follows useFolder: workspaceState and storageUri switch namespace without a new context", async () => {
    const dir = temp(); const a = temp(); const b = temp();
    const context = await createDesktopContext(dir, dir, a);
    const first = path.basename(context.storagePath);
    await context.workspaceState.update("k", "from-a");
    await context.useFolder(b);
    expect(path.basename(context.storagePath)).not.toBe(first);
    expect(context.storageUri.fsPath).toBe(context.storagePath);
    expect(context.workspaceState.get("k")).toBeUndefined();
    await context.workspaceState.update("k", "from-b");
    await context.useFolder(undefined);
    expect(context.workspaceState.get("k")).toBeUndefined();
    await context.useFolder(a);
    expect(context.workspaceState.get("k")).toBe("from-a");
    await context.useFolder(b);
    expect(context.workspaceState.get("k")).toBe("from-b");
    expect(namespaces(dir)).toHaveLength(3);
  });
  it("null means no folder even when workspace.json names one", async () => {
    const dir = temp(); const project = temp();
    fs.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ workspace: project }));
    const none = await createDesktopContext(dir, dir, null);
    const fresh = temp();
    expect(path.basename(none.storagePath)).toBe(path.basename((await createDesktopContext(fresh, fresh)).storagePath));
  });
  it("exposes the backend with the same namespace hash", async () => {
    const dir = temp(); const a = temp();
    const context = await createDesktopContext(dir, dir, a);
    expect(path.basename(context.storagePath)).toBe(context.backend.keyFor(a));
    expect(await context.backend.listKeys()).toContain(context.backend.keyFor(a));
  });
});
