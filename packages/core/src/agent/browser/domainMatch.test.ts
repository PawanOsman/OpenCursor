/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { checkDomain, inCidr, isLoopbackHost, isPrivateNetworkHost, matchesPattern } from "./domainMatch";

describe("matchesPattern", () => {
  it("matches hosts, wildcards, ports, schemes and CIDR", () => {
    expect(matchesPattern("example.com", "https://example.com/a")).toBe(true);
    expect(matchesPattern("example.com", "https://sub.example.com/")).toBe(false);
    expect(matchesPattern("*.example.com", "https://a.b.example.com/")).toBe(true);
    expect(matchesPattern("*.example.com", "https://example.com/")).toBe(true);
    expect(matchesPattern("*.example.com", "https://badexample.com/")).toBe(false);
    expect(matchesPattern("http://localhost:*", "http://localhost:5173/x")).toBe(true);
    expect(matchesPattern("http://localhost:*", "https://localhost/")).toBe(false);
    expect(matchesPattern("localhost:3000", "http://localhost:3000/")).toBe(true);
    expect(matchesPattern("localhost:3000", "http://localhost:3001/")).toBe(false);
    expect(matchesPattern("10.0.0.0/8", "http://10.1.2.3/")).toBe(true);
    expect(matchesPattern("10.0.0.0/8", "http://11.1.2.3/")).toBe(false);
  });
  it("computes CIDR ranges", () => {
    expect(inCidr("192.168.1.5", "192.168.0.0/16")).toBe(true);
    expect(inCidr("172.32.0.1", "172.16.0.0/12")).toBe(false);
    expect(inCidr("nothost", "10.0.0.0/8")).toBe(false);
  });
});

describe("IPv4-mapped IPv6", () => {
  const deny = { mode: "allowAllExceptDenied" as const, allow: [], deny: [], privateNetworks: "deny" as const };
  it("treats mapped private, metadata and loopback literals like their IPv4 form", () => {
    for (const host of ["[::ffff:a9fe:a9fe]", "[::ffff:a00:1]", "[::ffff:169.254.169.254]"]) expect(checkDomain("http://" + host + "/", deny).allowed, host).toBe(false);
    expect(isLoopbackHost("[::ffff:7f00:1]")).toBe(true);
    expect(isPrivateNetworkHost("[::ffff:7f00:1]")).toBe(false);
    expect(isLoopbackHost("[::]")).toBe(true);
    expect(checkDomain("http://[::ffff:808:808]/", deny).allowed).toBe(true);
  });
});

describe("checkDomain", () => {
  const base = { mode: "allowAllExceptDenied" as const, allow: [], deny: [], privateNetworks: "ask" as const };
  it("allows by default, denies listed, rejects non-http", () => {
    expect(checkDomain("https://example.com", base).allowed).toBe(true);
    expect(checkDomain("https://evil.com", { ...base, deny: ["evil.com"] })).toMatchObject({ allowed: false });
    expect(checkDomain("file:///etc/passwd", base).allowed).toBe(false);
    expect(checkDomain("javascript:1", base).allowed).toBe(false);
  });
  it("localhost is allowed, other private ranges follow the setting", () => {
    expect(checkDomain("http://localhost:3000", base)).toEqual({ allowed: true });
    expect(checkDomain("http://192.168.1.2", base)).toMatchObject({ allowed: true, ask: true });
    expect(checkDomain("http://192.168.1.2", { ...base, privateNetworks: "deny" }).allowed).toBe(false);
    expect(checkDomain("http://192.168.1.2", { ...base, privateNetworks: "deny", allow: ["192.168.0.0/16"] }).allowed).toBe(true);
  });
  it("only-allowed and ask-unlisted modes", () => {
    const only = { ...base, mode: "allowedOnly" as const, allow: ["*.good.com"] };
    expect(checkDomain("https://x.good.com", only).allowed).toBe(true);
    expect(checkDomain("https://other.com", only).allowed).toBe(false);
    expect(checkDomain("https://other.com", { ...only, mode: "askUnlisted" })).toMatchObject({ allowed: true, ask: true });
  });
  it("deny wins over allow", () => {
    expect(checkDomain("https://a.good.com", { ...base, allow: ["*.good.com"], deny: ["a.good.com"] }).allowed).toBe(false);
  });
});
