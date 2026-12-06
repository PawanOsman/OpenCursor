/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshTraeToken } from "./providers.js";

afterEach(() => { vi.unstubAllGlobals(); });

describe("token refresh logging", () => {
  it("does not log the provider's token payload when Trae returns no access token", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ Result: { RefreshToken: "leaked-refresh-token" } }), { status: 200 })));
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    expect(await refreshTraeToken("previous-refresh-token", {}, log)).toBeNull();
    expect(log.error).toHaveBeenCalledWith("TOKEN_REFRESH", "Trae refresh returned no AccessToken");
    expect(JSON.stringify([log.debug.mock.calls, log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])).not.toContain("leaked-refresh-token");
  });
});
