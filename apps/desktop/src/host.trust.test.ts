/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: class {}, app: { getAppPath: () => "", getLocale: () => "en" }, clipboard: {}, dialog: {}, shell: {},
}));

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { HostQuestion } from "@opencursor/ui/shared/hostPrompt";

let base: string, one: string, two: string, storage: string;
let asked: HostQuestion[];

async function freshHost(answers: unknown[], canPrompt = true) {
  vi.resetModules();
  asked = [];
  const mod = await import("./host");
  const configure = (workspace?: string) => mod.configureHost({
    window: {} as never, workspace, storageDir: storage, createPanel: () => undefined,
    prompts: { canPrompt: () => canPrompt, prompt: async request => { asked.push(request); return answers.shift() as never; } },
  });
  return { ...mod, configure };
}
const stored = async () => JSON.parse(await fs.readFile(path.join(storage, "recent-folders.json"), "utf8")) as { trusted?: string[] };

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oc-trust-")));
  one = path.join(base, "one"); two = path.join(base, "two"); storage = path.join(base, "storage");
  await Promise.all([fs.mkdir(one), fs.mkdir(two), fs.mkdir(storage)]);
});
afterEach(async () => { await fs.rm(base, { recursive: true, force: true }); });

describe("workspace trust of a folder (L19)", () => {
  it("is untrusted on first open, then trusted for good once the user confirms", async () => {
    const host = await freshHost(["Trust folder"]);
    host.configure(one);
    expect(host.workspace.isTrusted).toBe(false);
    expect(await host.ensureFolderTrust(one)).toBe(true);
    expect(host.workspace.isTrusted).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: "confirm", message: "Trust this folder?", buttons: ["Trust folder", "Don't trust"] });
    expect((asked[0] as { detail: string }).detail).toContain(one);
    expect((await stored()).trusted).toEqual([one]);
    // A later session finds the record and does not ask again.
    const later = await freshHost([]);
    later.configure(one);
    expect(await later.ensureFolderTrust(one)).toBe(true);
    expect(later.workspace.isTrusted).toBe(true);
    expect(asked).toHaveLength(0);
  });
  it("stays untrusted, and unrecorded, when the user declines or dismisses", async () => {
    const host = await freshHost(["Don't trust"]);
    host.configure(one);
    expect(await host.ensureFolderTrust(one)).toBe(false);
    expect(host.workspace.isTrusted).toBe(false);
    await expect(stored()).rejects.toThrow();
    const dismissed = await freshHost([undefined]);
    dismissed.configure(one);
    expect(await dismissed.ensureFolderTrust(one)).toBe(false);
    expect(dismissed.workspace.isTrusted).toBe(false);
  });
  it("asks about each folder once per session as the folder changes", async () => {
    const host = await freshHost(["Trust folder", "Don't trust"]);
    host.configure(one);
    await host.ensureFolderTrust(one);
    host.setWorkspace(two);
    expect(host.workspace.isTrusted).toBe(false);
    await host.ensureFolderTrust(two);
    expect(host.workspace.isTrusted).toBe(false);
    host.setWorkspace(one);
    expect(host.workspace.isTrusted).toBe(true);
    host.setWorkspace(two);
    expect(await host.ensureFolderTrust(two)).toBe(false);
    expect(asked).toHaveLength(2);
  });
  it("trusts a folder reached through a link by its real path", async () => {
    const link = path.join(base, "link");
    try { await fs.symlink(one, link, process.platform === "win32" ? "junction" : "dir"); } catch { return; }
    const host = await freshHost(["Trust folder"]);
    host.configure(link);
    expect(await host.ensureFolderTrust(link)).toBe(true);
    expect(host.workspace.isTrusted).toBe(true);
    expect((await stored()).trusted).toEqual([one]);
  });
  it("is untrusted without a window to ask in, and trusted when no folder is open", async () => {
    const host = await freshHost([], false);
    host.configure(one);
    expect(await host.ensureFolderTrust(one)).toBe(false);
    expect(host.workspace.isTrusted).toBe(false);
    host.configure(undefined);
    host.setWorkspace(undefined);
    expect(host.workspace.workspaceFolders).toBeUndefined();
    expect(host.workspace.isTrusted).toBe(true);
  });
  it("keeps smoke runs trusted without asking", async () => {
    process.argv.push("--smoke-test");
    try {
      const host = await freshHost([]);
      host.configure(one);
      expect(host.workspace.isTrusted).toBe(true);
      expect(await host.ensureFolderTrust(one)).toBe(true);
      expect(asked).toHaveLength(0);
    } finally { process.argv.splice(process.argv.indexOf("--smoke-test"), 1); }
  });
});
