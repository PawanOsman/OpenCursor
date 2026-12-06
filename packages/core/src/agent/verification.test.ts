/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { VerificationLedger, outputTail } from "./verification";
it("invalidates checks after edits and records rerun evidence", () => {
  const ledger = new VerificationLedger();
  ledger.check("npm test", { status: "completed", exitCode: 0 });
  expect(ledger.snapshot().status).toBe("checks-passed");
  ledger.changedFile("src/a.ts");
  expect(ledger.snapshot().status).toBe("untested");
  ledger.check("npm test", { status: "failed", exitCode: 1 });
  expect(ledger.snapshot().status).toBe("checks-failed");
  ledger.check("npm test", { status: "completed", exitCode: 0 });
  expect(ledger.snapshot().status).toBe("checks-passed");
  expect(ledger.snapshot().checks).toHaveLength(3);
});
it("settles background checks without certifying edits made after they started", () => {
  const ledger = new VerificationLedger();
  ledger.check("npm test", { status: "running", jobId: "job" });
  ledger.settle({ status: "completed", exitCode: 0, jobId: "job" });
  expect(ledger.snapshot().status).toBe("checks-passed");
  ledger.check("npm test", { status: "running", jobId: "job2" });
  ledger.changedFile("new.ts");
  ledger.settle({ status: "completed", exitCode: 0, jobId: "job2" });
  expect(ledger.snapshot().status).toBe("untested");
});

describe("outputTail", () => {
  it("keeps the last lines without color codes and only for checks that did not pass", () => {
    const noisy = "\u001b[31mFAIL\u001b[0m a\nok\n\n" + "x\n".repeat(10) + "last line";
    const tail = outputTail(noisy)!;
    expect(tail.split("\n")).toHaveLength(6);
    expect(tail.endsWith("last line")).toBe(true);
    expect(tail).not.toContain("\u001b");
    const ledger = new VerificationLedger();
    ledger.check("pnpm test", { status: "failed", exitCode: 1 }, "boom");
    ledger.check("pnpm lint", { status: "completed", exitCode: 0 }, "all good");
    const [failed, passed] = ledger.snapshot().checks;
    expect(failed.tail).toBe("boom");
    expect(passed.tail).toBeUndefined();
  });
});
