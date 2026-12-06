/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APPROVAL, actionTypeForCall, actionTypeFor, actionTypesForCall, evaluateApproval, subjectFor, subjectsFor, type ApprovalPolicy } from "./approvalPolicy";
import { suggestPattern } from "../ui/sidebar/approvalSuggest";
import { COMPUTER_ACTIONS, COMPUTER_OBSERVE_ACTIONS } from "./computer/types";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));

const policy = (mode: "ask" | "allow" | "review" | "deny"): ApprovalPolicy => ({ ...DEFAULT_APPROVAL, computer: { mode, allowlist: [], denylist: [] } });
const input = (action: string, extra: object = {}) => ({ action, ...extra });

describe("Computer approvals", () => {
  it("judges each step of a batch against deny and allow rules", () => {
    const deny: ApprovalPolicy = { ...DEFAULT_APPROVAL, computer: { mode: "allow", allowlist: [], denylist: ["Press ctrl+w*"] } };
    const steps = Array.from({ length: 7 }, () => ({ action: "left_click", coordinate: [1, 1] }));
    expect(evaluateApproval(deny, "Computer", input("batch", { actions: [...steps, { action: "key", text: "ctrl+w" }] }))).toBe("deny");
    expect(evaluateApproval(deny, "Computer", input("batch", { actions: steps }))).toBe("allow");
    expect(subjectsFor("computer", "Computer", input("batch", { actions: steps }))).toHaveLength(7);
  });
  it("defaults to asking and maps the tool to the computer action type", () => {
    expect(DEFAULT_APPROVAL.computer.mode).toBe("ask");
    expect(actionTypeFor("Computer")).toBe("computer");
    expect(actionTypeForCall("Computer", input("left_click", { coordinate: [1, 1] }))).toBe("computer");
  });
  it("never raises a card for actions that only look", () => {
    for (const action of COMPUTER_OBSERVE_ACTIONS) {
      expect(actionTypesForCall("Computer", input(action))).toEqual([]);
      expect(actionTypeForCall("Computer", input(action))).toBeUndefined();
      expect(evaluateApproval(policy("ask"), "Computer", input(action))).toBe("allow");
    }
  });
  it("raises a card for every input action in ask mode", () => {
    const acting = COMPUTER_ACTIONS.filter(action => !(COMPUTER_OBSERVE_ACTIONS as readonly string[]).includes(action));
    expect(acting.length).toBeGreaterThan(10);
    for (const action of acting) {
      expect(actionTypesForCall("Computer", input(action))).toEqual(["computer"]);
      expect(evaluateApproval(policy("ask"), "Computer", input(action)), action).toBe("ask");
    }
  });
  it("follows the overlaid mode and treats review as asking", () => {
    expect(evaluateApproval(policy("allow"), "Computer", input("type", { text: "x" }))).toBe("allow");
    expect(evaluateApproval(policy("review"), "Computer", input("key", { text: "enter" }))).toBe("ask");
    expect(evaluateApproval(policy("deny"), "Computer", input("key", { text: "enter" }))).toBe("deny");
  });
  it("treats malformed input as an input action rather than as looking", () => {
    expect(evaluateApproval(policy("ask"), "Computer", undefined)).toBe("ask");
    expect(evaluateApproval(policy("ask"), "Computer", { action: ["screenshot"] })).toBe("ask");
    expect(evaluateApproval(policy("ask"), "Computer", { action: "SCREENSHOT" })).toBe("ask");
  });
  it("uses the human description as the approval subject, with no typed text leaking as a pattern", () => {
    expect(subjectFor("computer", "Computer", input("left_click", { coordinate: [412, 300] }))).toBe("Click (412, 300)");
    expect(subjectsFor("computer", "Computer", input("key", { text: "ctrl+s" }))).toEqual(["Press ctrl+s"]);
    expect(subjectFor("computer", "Computer", input("type", { text: "hello" }))).toBe('Type "hello"');
    expect(suggestPattern("computer", "Computer", "Click (1, 1)")).toBeUndefined();
  });
  it("the computer rule does not affect other action types", () => {
    expect(evaluateApproval(policy("deny"), "Shell", { command: "git status" })).toBe("ask");
    expect(evaluateApproval({ ...policy("ask"), shell: { mode: "allow", allowlist: [], denylist: [] } }, "Shell", { command: "ls" })).toBe("allow");
  });
});
