/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { isHttpsOrLoopback } from "./urlPolicy";

describe("isHttpsOrLoopback", () => {
  it("accepts https anywhere", () => {
    expect(isHttpsOrLoopback(new URL("https://api.example.test/v1"))).toBe(true);
    expect(isHttpsOrLoopback(new URL("https://192.168.1.5:8443/v1"))).toBe(true);
  });

  it("accepts plain http only for loopback hosts", () => {
    for (const url of ["http://localhost:11434/v1", "http://127.0.0.1:8080", "http://[::1]:3000/v1", "http://LOCALHOST/v1"]) {
      expect(isHttpsOrLoopback(new URL(url)), url).toBe(true);
    }
    for (const url of ["http://api.example.test/v1", "http://192.168.1.5/v1", "http://127.0.0.1.example.test/v1", "http://localhost.example.test/v1", "http://0.0.0.0/v1"]) {
      expect(isHttpsOrLoopback(new URL(url)), url).toBe(false);
    }
  });

  it("rejects other schemes", () => {
    for (const url of ["ftp://localhost/x", "file:///tmp/x", "ws://localhost/x", "javascript:alert(1)"]) {
      expect(isHttpsOrLoopback(new URL(url)), url).toBe(false);
    }
  });
});
