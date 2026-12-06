/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ComputerAuditEntry } from "@opencursor/core/agent/computer/types";
import { AuditLog, sanitizeEntry, verifyAuditChain } from "./audit";

const entry = (over: Partial<ComputerAuditEntry> = {}): ComputerAuditEntry => ({ at: 1000, action: "left_click", summary: "left_click (1, 2)", result: "ok", durationMs: 12, ...over });

describe("sanitizeEntry", () => {
  it("replaces typed text with its length unless logTypedText is on", () => {
    expect(sanitizeEntry(entry({ action: "type", summary: "type \"hunter2\"" }), false).summary).toBe("type [7 chars]");
    expect(sanitizeEntry(entry({ action: "type", summary: "type [12 chars]" }), false).summary).toBe("type [12 chars]");
    expect(sanitizeEntry(entry({ action: "type", summary: "type hunter2 now" }), false).summary).toBe("type [text]");
    expect(sanitizeEntry(entry({ action: "type", summary: "type \"hello\"" }), true).summary).toBe("type \"hello\"");
  });
  it("never keeps clipboard text, even with logTypedText", () => {
    expect(sanitizeEntry(entry({ action: "write_clipboard", summary: "write_clipboard secret" }), true).summary).toBe("write_clipboard [text]");
    expect(sanitizeEntry(entry({ action: "write_clipboard", summary: "write_clipboard [5 chars]" }), true).summary).toBe("write_clipboard [5 chars]");
  });
  it("bounds fields, strips control characters and normalises junk", () => {
    const s = sanitizeEntry(entry({ summary: "a".repeat(1000) + "\u0000\n", title: "t\u0007itle", detail: "d".repeat(900), app: "x".repeat(500), result: "weird" as never, durationMs: Number.NaN }), false);
    expect(s.summary.length).toBe(300);
    expect(s.title).toBe("t itle");
    expect(s.detail!.length).toBe(400);
    expect(s.app!.length).toBe(200);
    expect(s.result).toBe("ok");
    expect(s.durationMs).toBe(0);
  });
});

