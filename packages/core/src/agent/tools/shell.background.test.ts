/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as path from "path";
import type { ToolContext } from "./types";
import {
  bgShells, detachedShells, disposeShellSession, finishShellTranscript, liveShellIds, onDetachedShellChange, onShellActivity, pruneShellJobs,
  SHELL_OUTPUT_LIMITS, stopDetachedShells, type BgShell,
} from "./shared";
import { awaitShellTool, killShellTool, runTerminalTool } from "./shell";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));
vi.mock("../../context/workspaceUtils", () => ({
  getWorkspaceRoot: () => process.cwd(),
  safePath: (value: string) => path.resolve(process.cwd(), value),
}));

const OWNER = "conversation-background";
const context = (run: string): ToolContext => ({ todos: [], shellOwnerKey: OWNER, shellSessionKey: run });
/** Plain `node -e "…"` with no inner quotes, so cmd, PowerShell and sh all read it the same way. */
const node = (source: string) => `node -e "${source}"`;
const shellId = (output: string) => /\[shell ([^\]]+)\]/.exec(output)![1];

function settled(id: string): Promise<BgShell> {
  return new Promise((resolve) => {
    const stop = onDetachedShellChange((sh) => { if (sh.id === id && sh.done) { stop(); resolve(sh); } });
    const now = bgShells.get(id);
    if (now?.done) { stop(); resolve(now); }
  });
}

afterEach(async () => {
  await stopDetachedShells();
  for (const sh of bgShells.values()) {
    await finishShellTranscript(sh);
    if (sh.sessionKey) await disposeShellSession(sh.sessionKey);
  }
  await pruneShellJobs(Date.now() + SHELL_OUTPUT_LIMITS.retentionMs + 1);
});

describe("live shell list", () => {
  it("lists a foreground command that returned early until its process exits, and says when that changes", async () => {
    let changes = 0;
    const stop = onShellActivity(() => { changes++; });
    const result = await runTerminalTool.execute({
      command: node("setTimeout(function(){},900)"), block_until_ms: 100,
    }, new AbortController().signal, "call-live", context("run-live"));
    expect(result.outcome).toMatchObject({ processStatus: "running" });
    const id = shellId(result.output);
    // Not detached, so the background list never shows it, yet the host must know its process is alive.
    expect(detachedShells(OWNER)).toEqual([]);
    expect(liveShellIds(OWNER)).toEqual([id]);
    expect(liveShellIds("someone-else")).toEqual([]);
    const started = changes;
    expect(started).toBeGreaterThan(0);

    await vi.waitFor(() => expect(bgShells.get(id)!.done).toBe(true), { timeout: 5000 });
    stop();
    expect(liveShellIds(OWNER)).toEqual([]);
    expect(changes).toBeGreaterThan(started);
  });
});

describe("background shell commands", () => {
  it("returns at once, outlives the run that started it, and reports its exit to the conversation", async () => {
    const started: string[] = [];
    const stop = onDetachedShellChange((sh) => { if (!sh.done) started.push(sh.id); });
    const before = Date.now();
    const result = await runTerminalTool.execute({
      command: node("setTimeout(function(){console.log(6*7);process.exit(3)},700)"), run_in_background: true, description: "Slow check",
    }, new AbortController().signal, "call-1", context("run-1"));
    stop();
    expect(Date.now() - before).toBeLessThan(600);
    expect(result.outcome).toMatchObject({ status: "running" });
    expect(result.output).toContain("runs in the background");
    const id = shellId(result.output);
    expect(started).toEqual([id]);
    expect(detachedShells(OWNER).map((sh) => [sh.id, sh.description])).toEqual([[id, "Slow check"]]);

    // The run ends: its shell session is torn down, the background command is not.
    await disposeShellSession("run-1");
    expect(bgShells.get(id)!.done).toBe(false);

    const sh = await settled(id);
    expect(sh).toMatchObject({ status: "failed", detached: true, ownerKey: OWNER });
    // PowerShell reports any failing native command as 1; other shells pass the real code through.
    expect(sh.exitCode).toBe(process.platform === "win32" ? sh.exitCode : 3);
    expect(sh.exitCode).not.toBe(0);
    expect(sh.output).toContain("42");
    expect(detachedShells(OWNER)).toEqual([]);

    // A later run of the same conversation can still read it.
    const later = await awaitShellTool.execute({ shell_id: id, block_until_ms: 0 }, undefined, "call-2", context("run-2"));
    expect(later.output).toContain(`exit_code=${sh.exitCode}`);
  }, 20_000);

  it("is not killed when the run that started it is stopped", async () => {
    const abort = new AbortController();
    const result = await runTerminalTool.execute({ command: node("setTimeout(function(){},600)"), run_in_background: true }, abort.signal, "call-1", context("run-1"));
    const id = shellId(result.output);
    abort.abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(bgShells.get(id)!.done).toBe(false);
    expect((await settled(id)).status).toBe("completed");
  }, 20_000);

  it("stops with KillShell, and a stopped command reports as aborted", async () => {
    const result = await runTerminalTool.execute({ command: node("setTimeout(function(){},60000)"), run_in_background: true }, undefined, "call-1", context("run-1"));
    const id = shellId(result.output);
    const exit = settled(id);
    const killed = await killShellTool.execute({ shell_id: id }, undefined, "call-2", context("run-2"));
    expect(killed.outcome).toMatchObject({ status: "aborted" });
    expect((await exit).status).toBe("aborted");
    expect((await killShellTool.execute({ shell_id: "missing" }, undefined, "call-3", context("run-2"))).output).toContain("error:");
  }, 20_000);

  it("keeps a foreground command tied to its run", async () => {
    const result = await runTerminalTool.execute({ command: node("setTimeout(function(){},60000)"), block_until_ms: 0 }, undefined, "call-1", context("run-fg"));
    const id = shellId(result.output);
    expect(bgShells.get(id)!.detached).toBeUndefined();
    expect(detachedShells(OWNER)).toEqual([]);
    await disposeShellSession("run-fg");
    expect(bgShells.get(id)!.done).toBe(true);
  }, 20_000);

  it("refuses a background interactive terminal", async () => {
    const result = await runTerminalTool.execute({ command: "node", tty: true, run_in_background: true }, undefined, "call-1", context("run-1"));
    expect(result.output).toContain("cannot be combined with tty");
  });
});
