/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { clearedCookie, isTokenShaped, LoginThrottle, newToken, readCookie, SESSION_TTL_MS, SessionStore, sessionCookie, tokensEqual, type StoredSession } from "./auth";

describe("tokens", () => {
  it("are 256-bit base64url values compared in full", () => {
    const token = newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isTokenShaped(token)).toBe(true);
    expect(tokensEqual(token, token)).toBe(true);
    expect(tokensEqual(token.slice(0, -1), token)).toBe(false);
    expect(tokensEqual(undefined, token)).toBe(false);
    expect(tokensEqual(123, token)).toBe(false);
  });
});

describe("SessionStore", () => {
  it("stores only hashes and checks cookie values", () => {
    let saved: StoredSession[] = [];
    const store = new SessionStore([], list => { saved = list; });
    const id = store.create("Chrome on Windows");
    expect(store.check(id)?.label).toBe("Chrome on Windows");
    expect(JSON.stringify(saved)).not.toContain(id);
    expect(store.check("x".repeat(43))).toBeUndefined();
    store.end(id);
    expect(store.check(id)).toBeUndefined();
  });

  it("expires sessions and survives a restart", () => {
    let now = 1_000;
    let saved: StoredSession[] = [];
    const store = new SessionStore([], list => { saved = list; }, () => now);
    const id = store.create("a");
    const restored = new SessionStore(saved, () => undefined, () => now);
    expect(restored.check(id)).toBeDefined();
    now += SESSION_TTL_MS;
    expect(restored.check(id)).toBeUndefined();
  });

  it("signs everyone out", () => {
    const store = new SessionStore();
    const a = store.create("a"), b = store.create("b");
    store.endAll();
    expect(store.check(a) ?? store.check(b)).toBeUndefined();
    expect(store.count()).toBe(0);
  });
});

describe("LoginThrottle", () => {
  it("blocks an address after repeated failures, then lets it try again later", () => {
    let now = 0;
    const throttle = new LoginThrottle(3, 1_000, () => now);
    for (let i = 0; i < 3; i++) throttle.fail("1.2.3.4");
    expect(throttle.retryAfter("1.2.3.4")).toBeGreaterThan(0);
    expect(throttle.retryAfter("5.6.7.8")).toBe(0);
    now += 1_000;
    expect(throttle.retryAfter("1.2.3.4")).toBe(0);
  });

  it("has no global cap: failures from many addresses never block a new one", () => {
    const throttle = new LoginThrottle(100, 60_000, () => 0);
    for (let i = 0; i < 200; i++) throttle.fail(`10.0.0.${i % 150}`);
    expect(throttle.retryAfter("10.0.0.250")).toBe(0);
  });

  it("makes an address wait longer after each failure", () => {
    let now = 0;
    const throttle = new LoginThrottle(10, 15 * 60_000, () => now);
    throttle.fail("a");
    const first = throttle.retryAfter("a");
    expect(first).toBeGreaterThan(0);
    now += first;
    expect(throttle.retryAfter("a")).toBe(0);
    throttle.fail("a");
    const second = throttle.retryAfter("a");
    expect(second).toBeGreaterThan(first);
    now += second;
    throttle.fail("a");
    expect(throttle.retryAfter("a")).toBeGreaterThan(second);
  });

  it("sessions last 7 days of inactivity", () => {
    expect(SESSION_TTL_MS).toBe(7 * 24 * 60 * 60_000);
  });
});

describe("cookies", () => {
  it("are HttpOnly and SameSite=Strict, Secure over https", () => {
    expect(sessionCookie("abc", true)).toMatch(/HttpOnly/);
    expect(sessionCookie("abc", true)).toMatch(/SameSite=Strict/);
    expect(sessionCookie("abc", true)).toMatch(/Secure/);
    expect(sessionCookie("abc", false)).not.toMatch(/Secure/);
    expect(clearedCookie(false)).toMatch(/Max-Age=0/);
    expect(readCookie("a=1; oc_session=xyz; b=2", "oc_session")).toBe("xyz");
    expect(readCookie(undefined, "oc_session")).toBeUndefined();
  });
});
