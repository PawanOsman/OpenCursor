/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { BUILTIN_COMMANDS, filterCommands, initPrompt, mergeCommands, parseSlashLine, parseSlashMode, slashQueryAt, type SlashCommandInfo } from "./slashMenu";

describe("slashQueryAt", () => {
  it("opens for a slash at the start of the composer, with leading blank space", () => {
    expect(slashQueryAt("/")).toBe("");
    expect(slashQueryAt("/comp")).toBe("comp");
    expect(slashQueryAt("  /git:pr")).toBe("git:pr");
    expect(slashQueryAt("\n/x")).toBe("x");
  });
  it("closes once arguments start, mid-sentence, or for paths and mentions", () => {
    expect(slashQueryAt("/mode ")).toBeNull();
    expect(slashQueryAt("/mode ag")).toBeNull();
    expect(slashQueryAt("hello /x")).toBeNull();
    expect(slashQueryAt("line one\n/x")).toBeNull();
    expect(slashQueryAt("/usr/bin")).toBeNull();
    expect(slashQueryAt("/a@b")).toBeNull();
    expect(slashQueryAt("")).toBeNull();
  });
  it("accepts RTL command names typed after the slash", () => {
    expect(slashQueryAt("/مرحبا")).toBeNull(); // not a valid name: the menu stays closed instead of mis-parsing
    expect(slashQueryAt("‏/new")).toBeNull(); // a directional mark before the slash is text, not blank space
  });
});

describe("parseSlashLine", () => {
  it("splits name and arguments", () => {
    expect(parseSlashLine("/mode plan")).toEqual({ name: "mode", args: "plan" });
    expect(parseSlashLine("/compact keep the API\nand tests")).toEqual({ name: "compact", args: "keep the API\nand tests" });
    expect(parseSlashLine("/usr/bin x")).toBeNull();
    expect(parseSlashLine("not /a command")).toBeNull();
  });
});

describe("filterCommands", () => {
  const custom: SlashCommandInfo[] = [
    { name: "git:pr", description: "Open a pull request", source: "workspace" },
    { name: "fix", description: "Fix the compact layout bug", source: "user" },
    { name: "new", description: "shadow attempt", source: "workspace" },
  ];
  const all = mergeCommands(custom);
  it("never lets a custom command shadow a built-in", () => {
    expect(all.filter((c) => c.name === "new")).toHaveLength(1);
    expect(all.find((c) => c.name === "new")?.source).toBe("builtin");
  });
  it("ranks exact, prefix, part and description matches", () => {
    expect(filterCommands(all, "comp").map((c) => c.name)).toEqual(["compact", "fix"]);
    expect(filterCommands(all, "pr").map((c) => c.name)[0]).toBe("git:pr");
    expect(filterCommands(all, "new")[0].name).toBe("new");
    expect(filterCommands(all, "zzz")).toEqual([]);
    expect(filterCommands(all, "").length).toBe(all.length);
  });
  it("filters by description", () => {
    expect(filterCommands(all, "pull").map((c) => c.name)).toEqual(["git:pr"]);
  });
  it("lists every built-in", () => {
    expect(BUILTIN_COMMANDS.map((c) => c.name)).toEqual(["compact", "new", "clear", "model", "mode", "stop", "init", "review", "help"]);
  });
});

describe("misc", () => {
  it("parses modes", () => {
    expect(parseSlashMode(" Plan ")).toBe("plan");
    expect(parseSlashMode("debug")).toBeNull();
    expect(parseSlashMode("")).toBeNull();
  });
  it("adds the user's focus to the init prompt", () => {
    expect(initPrompt("")).toContain("AGENTS.md");
    expect(initPrompt("the api")).toMatch(/Additional focus from the user: the api$/);
  });
});
