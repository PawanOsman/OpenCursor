/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { REORDER_MIME, isReorderDrag } from "./dragKinds";

describe("isReorderDrag", () => {
  it("recognises our reorder drags by their type and ignores files, text and missing data", () => {
    expect(isReorderDrag({ dataTransfer: { types: ["text/plain", REORDER_MIME] } })).toBe(true);
    expect(isReorderDrag({ dataTransfer: { types: ["Files"] } })).toBe(false);
    expect(isReorderDrag({ dataTransfer: { types: ["text/uri-list", "text/plain"] } })).toBe(false);
    expect(isReorderDrag({ dataTransfer: null })).toBe(false);
    expect(isReorderDrag({})).toBe(false);
  });
});
