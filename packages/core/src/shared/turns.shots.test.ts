/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyEvent, applyToBlocks, stripShotsForStorage, trimShots, type AssistantTurn, type ToolBlock, type ToolShot, type Turn } from "./turns";

const shot = (label: string): ToolShot => ({ dataUrl: "data:image/jpeg;base64,AAAA", width: 8, height: 4, label });
const tool = (callId: string, shots?: ToolShot[], extra: Partial<ToolBlock> = {}): ToolBlock => ({ kind: "tool", callId, name: "Computer", input: {}, status: "completed", result: "ok", shots, ...extra });
const assistant = (...blocks: ToolBlock[]): AssistantTurn => ({ role: "assistant", blocks, status: "finished" } as AssistantTurn);
const shotsOf = (turns: Turn[]) => turns.flatMap(t => t.role === "assistant" ? t.blocks : []).filter((b): b is ToolBlock => b.kind === "tool").map(b => b.shots?.length ?? 0);

describe("tool-call-completed shots", () => {
  const running = (): Turn[] => [{ role: "user", text: "go" }, assistant(tool("c1", undefined, { status: "running", result: undefined }))];
  it("stores the transcript screenshots on the block", () => {
    const turns = applyEvent(running(), { type: "tool-call-completed", callId: "c1", name: "Computer", status: "completed", result: "Clicked (1, 1)", shots: [shot("Clicked (1, 1)")] });
    const block = (turns[1] as AssistantTurn).blocks[0] as ToolBlock;
    expect(block.shots).toEqual([shot("Clicked (1, 1)")]);
    expect(block.result).toBe("Clicked (1, 1)");
  });
  it("keeps earlier shots when a duplicate completion carries none, and tools without shots stay clean", () => {
    let turns = applyEvent(running(), { type: "tool-call-completed", callId: "c1", name: "Computer", status: "completed", result: "r", shots: [shot("a")] });
    turns = applyEvent(turns, { type: "tool-call-completed", callId: "c1", name: "Computer", status: "completed", result: "r2" });
    expect(((turns[1] as AssistantTurn).blocks[0] as ToolBlock).shots).toEqual([shot("a")]);
    const plain = applyEvent(running(), { type: "tool-call-completed", callId: "c1", name: "Read", status: "completed", result: "text" });
    expect(((plain[1] as AssistantTurn).blocks[0] as ToolBlock).shots).toBeUndefined();
  });
  it("applies to nested block lists as well", () => {
    const blocks = applyToBlocks([tool("c9", undefined, { status: "running" })], { type: "tool-call-completed", callId: "c9", name: "Computer", status: "completed", result: "r", shots: [shot("n")] });
    expect((blocks[0] as ToolBlock).shots).toEqual([shot("n")]);
  });
});

describe("stripShotsForStorage", () => {
  it("removes every screenshot from turns that are written to disk, whatever their number", () => {
    const turns: Turn[] = [{ role: "user", text: "go" }, assistant(tool("c1", [shot("a")]), tool("c2", [shot("b")], { subBlocks: [tool("c3", [shot("c")])] }))];
    const stored = stripShotsForStorage(turns);
    expect(JSON.stringify(stored)).not.toContain("data:image");
    expect(shotsOf(stored)).toEqual([0, 0]);
    expect(((stored[1] as AssistantTurn).blocks[0] as ToolBlock).result).toContain("[screenshot not retained]");
    // the live transcript in memory keeps them
    expect(shotsOf(turns)).toEqual([1, 1]);
  });
  it("returns the same array when there is nothing to strip", () => {
    const turns: Turn[] = [{ role: "user", text: "go" }, assistant(tool("c1"))];
    expect(stripShotsForStorage(turns)).toBe(turns);
  });
});

describe("trimShots", () => {
  const many = (n: number): Turn[] => [{ role: "user", text: "go" }, assistant(...Array.from({ length: n }, (_, i) => tool(`c${i}`, [shot(`s${i}`)])))];
  it("returns the same array when within the limit", () => {
    const turns = many(5);
    expect(trimShots(turns, 24)).toBe(turns);
    expect(trimShots(turns, 5)).toBe(turns);
  });
  it("keeps the newest screenshots and annotates the dropped ones", () => {
    const trimmed = trimShots(many(30), 24);
    const counts = shotsOf(trimmed);
    expect(counts.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(counts.slice(6)).toEqual(Array(24).fill(1));
    const first = (trimmed[1] as AssistantTurn).blocks[0] as ToolBlock;
    expect(first.shots).toBeUndefined();
    expect(first.result).toBe("ok\n[screenshot not retained]");
    expect(first.callId).toBe("c0");
  });
  it("is idempotent, never mutates its input and never double-annotates", () => {
    const turns = many(30);
    const once = trimShots(turns, 24);
    expect(shotsOf(turns).filter(Boolean)).toHaveLength(30);
    expect(trimShots(once, 24)).toBe(once);
    const twice = trimShots(once, 10);
    expect(shotsOf(twice).filter(Boolean)).toHaveLength(10);
    expect(((twice[1] as AssistantTurn).blocks[0] as ToolBlock).result).toBe("ok\n[screenshot not retained]");
  });
  it("counts across turns and subagent blocks, oldest first", () => {
    const nested = tool("sub", undefined, { subBlocks: [tool("n1", [shot("n1")]), tool("n2", [shot("n2")])] });
    const turns: Turn[] = [assistant(tool("a", [shot("a")])), { role: "user", text: "x" }, assistant(nested, tool("b", [shot("b")]))];
    const trimmed = trimShots(turns, 2);
    expect(((trimmed[0] as AssistantTurn).blocks[0] as ToolBlock).shots).toBeUndefined();
    const sub = ((trimmed[2] as AssistantTurn).blocks[0] as ToolBlock).subBlocks as ToolBlock[];
    expect(sub.map(b => b.shots?.length ?? 0)).toEqual([0, 1]);
    expect(((trimmed[2] as AssistantTurn).blocks[1] as ToolBlock).shots).toHaveLength(1);
  });
  it("treats keep=0 as drop everything", () => {
    expect(shotsOf(trimShots(many(3), 0))).toEqual([0, 0, 0]);
  });
});
