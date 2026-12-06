/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */
// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { VerificationSnapshot } from "@opencursor/core/agent/verification";
import { VerificationCard, checkOutcome, splitChecks } from "./VerificationCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(summary: VerificationSnapshot): HTMLElement {
  const host = document.createElement("div");
  act(() => { createRoot(host).render(<VerificationCard summary={summary} />); });
  return host;
}

const failing: VerificationSnapshot = {
  status: "checks-failed", revision: 2, changedPaths: ["src/a.ts", "src/b.ts"],
  checks: [
    { command: "pnpm lint", revision: 1, status: "completed", exitCode: 0, at: 1 },
    { command: "pnpm test", revision: 2, status: "failed", exitCode: 1, at: 2, tail: "FAIL src/a.test.ts\nexpected 1 to be 2" },
    { command: "pnpm tsc", revision: 2, status: "completed", exitCode: 0, at: 3 },
  ],
};

describe("VerificationCard", () => {
  it("says what failed in the closed card and shows why when opened", () => {
    const host = render(failing);
    const text = host.textContent ?? "";
    expect(text).toContain("Checks failed");
    expect(text).toContain("1 of 2 checks failed");
    expect(text).toContain("2 changed files");
    expect(host.querySelector(".vc-failed-line")?.textContent).toContain("pnpm test");
    expect(host.querySelector(".vc-tail")?.textContent).toContain("expected 1 to be 2");
  });
  it("lists failing checks first and marks runs from before later edits", () => {
    const rows = [...render(failing).querySelectorAll(".vc-list")[0].querySelectorAll(".vc-command")].map((node) => node.textContent);
    expect(rows).toEqual(["pnpm test", "pnpm tsc"]);
    expect(render(failing).querySelector(".vc-row.old")?.textContent).toContain("before later edits");
  });
  it("explains a change nobody checked", () => {
    const host = render({ status: "untested", revision: 1, changedPaths: ["a.ts"], checks: [] });
    expect(host.textContent).toContain("Not verified");
    expect(host.textContent).toContain("did not run a test, lint, type-check or build");
  });
  it("derives outcomes and keeps only the latest run of a command as current", () => {
    expect(checkOutcome({ command: "x", revision: 1, status: "timed_out", at: 1 })).toBe("failed");
    expect(checkOutcome({ command: "x", revision: 1, status: "completed", exitCode: 0, at: 1 })).toBe("passed");
    const { current } = splitChecks({ status: "checks-passed", revision: 1, changedPaths: [], checks: [
      { command: "t", revision: 1, status: "failed", exitCode: 1, at: 1 }, { command: "t", revision: 1, status: "completed", exitCode: 0, at: 2 }] });
    expect(current).toHaveLength(1);
    expect(checkOutcome(current[0])).toBe("passed");
  });
});
