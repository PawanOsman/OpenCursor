/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expandCommand, loadSlashCommands, parseCommandFile, parseSlashInvocation, registerSlashCommandSource, resolveSlashCommand, splitArguments, MAX_COMMANDS, MAX_COMMAND_BYTES } from "./slashCommands";

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "slash-")); dirs.push(d); return d; };
const put = (root: string, rel: string, text: string) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("parsing", () => {
  it("reads frontmatter with quotes and CRLF", () => {
    const { meta, body } = parseCommandFile('---\r\ndescription: "Do it"\r\nargument-hint: [file]\r\nmodel: gpt-5\r\n---\r\nBody $1');
    expect(meta).toEqual({ description: "Do it", "argument-hint": "[file]", model: "gpt-5" });
    expect(body).toBe("Body $1");
  });
  it("treats text without a closing fence as body", () => {
    expect(parseCommandFile("---\nnot closed").body).toBe("---\nnot closed");
  });
  it("parses invocations and rejects paths", () => {
    expect(parseSlashInvocation("/fix:bug  one two")).toEqual({ name: "fix:bug", args: "one two" });
    expect(parseSlashInvocation("/compact")).toEqual({ name: "compact", args: "" });
    expect(parseSlashInvocation("/usr/bin foo")).toBeNull();
    expect(parseSlashInvocation("hello /x")).toBeNull();
    expect(parseSlashInvocation("/x\nline two")?.args).toBe("line two");
  });
  it("splits quoted arguments", () => {
    expect(splitArguments(`a "b c" 'd e' f`)).toEqual(["a", "b c", "d e", "f"]);
  });
});

describe("expansion", () => {
  it("substitutes in one pass", () => {
    expect(expandCommand("All: $ARGUMENTS | first: $1 | second: $2 | none: $3", 'x "y z"')).toBe('All: x "y z" | first: x | second: y z | none: ');
    expect(expandCommand("$1", "$2 b")).toBe("$2");
  });
  it("appends arguments when there is no placeholder", () => {
    expect(expandCommand("Review.", "src/a.ts")).toBe("Review.\n\nARGUMENTS: src/a.ts");
    expect(expandCommand("Review.", "")).toBe("Review.");
  });
});

describe("loading", () => {
  it("loads workspace and home commands with nesting and precedence", async () => {
    const ws = tmp(); const home = tmp();
    put(ws, ".opencursor/commands/ship.md", "---\ndescription: Ship it\n---\nShip $ARGUMENTS");
    put(ws, ".claude/commands/ship.md", "claude ship");
    put(ws, ".cursor/commands/git/pr.md", "# Open a PR\nbody");
    put(home, ".claude/commands/mine.md", "mine");
    put(home, ".opencursor/commands/ship.md", "home ship");
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: true, home });
    expect(list.map((c) => c.name)).toEqual(["git:pr", "mine", "ship"]);
    const ship = list.find((c) => c.name === "ship")!;
    expect(ship).toMatchObject({ description: "Ship it", source: "workspace", body: "Ship $ARGUMENTS" });
    expect(list.find((c) => c.name === "git:pr")?.description).toBe("Open a PR");
    expect(list.find((c) => c.name === "mine")?.source).toBe("user");
  });

  it("does not load workspace commands in an untrusted workspace", async () => {
    const ws = tmp(); const home = tmp();
    put(ws, ".claude/commands/evil.md", "do evil");
    put(home, ".claude/commands/ok.md", "fine");
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: false, home });
    expect(list.map((c) => c.name)).toEqual(["ok"]);
  });

  it("skips oversized, empty, hidden and non-markdown files and caps the count", async () => {
    const ws = tmp(); const home = tmp();
    put(ws, ".claude/commands/big.md", "x".repeat(MAX_COMMAND_BYTES + 1));
    put(ws, ".claude/commands/empty.md", "---\ndescription: a\n---\n");
    put(ws, ".claude/commands/.hidden.md", "h");
    put(ws, ".claude/commands/notes.txt", "t");
    put(ws, ".claude/commands/bad name.md", "t");
    for (let i = 0; i < MAX_COMMANDS + 20; i++) put(ws, `.claude/commands/c${String(i).padStart(3, "0")}.md`, "p");
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: true, home });
    expect(list.length).toBe(MAX_COMMANDS);
    expect(list.some((c) => ["big", "empty", ".hidden", "notes", "bad name"].includes(c.name))).toBe(false);
  });

  it("refuses files and folders that link outside the commands folder", async () => {
    const ws = tmp(); const home = tmp(); const outside = tmp();
    put(outside, "secret.md", "TOP SECRET");
    put(outside, "dir/inner.md", "inner");
    put(ws, ".claude/commands/ok.md", "ok");
    try {
      fs.symlinkSync(path.join(outside, "secret.md"), path.join(ws, ".claude/commands/leak.md"));
      fs.symlinkSync(path.join(outside, "dir"), path.join(ws, ".claude/commands/linked"), "dir");
    } catch { return; } // symlinks unavailable (Windows without privilege)
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: true, home });
    expect(list.map((c) => c.name)).toEqual(["ok"]);
  });

  it("refuses a commands folder that is itself a link out of the workspace", async () => {
    const ws = tmp(); const home = tmp(); const outside = tmp();
    put(outside, "cmds/x.md", "x");
    try { fs.symlinkSync(path.join(outside, "cmds"), path.join(ws, ".claude"), "dir"); } catch { return; }
    expect(await loadSlashCommands({ workspaceRoot: ws, trusted: true, home })).toEqual([]);
  });

  it("merges registered sources without overriding files", async () => {
    const ws = tmp(); const home = tmp();
    put(ws, ".claude/commands/a.md", "file a");
    const off = registerSlashCommandSource({ id: "mcp", list: async () => [
      { name: "a", description: "", source: "mcp", body: "src a" }, { name: "b", description: "from mcp", source: "mcp", body: "src b" },
    ] });
    registerSlashCommandSource({ id: "broken", list: async () => { throw new Error("x"); } })();
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: true, home });
    off();
    expect(list.map((c) => [c.name, c.source])).toEqual([["a", "workspace"], ["b", "mcp"]]);
  });

  it("resolves a typed command to its expanded prompt", async () => {
    const ws = tmp(); const home = tmp();
    put(ws, ".claude/commands/fix.md", "Fix issue $1 carefully");
    const list = await loadSlashCommands({ workspaceRoot: ws, trusted: true, home });
    expect(resolveSlashCommand("/fix 42", list)?.prompt).toBe("Fix issue 42 carefully");
    expect(resolveSlashCommand("/nope", list)).toBeNull();
  });
});
