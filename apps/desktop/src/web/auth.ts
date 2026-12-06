/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Sign-in for the web view. Whoever is signed in can run commands on this computer through the agent and the terminal, so:
// - the access token is 256 random bits, compared in constant time, and never written to logs;
// - a browser trades it once for a session cookie (HttpOnly, SameSite=Strict, Secure behind https); only a hash of the session
//   id is kept (in memory and in the data folder), so a copied data folder signs nobody in;
// - failed sign-ins are throttled per address, with a delay that grows (there is no global cap: a stranger must not be able to lock the owner out);
// - changing the token or "Sign out all browsers" ends every session.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_BYTES = 32;
/** Sliding: a browser unused for this long must sign in again. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
export const SESSION_COOKIE = "oc_session";
const MAX_SESSIONS = 50;

export function newToken(): string { return randomBytes(TOKEN_BYTES).toString("base64url"); }

/** A well-formed token: what newToken() makes (43 base64url characters). */
export function isTokenShaped(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function tokensEqual(given: unknown, expected: string): boolean {
  if (typeof given !== "string" || given.length > 256) return false;
  // Hash both sides first: equal-length buffers for timingSafeEqual, and no early exit on a length mismatch.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) && given.length === expected.length;
}

const hashSession = (id: string) => createHash("sha256").update(id).digest("base64url");

export interface StoredSession { hash: string; createdAt: number; lastSeenAt: number; label: string }

/** Signed-in browsers. Persisted through `save` so a restart of the app does not sign everyone out. */
export class SessionStore {
  private sessions = new Map<string, StoredSession>();

  constructor(stored: StoredSession[] = [], private readonly save: (sessions: StoredSession[]) => void = () => undefined, private readonly now = () => Date.now()) {
    for (const session of stored) {
      if (session && typeof session.hash === "string" && Number.isFinite(session.lastSeenAt) && this.now() - session.lastSeenAt < SESSION_TTL_MS) {
        this.sessions.set(session.hash, { hash: session.hash, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt, label: String(session.label ?? "").slice(0, 120) });
      }
    }
  }

  /** Starts a session; returns the id to put in the cookie (only its hash is stored). */
  create(label: string): string {
    const id = randomBytes(32).toString("base64url");
    const at = this.now();
    this.sessions.set(hashSession(id), { hash: hashSession(id), createdAt: at, lastSeenAt: at, label: label.slice(0, 120) });
    // Oldest sessions go first when there are too many.
    while (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    this.persist();
    return id;
  }

  /** The session for a cookie value, refreshed; undefined when unknown or expired. */
  check(id: unknown): StoredSession | undefined {
    if (typeof id !== "string" || id.length < 20 || id.length > 100) return undefined;
    const hash = hashSession(id);
    const session = this.sessions.get(hash);
    if (!session) return undefined;
    const at = this.now();
    if (at - session.lastSeenAt >= SESSION_TTL_MS) { this.sessions.delete(hash); this.persist(); return undefined; }
    // Persist the refresh at most hourly: no disk write on every request.
    const stale = at - session.lastSeenAt > 60 * 60_000;
    session.lastSeenAt = at;
    if (stale) this.persist();
    return session;
  }

  end(id: unknown): void {
    if (typeof id !== "string") return;
    if (this.sessions.delete(hashSession(id))) this.persist();
  }

  endAll(): void { this.sessions.clear(); this.persist(); }
  count(): number { return this.sessions.size; }
  list(): StoredSession[] { return [...this.sessions.values()]; }
  private persist(): void { this.save(this.list()); }
}

/**
 * Failed sign-ins, per address only: a hard cap on the total would let anyone lock the owner out. After each failure the address
 * waits longer (doubling from BASE_DELAY_MS, capped), and after `perAddress` failures in the window it is blocked until the
 * window passes.
 */
export const BASE_DELAY_MS = 500;
export const MAX_DELAY_MS = 60_000;
export class LoginThrottle {
  private failures = new Map<string, number[]>();

  constructor(private readonly perAddress = 10, private readonly windowMs = 15 * 60_000, private readonly now = () => Date.now(), private readonly baseDelayMs = BASE_DELAY_MS) {}

  /** Milliseconds to wait before the next attempt from `address` is allowed; 0 when allowed now. */
  retryAfter(address: string): number {
    const at = this.now();
    const mine = (this.failures.get(address) ?? []).filter(time => at - time < this.windowMs);
    if (mine.length) this.failures.set(address, mine); else this.failures.delete(address);
    if (!mine.length) return 0;
    if (mine.length >= this.perAddress) return this.windowMs - (at - mine[mine.length - this.perAddress]);
    const delay = Math.min(MAX_DELAY_MS, this.baseDelayMs * 2 ** (mine.length - 1));
    return Math.max(0, delay - (at - mine[mine.length - 1]));
  }

  fail(address: string): void {
    const mine = this.failures.get(address) ?? [];
    mine.push(this.now());
    this.failures.set(address, mine);
    if (this.failures.size > 10_000) this.failures.clear(); // bounded memory under a spray of addresses
  }

  succeed(address: string): void { this.failures.delete(address); }
}

/** Reads one cookie from a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export function sessionCookie(id: string, secure: boolean, maxAgeMs = SESSION_TTL_MS): string {
  return `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? "; Secure" : ""}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}
