/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { tokenFromInput } from "./loginToken";

describe("tokenFromInput", () => {
  it("takes the token as typed, or out of a pasted sign-in link", () => {
    const token = "abcDEF123_-abcDEF123_-abcDEF123_-abcDEF1234";
    expect(tokenFromInput(`  ${token}\n`)).toBe(token);
    expect(tokenFromInput(`http://127.0.0.1:4317/#token=${token}`)).toBe(token);
    expect(tokenFromInput(`https://x-y-z.trycloudflare.com/#token=${encodeURIComponent(token)}`)).toBe(token);
    expect(tokenFromInput("https://x.trycloudflare.com/#other=1")).toBe("https://x.trycloudflare.com/#other=1");
  });
});
