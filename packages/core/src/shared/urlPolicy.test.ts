/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { isHttpUrl } from "./urlPolicy";

describe("isHttpUrl", () => {
  it("accepts https and http on any host", () => {
    for (const url of ["https://api.example.test/v1", "https://192.168.1.5:8443/v1", "http://localhost:11434/v1", "http://api.example.test/v1", "http://192.168.1.5/v1", "http://10.0.0.2:4000", "http://[::1]:3000/v1"]) {
      expect(isHttpUrl(new URL(url)), url).toBe(true);
    }
  });

  it("rejects other schemes", () => {
    for (const url of ["ftp://localhost/x", "file:///tmp/x", "ws://localhost/x", "javascript:alert(1)"]) {
      expect(isHttpUrl(new URL(url)), url).toBe(false);
    }
  });
});
