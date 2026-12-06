/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { expect, it } from "vitest";
import { AGENT_RULE_TYPES } from "@opencursor/core/shared/sessionSettings";
import { APPROVAL_ACTIONS } from "./ApprovalRulesEditor";

it("the editor and the session rules cover exactly the same action types", () => {
  expect(APPROVAL_ACTIONS.map((a) => a.type).sort()).toEqual([...AGENT_RULE_TYPES].sort());
});
