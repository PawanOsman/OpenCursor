/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Guard: every dropdown in the UI goes through the shared <Select> (class oc-select-trigger), never a raw native <select>
// that would render with the unstyled OS look.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeModel } from "./ModelSelect";

const root = join(__dirname, "..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("shared select styling", () => {
  it("uses no raw <select> element in UI components", () => {
    const offenders = walk(root).filter((file) => /<select[\s>]|createElement\(\s*["'`]select["'`]/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("shared Select renders the oc-select-trigger class", () => {
    expect(readFileSync(join(__dirname, "Select.tsx"), "utf8")).toContain('"oc-select-trigger"');
  });
});

describe("describeModel", () => {
  it("uses the display name and provider of a known model", () => {
    expect(describeModel([{ id: "a::b", name: "Opus", providerName: "Claude Code" }], "a::b")).toEqual({ name: "Opus", provider: "Claude Code" });
  });
  it("splits an unknown oauth-scoped id into provider and model", () => {
    expect(describeModel([], "__oauth__:claude-code::claude-opus-4")).toEqual({ name: "claude-opus-4", provider: "Claude Code" });
  });
  it("drops the provider for an opaque non-oauth scope", () => {
    expect(describeModel([], "prov-123::gpt-4")).toEqual({ name: "gpt-4", provider: undefined });
  });
  it("returns plain ids unchanged", () => {
    expect(describeModel([], "gpt-x")).toEqual({ name: "gpt-x" });
  });
});
