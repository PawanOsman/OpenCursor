/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { createLoginGate } from "./loginGate";

describe("proxy login gate", () => {
  it("stops a repeated challenge for the same request after two answers", () => {
    const g = createLoginGate();
    expect([g.allow("p:1", "http://a/", 0), g.allow("p:1", "http://a/", 1), g.allow("p:1", "http://a/", 2)]).toEqual([true, true, false]);
  });
  it("answers many parallel requests through the same proxy", () => {
    const g = createLoginGate();
    for (let i = 0; i < 30; i++) expect(g.allow("p:1", `http://a/${i}`, i)).toBe(true);
  });
  it("bounds a runaway loop per proxy and recovers after the window or a clear", () => {
    const g = createLoginGate();
    let refused = 0;
    for (let i = 0; i < 100; i++) if (!g.allow("p:1", `http://a/${i}`, i)) refused++;
    expect(refused).toBe(40);
    expect(g.allow("p:1", "http://a/x", 20_000)).toBe(true);
    g.clear();
    expect(g.allow("p:1", "http://a/0", 21_000)).toBe(true);
  });
});
