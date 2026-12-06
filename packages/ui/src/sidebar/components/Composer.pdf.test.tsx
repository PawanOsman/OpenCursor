/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn(), getState: vi.fn(), setState: vi.fn() } }));
import { pdfReferenceAttachment } from "./Composer";

describe("PDF attachments", () => {
  it("become a text reference to the file path for the Read tool", () => {
    const a = pdfReferenceAttachment("spec.pdf", "C:\docs\spec.pdf");
    expect(a).toMatchObject({ name: "spec.pdf", mime: "application/pdf", kind: "text" });
    expect(a.data).toContain("C:\docs\spec.pdf");
    expect(a.data).toContain("Read tool");
  });
});
