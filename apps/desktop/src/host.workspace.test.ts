/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const watchers: { root: string; closed: boolean; fire(event: string, name: string): void }[] = [];
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    watch: (root: string, _options: unknown, listener: (event: string, name: string) => void) => {
      const watcher = { root, closed: false, fire: (event: string, name: string) => listener(event, name), on() { return this; }, close() { this.closed = true; } };
      watchers.push(watcher);
      return watcher;
    },
  };
});
vi.mock("electron", () => ({
  BrowserWindow: class {}, app: { getAppPath: () => "", getLocale: () => "en" }, clipboard: {}, dialog: {}, shell: {},
}));

import * as os from "node:os";
import * as path from "node:path";
import { configureHost, setWorkspace, workspace } from "./host";

const a = path.join(os.tmpdir(), "oc-host-a");
const b = path.join(os.tmpdir(), "oc-host-b");

beforeEach(() => {
  watchers.length = 0;
  configureHost({ window: {} as never, workspace: a, storageDir: os.tmpdir(), createPanel: () => undefined });
});
afterEach(() => setWorkspace(a));

describe("host workspace rebinding", () => {
  it("setWorkspace updates folders, rootPath and relative paths, and fires the change event", () => {
    const events: { added: unknown[]; removed: unknown[] }[] = [];
    const sub = workspace.onDidChangeWorkspaceFolders(event => { events.push(event); });
    setWorkspace(b);
    expect(workspace.rootPath).toBe(path.resolve(b));
    expect(workspace.workspaceFolders).toHaveLength(1);
    expect(workspace.name).toBe("oc-host-b");
    expect(workspace.asRelativePath(path.join(b, "x", "y.ts"))).toBe("x/y.ts");
    expect(events).toHaveLength(1);
    expect(events[0].added).toHaveLength(1); expect(events[0].removed).toHaveLength(1);
    setWorkspace(undefined);
    expect(workspace.workspaceFolders).toBeUndefined();
    expect(events).toHaveLength(2); expect(events[1].added).toHaveLength(0);
    sub.dispose();
  });
  it("does not fire when the folder did not change", () => {
    let count = 0;
    const sub = workspace.onDidChangeWorkspaceFolders(() => { count++; });
    setWorkspace(a);
    expect(count).toBe(0);
    sub.dispose();
  });
  it("re-roots file watchers on the new folder and goes idle for no folder", async () => {
    vi.useFakeTimers();
    const watcher = workspace.createFileSystemWatcher("**/*");
    const changed: string[] = [];
    watcher.onDidChange(uri => { changed.push(uri.fsPath); });
    expect(watchers.map(item => item.root)).toEqual([a]);
    watchers[0].fire("change", "one.txt");
    await vi.advanceTimersByTimeAsync(200); // events are coalesced for a short window before they are delivered
    setWorkspace(b);
    expect(watchers[0].closed).toBe(true);
    expect(watchers.map(item => item.root)).toEqual([a, path.resolve(b)]);
    watchers[1].fire("change", "two.txt");
    await vi.advanceTimersByTimeAsync(200);
    setWorkspace(undefined);
    expect(watchers[1].closed).toBe(true);
    expect(watchers).toHaveLength(2);
    expect(changed.map(item => path.basename(item))).toEqual(["one.txt", "two.txt"]);
    setWorkspace(a);
    expect(watchers).toHaveLength(3);
    watcher.dispose();
    expect(watchers[2].closed).toBe(true);
    setWorkspace(b);
    expect(watchers).toHaveLength(3);
    vi.useRealTimers();
  });
  it("drops an undelivered burst when the folder changes", async () => {
    vi.useFakeTimers();
    const watcher = workspace.createFileSystemWatcher("**/*");
    const changed: string[] = [];
    watcher.onDidChange(uri => { changed.push(uri.fsPath); });
    watchers[0].fire("change", "late.txt");
    setWorkspace(b);
    await vi.advanceTimersByTimeAsync(200);
    expect(changed).toEqual([]);
    watcher.dispose();
    vi.useRealTimers();
  });
  it("never reports dependency or VCS trees", async () => {
    vi.useFakeTimers();
    const watcher = workspace.createFileSystemWatcher("**/*");
    const seen: string[] = [];
    watcher.onDidChange(uri => { seen.push(uri.fsPath); }); watcher.onDidCreate(uri => { seen.push(uri.fsPath); }); watcher.onDidDelete(uri => { seen.push(uri.fsPath); });
    watchers[0].fire("rename", "node_modules/x/index.js");
    watchers[0].fire("change", ".git/HEAD");
    watchers[0].fire("change", "src/real.ts");
    await vi.advanceTimersByTimeAsync(200);
    expect(seen.map(item => path.basename(item))).toEqual(["real.ts"]);
    watcher.dispose();
    vi.useRealTimers();
  });
});
