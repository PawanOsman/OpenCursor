/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AGENT_RULE_TYPES, agentRulesOf } from "@opencursor/core/shared/sessionSettings";
import { DEFAULT_APPROVAL } from "../../settings/features";
import { APPROVAL_ACTIONS, ApprovalRulesEditor, approvalActionsFor } from "./ApprovalRulesEditor";

const cards = (policy: Parameters<typeof approvalActionsFor>[0]) => renderToStaticMarkup(React.createElement(ApprovalRulesEditor, { policy, onChange: () => undefined })).split('class="feature-card"').length - 1;

it("the editor knows every session rule type, plus only the global conversation rule", () => {
  const types = APPROVAL_ACTIONS.map((a) => a.type);
  expect(types.filter((type) => type !== "conversation").sort()).toEqual([...AGENT_RULE_TYPES].sort());
  expect(types).toContain("conversation");
  expect(APPROVAL_ACTIONS.find((a) => a.type === "conversation")?.listsSupported).toBe(false);
});

it("a session rule set gets exactly the cards of its own types: no conversation card whose value would be dropped", () => {
  const session = agentRulesOf(DEFAULT_APPROVAL);
  expect(approvalActionsFor(session).map((a) => a.type).sort()).toEqual([...AGENT_RULE_TYPES].sort());
  expect(cards(session)).toBe(6);
  expect(renderToStaticMarkup(React.createElement(ApprovalRulesEditor, { policy: session, onChange: () => undefined }))).not.toContain("Other Conversations");
});

it("the Settings policy gets every card, the conversation rule included (never the computer rule)", () => {
  expect(approvalActionsFor(DEFAULT_APPROVAL).map((a) => a.type)).toEqual(APPROVAL_ACTIONS.map((a) => a.type));
  expect(cards(DEFAULT_APPROVAL)).toBe(7);
  expect(renderToStaticMarkup(React.createElement(ApprovalRulesEditor, { policy: DEFAULT_APPROVAL, onChange: () => undefined }))).toContain("Other Conversations");
});
