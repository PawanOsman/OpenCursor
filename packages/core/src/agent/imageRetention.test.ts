/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { Step } from "./types";
import { MAX_TOOL_IMAGES, pruneStaleImagesForStorage, staleToolImages } from "./imageRetention";
import { restoreContext, saveContext, type ContextState } from "./contextState";
import { ContextArchive } from "./contextArchive";
import { stripShotsForStorage, turnsForStorage, STORED_RESULT_LIMIT, type Turn } from "../shared/turns";

const result = (i: number, name: string, withImage: boolean): Step => ({ kind: "tool-result", callId: `c${i}`, name, output: `out ${i}`, status: "completed", ...(withImage ? { image: { mime: "image/png", base64: "QUJD".repeat(100) } } : {}) }) as Step;
const call = (i: number, name: string): Step => ({ kind: "assistant", text: "", calls: [{ id: `c${i}`, name, arguments: "{}" }] }) as Step;
function history(n: number): Step[] {
  const steps: Step[] = [{ kind: "user", text: "go" }];
  for (let i = 0; i < n; i++) { const name = ["Computer", "BrowserScreenshot", "mcp__a__shot"][i % 3]; steps.push(call(i, name), result(i, name, true)); }
  return steps;
}

it("budgets images across every tool and keeps untouched steps by identity", () => {
  const steps = history(MAX_TOOL_IMAGES + 5);
  const pruned = pruneStaleImagesForStorage(steps);
  const stale = staleToolImages(steps);
  expect(stale.size).toBe(5);
  expect(pruned.filter((step) => step.kind === "tool-result" && step.image)).toHaveLength(MAX_TOOL_IMAGES);
  for (let i = 0; i < steps.length; i++) if (!stale.has(i)) expect(pruned[i]).toBe(steps[i]);
  // The same input gives the same replacement objects, so serialization caches stay valid
  expect(pruneStaleImagesForStorage(steps)[2]).toBe(pruned[2]);
  expect(pruneStaleImagesForStorage(history(MAX_TOOL_IMAGES))).toHaveLength(1 + 2 * MAX_TOOL_IMAGES);
  const fresh = history(MAX_TOOL_IMAGES);
  expect(pruneStaleImagesForStorage(fresh)).toBe(fresh);
});

it("a saved context checkpoint stays valid when old images were dropped from the saved transcript", () => {
  const full = history(MAX_TOOL_IMAGES + 5);
  const state: ContextState = {};
  saveContext(full, [{ kind: "user", text: "summary" }], state);
  state.todos = [{ id: "1", content: "keep", status: "pending" } as any];
  const reloaded = JSON.parse(JSON.stringify(pruneStaleImagesForStorage(full))) as Step[];
  const restored = restoreContext(reloaded, { ...state });
  expect(restored[0]).toEqual({ kind: "user", text: "summary" });
  const survivor: ContextState = { ...state };
  restoreContext(reloaded, survivor);
  expect(survivor.checkpoint).toBeDefined();
  expect(survivor.todos).toHaveLength(1);
  // An edited transcript still invalidates it
  const edited = reloaded.map((step, i) => i === 3 ? { ...step, output: "changed" } as Step : step);
  const dropped: ContextState = { ...state };
  restoreContext(edited, dropped);
  expect(dropped.checkpoint).toBeUndefined();
});

it("recognises a checkpoint saved with the earlier digest format", () => {
  const steps = history(3);
  const state: ContextState = {};
  saveContext(steps, [{ kind: "user", text: "s" }], state);
  const hash = createHash("sha256");
  for (const step of steps) hash.update(JSON.stringify(step)).update("\n");
  state.checkpoint!.prefixDigest = hash.digest("hex");
  restoreContext(steps.map((step) => ({ ...step })) as Step[], state);
  expect(state.checkpoint).toBeDefined();
});

it("the context archive ids of long outputs are remembered per step", () => {
  const step = { kind: "tool-result", callId: "big", name: "Read", output: "z".repeat(20_000), status: "completed" } as Step;
  const first = new ContextArchive().prepareSteps([step]);
  const second = new ContextArchive();
  const again = second.prepareSteps([step]);
  expect(again).toEqual(first);
  const id = /ctx_[a-f0-9]{64}/.exec((again[0] as { output: string }).output)![0];
  expect(second.read({ id })).toContain("zzzz");
});

const tool = (result: string, extra: Record<string, unknown> = {}) => ({ kind: "tool" as const, callId: "c", name: "Read", input: {}, status: "completed" as const, result, ...extra });
it("clips only very long stored tool output in the UI copy and keeps diffs, identity and the live turns", () => {
  const long = "L".repeat(STORED_RESULT_LIMIT * 3);
  const turns: Turn[] = [
    { role: "user", text: "q" },
    { role: "assistant", blocks: [tool(long, { diff: "D".repeat(200_000) }), tool("short")], startedAt: 1, endedAt: 2 },
    { role: "assistant", blocks: [tool("fine")], startedAt: 3 },
  ];
  const stored = turnsForStorage(turns);
  const block = (stored[1] as any).blocks[0];
  expect(block.result.length).toBeLessThan(STORED_RESULT_LIMIT + 200);
  expect(block.result).toContain("not kept in the saved transcript");
  expect(block.diff).toHaveLength(200_000);
  expect((turns[1] as any).blocks[0].result).toBe(long);
  expect(stored[0]).toBe(turns[0]);
  expect(stored[2]).toBe(turns[2]);
  expect(turnsForStorage(stored)).toBe(stored);
  expect(turnsForStorage(turns)[1]).toBe(stored[1]);
  // The shots-only form leaves output alone
  expect(((stripShotsForStorage(turns)[1]) as any).blocks[0].result).toBe(long);
});
