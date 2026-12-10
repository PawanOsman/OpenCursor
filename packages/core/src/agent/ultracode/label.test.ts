import { describe, expect, it } from "vitest";
import { deriveLabel } from "./runtime";

describe("deriveLabel", () => {
  it("names an agent after its lane, role or task instead of a bare number", () => {
    expect(deriveLabel("COMMON rules.\n\nLANE B: the per-session setting and composer switch. You own: a.ts", "Build", 2)).toBe("The per-session setting and composer switch #2");
    expect(deriveLabel("You are an adversarial REVIEWER of the new code. Lens: x", "Review", 5)).toMatch(/^Adversarial reviewer|^Reviewer/i);
    expect(deriveLabel("Review the auth module for injection bugs.", undefined, 3)).toBe("Review the auth module for injection bugs #3");
    expect(deriveLabel("???", "Gate", 9)).toBe("Gate task #9");
    expect(deriveLabel("", undefined, 1)).toBe("Task #1");
  });
  it("never returns agent N", () => {
    for (const p of ["do it", "x", "Hello world this is a prompt"]) expect(deriveLabel(p, undefined, 4)).not.toMatch(/^agent \d/i);
  });
});
