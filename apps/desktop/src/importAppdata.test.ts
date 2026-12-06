/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const { planCopy, importAppData, parseArgs } = createRequire(import.meta.url)("../scripts/import-appdata.cjs") as {
  planCopy(entries: string[], options?: Record<string, boolean>): string[];
  importAppData(source: string, dest: string, options?: Record<string, boolean>): string[];
  parseArgs(argv: string[]): { options: Record<string, unknown>; dest?: string };
};

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "oc-import-")); dirs.push(d); return d; };
const snapshot = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => path.join(e.parentPath, e.name) + (e.isFile() ? `:${fs.statSync(path.join(e.parentPath, e.name)).size}:${fs.statSync(path.join(e.parentPath, e.name)).mtimeMs}` : "")).sort();

function makeSource(): string {
  const src = tmp();
  for (const f of ["global-state.json", "secrets.json", "Local State", "configuration.json", "workspace.json", "lockfile-not", "index-abc.json", "index-abc.vec", "docs-x.json", "Cookies"]) fs.writeFileSync(path.join(src, f), f);
  for (const d of ["workspaces/h1", "mutations", "agent", "models", "llamacpp-models", "Cache", "GPUCache", "Code Cache", "Partitions/p", "Network"]) { fs.mkdirSync(path.join(src, d), { recursive: true }); fs.writeFileSync(path.join(src, d, "f"), "x"); }
  return src;
}

describe("import-appdata", () => {
  it("plans the allow-list and excludes caches, browser data and the last workspace", () => {
    const plan = planCopy(fs.readdirSync(makeSource()));
    expect(plan.sort()).toEqual(["Local State", "agent", "configuration.json", "docs-x.json", "global-state.json", "index-abc.json", "index-abc.vec", "llamacpp-models", "models", "mutations", "secrets.json", "workspaces"].sort());
  });
  it("honours the optional flags", () => {
    const entries = fs.readdirSync(makeSource());
    expect(planCopy(entries, { skipModels: true })).not.toContain("models");
    expect(planCopy(entries, { withWorkspace: true })).toContain("workspace.json");
    expect(planCopy(entries, { withBrowser: true })).toContain("Partitions");
  });
  it("copies without touching the source", () => {
    const src = makeSource(); const dest = path.join(tmp(), "data"); const before = snapshot(src);
    importAppData(src, dest);
    expect(snapshot(src)).toEqual(before);
    expect(fs.existsSync(path.join(dest, "workspaces", "h1", "f"))).toBe(true);
    expect(fs.existsSync(path.join(dest, "Cache"))).toBe(false);
    expect(fs.readFileSync(path.join(dest, "Local State"), "utf8")).toBe("Local State");
  });
  it("refuses a non-empty destination unless merging, and never overwrites in merge mode", () => {
    const src = makeSource(); const dest = tmp(); fs.writeFileSync(path.join(dest, "global-state.json"), "keep");
    expect(() => importAppData(src, dest)).toThrow(/not empty/);
    importAppData(src, dest, { mergeMissing: true });
    expect(fs.readFileSync(path.join(dest, "global-state.json"), "utf8")).toBe("keep");
    expect(fs.existsSync(path.join(dest, "secrets.json"))).toBe(true);
  });
  it("refuses nested source and destination and parses args", () => {
    const src = makeSource();
    expect(() => importAppData(src, path.join(src, "data"))).toThrow(/separate/);
    expect(parseArgs(["out", "--from", "x", "--skip-models"])).toEqual({ dest: "out", options: { from: "x", skipModels: true } });
  });
});
