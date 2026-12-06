/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPROVAL, actionTypesForCall, evaluateApproval, subjectFor, type ApprovalPolicy } from "./approvalPolicy";
import { setBrowserHost } from "./browser/registry";
import type { BrowserHost } from "./browser/types";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));

const host = (target: ReturnType<BrowserHost["targetOf"]>): BrowserHost => ({
  enabled: () => true, run: async () => ({ output: "" }), targetOf: () => target, checkDomain: () => ({ allowed: true }),
  readElement: async () => undefined, endRun: () => undefined, settings: async () => undefined,
});
const review: ApprovalPolicy = { ...DEFAULT_APPROVAL, web: { mode: "review", allowlist: [], denylist: [] } };

afterEach(() => setBrowserHost(undefined));

describe("Browser approvals", () => {
  it("keeps plain observe actions ungated but gates reading a user tab", () => {
    setBrowserHost(host({ url: "https://mail.example.com/", origin: "https://mail.example.com" }));
    expect(actionTypesForCall("Browser", { action: "get_html" })).toEqual([]);
    setBrowserHost(host({ url: "https://mail.example.com/", origin: "https://mail.example.com", userTab: true }));
    for (const action of ["get_html", "network_body", "select_tab", "snapshot", "screenshot", "get_text"]) expect(actionTypesForCall("Browser", { action })).toEqual(["web"]);
  });
  it("shows every distinct batch url in the subject", () => {
    setBrowserHost(host({ url: "https://a.com/", urls: ["https://a.com/", "https://b.com/"] }));
    expect(subjectFor("web", "Browser", { action: "batch", steps: [] })).toBe("https://a.com/ https://b.com/");
    expect(evaluateApproval(review, "Browser", { action: "batch", steps: [] })).toBe("ask");
  });
  it("asks in review mode for evaluate, cookie writes and downloads, not for a plain click", () => {
    setBrowserHost(host({ url: "https://a.com/" }));
    for (const input of [{ action: "evaluate" }, { action: "cookies", op: "set" }, { action: "downloads" }, { action: "pdf" }]) expect(evaluateApproval(review, "Browser", input), JSON.stringify(input)).toBe("ask");
    // Cookies (even reads) and uploads can carry credentials out, so review mode always asks for them.
    expect(evaluateApproval(review, "Browser", { action: "cookies", op: "get" })).toBe("ask");
    expect(evaluateApproval(review, "Browser", { action: "upload_file", paths: ["/tmp/a"] })).toBe("ask");
    expect(evaluateApproval(review, "Browser", { action: "click" })).toBe("allow");
  });
});