describe("AuditLog", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-audit-")); file = path.join(dir, "sub", "audit.jsonl"); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it("appends, lists newest first and clears", async () => {
    const log = new AuditLog({ file });
    for (let i = 1; i <= 3; i++) log.append(entry({ at: i, summary: `step ${i}` }));
    const list = await log.list();
    expect(list.map(e => e.summary)).toEqual(["step 3", "step 2", "step 1"]);
    expect((await log.list(2)).length).toBe(2);
    await log.clear();
    expect(await log.list()).toEqual([]);
    log.append(entry({ summary: "after clear" }));
    expect((await log.list()).map(e => e.summary)).toEqual(["after clear"]);
  });

  it("keeps only the newest entries when the line limit is exceeded", async () => {
    const log = new AuditLog({ file, maxEntries: 5 });
    for (let i = 1; i <= 12; i++) log.append(entry({ at: i, summary: `s${i}` }));
    const list = await log.list();
    expect(list.map(e => e.summary)).toEqual(["s12", "s11", "s10", "s9", "s8"]);
    const raw = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean);
    expect(raw.length).toBeLessThanOrEqual(6);
  });

  it("does not rewrite the file on every append once it is full", async () => {
    const log = new AuditLog({ file, maxEntries: 20 });
    for (let i = 1; i <= 21; i++) log.append(entry({ at: i, summary: `s${i}` }));
    await log.flush();
    // One past the limit is kept in the file (no rewrite yet); the list still returns only the newest 20.
    expect((await fs.readFile(file, "utf8")).split("\n").filter(Boolean).length).toBe(21);
    expect((await log.list(500)).length).toBe(20);
    for (let i = 22; i <= 23; i++) log.append(entry({ at: i, summary: `s${i}` }));
    await log.flush();
    expect((await fs.readFile(file, "utf8")).split("\n").filter(Boolean).length).toBe(20);
    expect((await log.list())[0].summary).toBe("s23");
  });

  it("rotates on file size too", async () => {
    const log = new AuditLog({ file, maxBytes: 2000, maxEntries: 500 });
    for (let i = 0; i < 40; i++) log.append(entry({ at: i, summary: `entry ${i} ${"x".repeat(40)}` }));
    await log.flush();
    expect((await fs.stat(file)).size).toBeLessThan(2600);
    expect((await log.list())[0].summary.startsWith("entry 39")).toBe(true);
  });

  it("skips corrupt lines and survives a missing file", async () => {
    const log = new AuditLog({ file });
    expect(await log.list()).toEqual([]);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(entry({ summary: "good" }))}\n{not json\n\n{"at":"x"}\n`);
    expect((await log.list()).map(e => e.summary)).toEqual(["good"]);
  });

  it("serialises concurrent appends without losing entries", async () => {
    const log = new AuditLog({ file });
    for (let i = 0; i < 50; i++) log.append(entry({ at: i, summary: `c${i}` }));
    expect((await log.list(100)).length).toBe(50);
  });

  it("redacts typed text through the logTypedText callback at append time", async () => {
    let on = false;
    const log = new AuditLog({ file, logTypedText: () => on });
    log.append(entry({ action: "type", summary: "type \"secret\"" }));
    on = true;
    log.append(entry({ action: "type", summary: "type \"visible\"", at: 2000 }));
    const list = await log.list();
    expect(list.map(e => e.summary)).toEqual(["type \"visible\"", "type [6 chars]"]);
    expect(JSON.stringify(list)).not.toContain("secret");
  });

  describe("hash chain", () => {
    const text = () => fs.readFile(file, "utf8");
    it("links each line to the one before and verifies", async () => {
      const log = new AuditLog({ file });
      for (let i = 0; i < 5; i++) log.append(entry({ at: i, summary: "c" + i }));
      await log.flush();
      expect(await log.verify()).toEqual({ ok: true, chained: 5, legacy: 0 });
      const lines = (await text()).trim().split("\n");
      expect(JSON.parse(lines[0]).prev).toBe("");
      expect(JSON.parse(lines[1]).prev).toBe(createHash("sha256").update(lines[0]).digest("hex"));
      expect((await log.list())[0]).not.toHaveProperty("prev");
    });
    it("detects an edited, removed or inserted line", async () => {
      const log = new AuditLog({ file });
      for (let i = 0; i < 5; i++) log.append(entry({ at: i, summary: "c" + i }));
      await log.flush();
      const lines = (await text()).trim().split("\n");
      expect(verifyAuditChain(lines.map((l, i) => i === 2 ? l.replace("c2", "cX") : l).join("\n"))).toMatchObject({ ok: false, brokenAt: 4 });
      expect(verifyAuditChain(lines.filter((_, i) => i !== 2).join("\n"))).toMatchObject({ ok: false, brokenAt: 3 });
      expect(verifyAuditChain([...lines.slice(0, 2), lines[1], ...lines.slice(2)].join("\n")).ok).toBe(false);
    });
    it("continues the chain across restarts, rotation and clear", async () => {
      const first = new AuditLog({ file, maxEntries: 10 });
      for (let i = 0; i < 4; i++) first.append(entry({ at: i, summary: "a" + i }));
      await first.flush();
      const second = new AuditLog({ file, maxEntries: 10 });
      for (let i = 0; i < 30; i++) second.append(entry({ at: 10 + i, summary: "b" + i }));
      await second.flush();
      const result = await second.verify();
      expect(result.ok).toBe(true);
      expect((await text()).trim().split("\n").length).toBeLessThan(30);
      await second.clear();
      second.append(entry({ summary: "after clear" }));
      await second.flush();
      expect(await second.verify()).toEqual({ ok: true, chained: 1, legacy: 0 });
    });
    it("accepts old unchained lines before the chain starts", async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(entry({ summary: "old" })) + "\n");
      const log = new AuditLog({ file });
      log.append(entry({ summary: "new" }));
      await log.flush();
      expect(await log.verify()).toEqual({ ok: true, chained: 1, legacy: 1 });
    });
  });
});
