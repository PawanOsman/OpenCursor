/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  folders: undefined as { uri: { fsPath: string } }[] | undefined,
  config: undefined as { get: (key: string, fallback: unknown) => unknown; inspect?: (key: string) => unknown } | undefined,
}));
vi.mock("@opencursor/host", () => ({
  workspace: { get workspaceFolders() { return host.folders; }, getConfiguration: () => host.config },
  window: { tabGroups: { all: [] } },
  Uri: { parse: (value: string) => ({ fsPath: value }) },
}));

import { clearExecutableCache, resolveExecutable } from "./executables";
import { isCommitSha } from "./safeSpawn";
import { machineSetting } from "./machineSetting";

const dirs: string[] = [];
afterEach(() => {
  host.folders = undefined; host.config = undefined; clearExecutableCache();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "oc-exec-")); dirs.push(dir); return dir; };

describe("isCommitSha", () => {
  it("accepts picker commit ids only", () => {
    for (const ok of ["abc1234", "0123456789abcdef0123456789abcdef01234567", "ABCDEF1"]) expect(isCommitSha(ok), ok).toBe(true);
    for (const bad of ["--output=x", "-p", "HEAD", "abc12", "abc123g", "main...HEAD", "", "abc1234 --stat", undefined, 42]) expect(isCommitSha(bad), String(bad)).toBe(false);
  });
});

describe("machineSetting", () => {
  it("never returns a value only the workspace supplied", () => {
    host.config = { get: () => "from-get", inspect: () => ({ workspaceValue: "evil", workspaceFolderValue: "evil", globalValue: undefined, defaultValue: "dflt" }) };
    expect(machineSetting("browserExecutablePath", "fallback")).toBe("dflt");
    host.config = { get: () => "from-get", inspect: () => ({ workspaceValue: "evil", globalValue: "mine", defaultValue: "dflt" }) };
    expect(machineSetting("browserExecutablePath", "fallback")).toBe("mine");
    host.config = { get: () => "from-get", inspect: () => undefined };
    expect(machineSetting("browserExecutablePath", "fallback")).toBe("fallback");
  });
  it("falls back to get() in hosts without inspect, and to the fallback without configuration", () => {
    host.config = { get: (_key, fallback) => (fallback === 1 ? "hostvalue" : fallback) };
    expect(machineSetting("x", 1)).toBe("hostvalue");
    host.config = undefined;
    expect(machineSetting("x", "fallback")).toBe("fallback");
  });
});

describe("resolveExecutable", () => {
  const plant = (dir: string, name: string) => {
    const file = join(dir, process.platform === "win32" ? `${name}.exe` : name);
    writeFileSync(file, "");
    if (process.platform !== "win32") chmodSync(file, 0o755);
    return file;
  };
  it("finds a program on an absolute PATH entry", () => {
    const bin = temp();
    const file = plant(bin, "demo-tool");
    expect(resolveExecutable("demo-tool", { env: { PATH: bin } })).toBe(file);
    expect(resolveExecutable("missing-tool", { env: { PATH: bin } })).toBeUndefined();
  });
  it("ignores relative and empty PATH entries", () => {
    const bin = temp();
    plant(bin, "demo-tool");
    expect(resolveExecutable("demo-tool", { env: { PATH: ["", ".", "bin", "..\\x"].join(delimiter) } })).toBeUndefined();
  });
  it("ignores PATH entries inside the workspace folder", () => {
    const root = temp();
    const inner = join(root, "node_modules", ".bin");
    mkdirSync(inner, { recursive: true });
    plant(inner, "demo-tool");
    const outer = temp();
    const real = plant(outer, "demo-tool");
    expect(resolveExecutable("demo-tool", { env: { PATH: [inner, outer].join(delimiter) }, workspaceRoot: root })).toBe(real);
    expect(resolveExecutable("demo-tool", { env: { PATH: inner }, workspaceRoot: root })).toBeUndefined();
    expect(resolveExecutable("demo-tool", { env: { PATH: inner } })).toBe(join(inner, process.platform === "win32" ? "demo-tool.exe" : "demo-tool"));
  });
});
