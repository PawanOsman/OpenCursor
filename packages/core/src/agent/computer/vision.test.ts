/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { MODEL_CAPABILITIES, getCapabilitiesForModel } from "../oauth/protocols/providers/capabilities";
import { modelVision } from "./vision";

describe("modelVision", () => {
  it("is true for listed vision models, with or without a vendor prefix", () => {
    expect(modelVision("claude-sonnet-5-5")).toBe(true);
    expect(modelVision("anthropic/claude-sonnet-5-5")).toBe(true);
  });
  it("is false for a listed text-only model", () => {
    const textOnly = Object.keys(MODEL_CAPABILITIES).find((id) => getCapabilitiesForModel(null, id).vision === false);
    expect(textOnly, "the capability table lists a text-only model").toBeDefined();
    expect(modelVision(textOnly!)).toBe(false);
  });
  it("is unknown (assume capable) for models the table does not list", () => {
    expect(modelVision("my-private-model-9000")).toBeUndefined();
    expect(modelVision("")).toBeUndefined();
    expect(modelVision(undefined as unknown as string)).toBeUndefined();
  });
});
