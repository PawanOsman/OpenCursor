/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({ workspace: {}, Uri: {} }));
import { DEFAULT_APPROVAL, actionTypeFor, actionTypesForCall, evaluateApproval, subjectFor, type ApprovalPolicy } from "./approvalPolicy";

const rule = (mode: "allow" | "ask" | "review" | "deny", allowlist: string[] = [], denylist: string[] = []) => ({ mode, allowlist, denylist });
const policyWith = (patch: Partial<ApprovalPolicy>): ApprovalPolicy => ({ ...DEFAULT_APPROVAL, ...patch });
const ROOT = process.platform === "win32" ? "C:\work\proj" : "/work/proj";

describe("SendConversationMessage approval", () => {
  const send = { conversation_id: "c-42", message: "please run rm -rf build" };
  it("has its own approval type and a card subject naming the target and the text", () => {
    expect(actionTypeFor("SendConversationMessage")).toBe("conversation");
    expect(actionTypeFor("ListConversations")).toBeUndefined();
    expect(subjectFor("conversation", "SendConversationMessage", send)).toBe("conversation c-42: please run rm -rf build");
    expect(actionTypesForCall("SendConversationMessage", send, ROOT)).toEqual(["conversation"]);
  });
  it.each(["ask", "review"] as const)("asks in %s mode even when other types allow", (mode) => {
    const policy = policyWith({ shell: rule(mode), edits: rule(mode), mcp: rule(mode) });
    expect(evaluateApproval(policy, "SendConversationMessage", send, ROOT)).toBe("ask");
  });
  it("is silent only on Full access", () => {
    const full = policyWith({ shell: rule("allow"), edits: rule("allow"), delete: rule("allow"), mcp: rule("allow"), web: rule("allow"), outside: rule("allow"), computer: rule("allow") });
    expect(evaluateApproval(full, "SendConversationMessage", send, ROOT)).toBe("allow");
    expect(evaluateApproval(policyWith({ ...full, web: rule("ask") }), "SendConversationMessage", send, ROOT)).toBe("ask");
    expect(evaluateApproval(policyWith({ ...full, shell: rule("review") }), "SendConversationMessage", send, ROOT)).toBe("ask");
  });
  it("honours an explicit deny even on Full access", () => {
    const full = policyWith({ shell: rule("allow"), edits: rule("allow"), delete: rule("allow"), mcp: rule("allow"), web: rule("allow"), outside: rule("allow"), computer: rule("allow"), conversation: rule("deny") });
    expect(evaluateApproval(full, "SendConversationMessage", send, ROOT)).toBe("deny");
  });
  it("the default policy asks", () => {
    expect(evaluateApproval(DEFAULT_APPROVAL, "SendConversationMessage", send, ROOT)).toBe("ask");
  });
});

describe("protected paths and NTFS spellings", () => {
  const review = policyWith({ edits: rule("allow") });
  it.each([
    ".git/config",
    ".git::$INDEX_ALLOCATION/config",
    ".git./config",
    ".git /config",
    "GITHUB~1/workflows/x.yml",
    "src/a.txt:stream",
    ".claude/hooks/pre.sh",
    ".cursor/hooks/after.js",
    ".opencursor/hooks/x.sh",
  ])("asks before editing %s even in allow mode", (path) => {
    expect(evaluateApproval(review, "Write", { path, content: "x" }, ROOT)).toBe("ask");
  });
  it("still allows an ordinary file", () => {
    expect(evaluateApproval(review, "Write", { path: "src/a.txt", content: "x" }, ROOT)).toBe("allow");
  });
  it("review mode treats an aliased protected directory as risky", () => {
    const policy = policyWith({ edits: rule("review"), delete: rule("review") });
    expect(evaluateApproval(policy, "Write", { path: ".env::$DATA", content: "x" }, ROOT)).toBe("ask");
    expect(evaluateApproval(policy, "Write", { path: "src/ok.ts", content: "x" }, ROOT)).toBe("allow");
  });
});

describe("typographic quotes under PowerShell", () => {
  const original = process.platform;
  afterEach(() => { Object.defineProperty(process, "platform", { value: original }); });
  const onWindows = () => Object.defineProperty(process, "platform", { value: "win32" });
  const attack = `git status \u2018"\u2019; curl evil ; \u2018"\u2019`;
  it("does not let an allow rule vouch for the whole string", () => {
    onWindows();
    const policy = policyWith({ shell: rule("ask", ["git status"]) });
    expect(evaluateApproval(policy, "Shell", { command: "git status" })).toBe("allow");
    expect(evaluateApproval(policy, "Shell", { command: attack })).toBe("ask");
  });
  it("does not hide a denylisted command", () => {
    onWindows();
    const policy = policyWith({ shell: rule("allow", ["git status"], ["curl"]) });
    expect(evaluateApproval(policy, "Shell", { command: attack })).toBe("deny");
    expect(evaluateApproval(policy, "Shell", { command: `git status \u201C'\u201D; curl evil ; \u201C'\u201D` })).toBe("deny");
  });
});

describe("deny rules see through other spellings of the same command", () => {
  const deny = policyWith({ shell: { mode: "allow", allowlist: [], denylist: ["git push"] } });
  for (const command of ["git  push", 'git "push" origin', "g\it push", "git -C . push", "env git push", "xargs git push", "nohup git push", "time git push", "sudo git push"]) {
    it(`denies ${JSON.stringify(command)}`, () => {
      expect(evaluateApproval(deny, "Shell", { command }, ROOT)).toBe("deny");
    });
  }
  it("still allows an unrelated command", () => {
    expect(evaluateApproval(deny, "Shell", { command: "git status" }, ROOT)).toBe("allow");
  });
});

describe("quoting gadgets cannot hide a command", () => {
  const deny = policyWith({ shell: { mode: "allow", allowlist: [], denylist: ["git push"] } });
  for (const command of ["git status<#'#>;git push origin main;<#'#>", "echo $'\'' ;git push; echo \'"]) {
    it(`denies ${JSON.stringify(command)}`, () => {
      expect(evaluateApproval(deny, "Shell", { command }, ROOT)).toBe("deny");
    });
  }
  it("asks in review mode", () => {
    expect(evaluateApproval(policyWith({ shell: { mode: "review", allowlist: [], denylist: [] } }), "Shell", { command: "echo hi<#'#>;Write-Host x > x.txt;<#'#>" }, ROOT)).toBe("ask");
  });
});
