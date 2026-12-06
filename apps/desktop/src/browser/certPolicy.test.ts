/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { certificateAllowed, hostOfCertificateError } from "./certPolicy";

const cfg = (policy: "block" | "warn" | "allowLocalhost", allowHosts: string[] = []) => ({ policy, allowHosts });
const none = new Set<string>();

describe("certificate policy", () => {
  it("allows loopback only under allowLocalhost", () => {
    expect(certificateAllowed(cfg("allowLocalhost"), none, "https://127.0.0.1:8443/")).toBe(true);
    expect(certificateAllowed(cfg("allowLocalhost"), none, "https://[::1]:8443/")).toBe(true);
    expect(certificateAllowed(cfg("allowLocalhost"), none, "https://dev.localhost/")).toBe(true);
    expect(certificateAllowed(cfg("allowLocalhost"), none, "https://example.com/")).toBe(false);
    expect(certificateAllowed(cfg("block"), none, "https://localhost/")).toBe(false);
    expect(certificateAllowed(cfg("warn"), none, "https://localhost/")).toBe(false);
  });
  it("honours listed hosts, wildcard patterns and a host the user proceeded to", () => {
    expect(certificateAllowed(cfg("block", ["internal.test"]), none, "https://INTERNAL.test/x")).toBe(true);
    expect(certificateAllowed(cfg("block", ["*.corp.test"]), none, "https://a.corp.test/")).toBe(true);
    expect(certificateAllowed(cfg("block", ["*.corp.test"]), none, "https://corp.test/")).toBe(false);
    expect(certificateAllowed(cfg("block", ["*.corp.test"]), none, "https://evilcorp.test/")).toBe(false);
    expect(certificateAllowed(cfg("block"), new Set(["once.test"]), "https://once.test/")).toBe(true);
  });
  it("normalises hosts from URLs and bare names, and refuses an empty one", () => {
    expect(hostOfCertificateError("https://[::1]:1/")).toBe("::1");
    expect(hostOfCertificateError("Example.COM")).toBe("example.com");
    expect(certificateAllowed(cfg("allowLocalhost"), none, "")).toBe(false);
  });
});
