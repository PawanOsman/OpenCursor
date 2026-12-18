/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { AssistantBlock, ToolBlock, Turn } from "./types";
import { reuseTurns, sameListMap, sameTurn } from "./turnReuse";

const tool = (partial: Partial<ToolBlock> & Pick<ToolBlock, "callId" | "name">): ToolBlock => ({ kind: "tool", input: {}, status: "completed", ...partial });
const assistant = (...blocks: AssistantBlock[]): Turn => ({ role: "assistant", blocks, startedAt: 1, endedAt: 2, durationMs: 1 });
const user = (text: string): Turn => ({ role: "user", text });
/** What crossing the process boundary does: equal content, new objects. */
const sent = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const transcript = (): Turn[] => [
  user("first"),
  assistant({ kind: "thinking", text: "hm", startedAt: 1, endedAt: 2 }, { kind: "text", text: "answer one" },
    tool({ callId: "a", name: "Shell", input: { command: "npm test" }, result: "ok", outcome: { status: "completed", exitCode: 0 } })),
  user("second"),
  assistant(tool({ callId: "t", name: "Task", input: { prompt: "look" }, subStatus: "finished", subBlocks: [{ kind: "text", text: "found it" }] }), { kind: "text", text: "answer two" }),
];

describe("reuseTurns", () => {
  it("keeps every turn object and appends only the new tail", () => {
    const current = transcript();
    const incoming = [...sent(current), user("third")];
    const merged = reuseTurns(current, incoming);
    expect(merged).toHaveLength(5);
    current.forEach((turn, index) => expect(merged[index]).toBe(turn));
    expect(merged[4]).toBe(incoming[4]);
  });

  it("returns the current array itself when nothing differs", () => {
    const current = transcript();
    expect(reuseTurns(current, sent(current))).toBe(current);
  });

  it("takes the host's turn wherever the content differs, and only there", () => {
    const current = transcript();
    const incoming = sent(current);
    (incoming[1] as { blocks: AssistantBlock[] }).blocks[1] = { kind: "text", text: "answer ONE" }; // same length, other text
    const merged = reuseTurns(current, incoming);
    expect(merged[0]).toBe(current[0]);
    expect(merged[1]).toBe(incoming[1]);
    expect(merged[2]).toBe(current[2]);
    expect(merged[3]).toBe(current[3]);
  });

  it("sees a change inside a tool call: result, status, input, nested blocks, workflow agents", () => {
    const base = transcript();
    const change = (edit: (turns: Turn[]) => void) => { const next = sent(base); edit(next); return reuseTurns(base, next); };
    const blocksOf = (turns: Turn[], index: number) => (turns[index] as { blocks: AssistantBlock[] }).blocks;
    expect(change(t => { (blocksOf(t, 1)[2] as ToolBlock).result = "no"; })[1]).not.toBe(base[1]);
    expect(change(t => { (blocksOf(t, 1)[2] as ToolBlock).status = "error"; })[1]).not.toBe(base[1]);
    expect(change(t => { (blocksOf(t, 1)[2] as ToolBlock).input = { command: "npm tesT" }; })[1]).not.toBe(base[1]);
    expect(change(t => { (blocksOf(t, 1)[2] as ToolBlock).outcome = { status: "completed", exitCode: 1 }; })[1]).not.toBe(base[1]);
    expect(change(t => { (blocksOf(t, 3)[0] as ToolBlock).subBlocks = [{ kind: "text", text: "found IT" }]; })[3]).not.toBe(base[3]);
    expect(change(t => { (blocksOf(t, 3)[0] as ToolBlock).workflowAgents = { "t.w1": tool({ callId: "t.w1", name: "Task" }) }; })[3]).not.toBe(base[3]);
    expect(change(t => { (t[1] as { durationMs?: number }).durationMs = 99; })[1]).not.toBe(base[1]);
  });

  it("drops turns the host no longer has (a resend from an earlier message)", () => {
    const current = transcript();
    const incoming = [...sent(current.slice(0, 2)), user("second, edited")];
    const merged = reuseTurns(current, incoming);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toBe(current[0]);
    expect(merged[1]).toBe(current[1]);
    expect(merged[2]).toBe(incoming[2]);
  });

  it("replaces everything when the conversation is another one", () => {
    const current = transcript();
    const incoming = [user("other"), assistant({ kind: "text", text: "other answer" })];
    expect(reuseTurns(current, incoming)).toEqual(incoming);
    expect(reuseTurns([], incoming)).toEqual(incoming);
  });

  it("tells user turns apart by text, attachments and how they were sent", () => {
    const withImage: Turn = { role: "user", text: "look", attachments: [{ id: "1", name: "a.png", mime: "image/png", data: "data:AAAA", kind: "image" }] };
    expect(sameTurn(withImage, sent(withImage))).toBe(true);
    expect(sameTurn(withImage, { role: "user", text: "look" })).toBe(false);
    expect(sameTurn(withImage, { ...withImage, attachments: [{ ...withImage.attachments![0], id: "2" }] })).toBe(false);
    expect(sameTurn(user("a"), { role: "user", text: "a", model: "m" })).toBe(false);
    expect(sameTurn(user("a"), assistant())).toBe(false);
  });

  it("stays cheap on a long conversation", () => {
    const long: Turn[] = [];
    for (let index = 0; index < 400; index++) {
      long.push(user("question " + index));
      long.push(assistant({ kind: "text", text: "x".repeat(4000) + index }, ...Array.from({ length: 8 }, (_, n) => tool({ callId: `${index}.${n}`, name: "Read", input: { path: "src/file" + n }, result: "y".repeat(2000) }))));
    }
    const incoming = [...sent(long), user("next")];
    const started = performance.now();
    const merged = reuseTurns(long, incoming);
    const elapsed = performance.now() - started;
    expect(merged.slice(0, long.length).every((turn, index) => turn === long[index])).toBe(true);
    // 800 turns with 3200 tool calls and about 8 MB of text: a few milliseconds; the bound only catches a quadratic mistake.
    expect(elapsed).toBeLessThan(500);
  });
});

describe("sameListMap", () => {
  it("compares keys and items by identity", () => {
    const a = { id: 1 }, b = { id: 2 };
    expect(sameListMap({ x: [a, b] }, { x: [a, b] })).toBe(true);
    expect(sameListMap({}, {})).toBe(true);
    expect(sameListMap({ x: [a] }, { x: [a, b] })).toBe(false);
    expect(sameListMap({ x: [a] }, { y: [a] })).toBe(false);
    expect(sameListMap({ x: [a] }, { x: [{ id: 1 }] })).toBe(false);
    expect(sameListMap({ x: [a] }, { x: [a], y: [b] })).toBe(false);
  });
});
