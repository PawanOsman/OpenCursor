/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { effectiveComputerUse } from "./session";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "./types";
import { isFullAccess } from "./policy";

const global = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, ...patch });

describe("effectiveComputerUse", () => {
  it("the master switch is a hard gate whatever the session says", () => {
    expect(effectiveComputerUse(global({ enabled: false }), { enabled: true }).enabled).toBe(false);
    expect(effectiveComputerUse(global({ enabled: false }), undefined).enabled).toBe(false);
  });
  it("a session that turned it off disables the tool even with the master on; a legacy session follows the master", () => {
    expect(effectiveComputerUse(global(), { enabled: false }).enabled).toBe(false);
    expect(effectiveComputerUse(global(), { enabled: true }).enabled).toBe(true);
    expect(effectiveComputerUse(global(), undefined).enabled).toBe(true);
    expect(effectiveComputerUse(global(), {}).enabled).toBe(true);
  });
  it("the session approval overrides the global default for that session only", () => {
    const g = global({ approval: "ask" });
    expect(effectiveComputerUse(g, { enabled: true, approval: "auto" }).approval).toBe("auto");
    expect(effectiveComputerUse(g, { enabled: true }).approval).toBe("ask");
    expect(g.approval).toBe("ask");
  });
  it("Full access needs the session confirmation and is never inherited from the global config", () => {
    const g = global({ approval: "full", fullAccessAcknowledged: true });
    expect(isFullAccess(effectiveComputerUse(g, { enabled: true, approval: "full" }))).toBe(false);
    expect(effectiveComputerUse(g, { enabled: true, approval: "full" }).approval).toBe("ask");
    expect(isFullAccess(effectiveComputerUse(g, { enabled: true, approval: "full", fullConfirmed: true }))).toBe(true);
    // A session on a restricted mode is not made Full by a global Full.
    expect(effectiveComputerUse(g, { enabled: true, approval: "ask" }).approval).toBe("ask");
    // A legacy session follows the global config exactly like before.
    expect(isFullAccess(effectiveComputerUse(g, undefined))).toBe(true);
    expect(isFullAccess(effectiveComputerUse(global({ approval: "full", fullAccessAcknowledged: false }), undefined))).toBe(false);
  });
  it("never mutates its arguments", () => {
    const g = global({ approval: "full", fullAccessAcknowledged: true });
    const s = { enabled: true, approval: "auto" as const };
    const gCopy = structuredClone(g), sCopy = structuredClone(s);
    effectiveComputerUse(g, s);
    expect(g).toEqual(gCopy);
    expect(s).toEqual(sCopy);
  });
});
