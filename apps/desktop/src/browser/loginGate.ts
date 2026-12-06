/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Bounds how often a proxy's credential challenge is answered. Wrong credentials make Chromium ask again for the same request, so each
// request address is answered a couple of times and then refused (the load fails with 407). Counting per request (not per proxy) lets
// many parallel requests all be answered with correct credentials; a generous per-proxy ceiling still bounds a runaway loop.
const WINDOW_MS = 15_000;
const PER_REQUEST = 2;
const PER_PROXY = 60;

export interface LoginGate { allow(proxyKey: string, requestUrl: string | undefined, now?: number): boolean; clear(): void }

export function createLoginGate(): LoginGate {
  const attempts = new Map<string, number[]>();
  return {
    allow(proxyKey, requestUrl, now = Date.now()) {
      const recent = (key: string) => (attempts.get(key) ?? []).filter(t => now - t < WINDOW_MS);
      const reqKey = `${proxyKey} ${(requestUrl ?? "").slice(0, 512)}`;
      const perRequest = recent(reqKey), perProxy = recent(proxyKey);
      if (perRequest.length >= PER_REQUEST || perProxy.length >= PER_PROXY) return false;
      if (attempts.size > 500) attempts.clear();
      attempts.set(reqKey, [...perRequest, now]);
      attempts.set(proxyKey, [...perProxy, now]);
      return true;
    },
    clear() { attempts.clear(); },
  };
}
