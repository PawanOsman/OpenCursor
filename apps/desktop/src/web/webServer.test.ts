/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { LoginThrottle, SessionStore } from "./auth";
import { ViewRouter, type IpcMainLike } from "./viewRouter";
import { clientAddress, describeClient, requestIsHttps, sameOrigin, startWebServer, webAppHtml, type RunningWebServer } from "./webServer";
import type http from "node:http";

const TOKEN = "t".repeat(43);
let dist: string;
let server: RunningWebServer | undefined;

beforeAll(async () => {
  dist = await fs.mkdtemp(path.join(os.tmpdir(), "oc-web-"));
  await fs.writeFile(path.join(dist, "index.html"), `<!doctype html>\n<html lang="en" data-host="desktop">\n<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'">\n</head><body><script src="renderer.js"></script></body></html>`);
  await fs.writeFile(path.join(dist, "renderer.js"), "console.log(1)");
  await fs.writeFile(path.join(dist, "main.cjs"), "secret");
});
afterAll(async () => { await fs.rm(dist, { recursive: true, force: true }); });
afterEach(async () => { await server?.close(); server = undefined; });

async function start(extra: { trustedProxy?: boolean } = {}) {
  const router = new ViewRouter({ remoteEvent: () => ({}) });
  const ipc: IpcMainLike = { handle: () => undefined, on: () => undefined };
  router.install(ipc);
  ipc.handle("desktop:state", () => ({ workspace: "C:\\work" }));
  const sessions = new SessionStore();
  server = await startWebServer({ distDir: dist, port: 0, token: () => TOKEN, sessions, router, throttle: new LoginThrottle(3, 15 * 60_000, undefined, 0), ...extra });
  return { router, sessions, base: server.url };
}

async function login(base: string, token: string, origin = base) {
  return fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ token }) });
}

describe("web server", () => {
  it("shows the sign-in page until signed in, then the adapted app", async () => {
    const { base } = await start();
    const page = await (await fetch(base)).text();
    expect(page).toContain("login.js");
    const bad = await login(base, "wrong");
    expect(bad.status).toBe(401);
    const good = await login(base, TOKEN);
    expect(good.status).toBe(204);
    const cookie = good.headers.get("set-cookie")!;
    expect(cookie).toMatch(/oc_session=.+HttpOnly/);
    const app = await fetch(base, { headers: { cookie: cookie.split(";")[0] } });
    const html = await app.text();
    expect(html).toContain('data-web="1"');
    expect(html).toContain('<script src="web-bridge.js"></script><script src="renderer.js"></script>');
    expect(html).not.toContain("http-equiv");
    expect(app.headers.get("content-security-policy")).toContain("connect-src 'self'");
  });

  it("refuses cross-site sign-in and throttles guessing", async () => {
    const { base } = await start();
    expect((await login(base, TOKEN, "https://evil.example")).status).toBe(403);
    for (let i = 0; i < 3; i++) await login(base, "wrong");
    const blocked = await login(base, TOKEN);
    expect(blocked.status).toBe(429);
  });

  it("locks out one visitor behind a trusted proxy, not all of them", async () => {
    const from = (base: string, address: string, token: string) => fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json", origin: base, "x-forwarded-for": address }, body: JSON.stringify({ token }) });
    const trusted = await start({ trustedProxy: true });
    for (let i = 0; i < 3; i++) await from(trusted.base, "198.51.100.7", "wrong");
    expect((await from(trusted.base, "198.51.100.7", TOKEN)).status).toBe(429);
    expect((await from(trusted.base, "198.51.100.8", TOKEN)).status).toBe(204);
    // A visitor cannot dodge the count by sending an entry of their own in front of the proxy's.
    expect((await from(trusted.base, "203.0.113.99, 198.51.100.7", TOKEN)).status).toBe(429);
    await server?.close(); server = undefined;
    // Without the setting the header is ignored: everyone shares the proxy's address (the old behaviour).
    const plain = await start();
    for (let i = 0; i < 3; i++) await from(plain.base, "198.51.100.7", "wrong");
    expect((await from(plain.base, "198.51.100.8", TOKEN)).status).toBe(429);
  });

  it("serves built assets but never the app page by name or the main process bundle", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/renderer.js`)).status).toBe(200);
    expect((await fetch(`${base}/index.html`)).status).toBe(404);
    expect((await fetch(`${base}/main.cjs`)).status).toBe(404);
    expect((await fetch(`${base}/..%2Fmain.cjs`)).status).toBe(404);
  });

  it("opens the socket only for a signed-in, same-origin browser and routes calls", async () => {
    const { base, router } = await start();
    const wsUrl = base.replace("http", "ws") + "/api/ws";
    const refused = await new Promise<number>(resolve => {
      const ws = new WebSocket(wsUrl, { headers: { origin: base } });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(101));
    });
    expect(refused).toBe(401);
    const cookie = (await login(base, TOKEN)).headers.get("set-cookie")!.split(";")[0];
    const crossSite = await new Promise<number>(resolve => {
      const ws = new WebSocket(wsUrl, { headers: { origin: "https://evil.example", cookie } });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(101));
    });
    expect(crossSite).toBe(403);

    const ws = new WebSocket(wsUrl, { headers: { origin: base, cookie } });
    const frames: unknown[] = [];
    ws.on("message", data => frames.push(JSON.parse(String(data))));
    await new Promise(resolve => ws.on("open", resolve));
    expect(router.browserActive()).toBe(true);
    ws.send(JSON.stringify({ t: "call", id: 7, ch: "desktop:state", args: [] }));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(frames).toContainEqual({ t: "result", id: 7, ok: true, value: { workspace: "C:\\work" } });
    ws.close();
    await new Promise(resolve => ws.on("close", resolve));
  });
});

describe("request helpers", () => {
  const req = (headers: Record<string, string>) => ({ headers, socket: { remoteAddress: "127.0.0.1" } }) as unknown as http.IncomingMessage;
  it("trusts the tunnel's https and host headers", () => {
    expect(requestIsHttps(req({ "x-forwarded-proto": "https" }))).toBe(true);
    expect(requestIsHttps(req({}))).toBe(false);
    expect(sameOrigin(req({ host: "127.0.0.1:4317", origin: "http://127.0.0.1:4317" }))).toBe(true);
    expect(sameOrigin(req({ host: "127.0.0.1:4317", "x-forwarded-host": "a.trycloudflare.com", origin: "https://a.trycloudflare.com" }))).toBe(true);
    expect(sameOrigin(req({ host: "127.0.0.1:4317", origin: "https://evil.example" }))).toBe(false);
    expect(sameOrigin(req({ host: "127.0.0.1:4317" }))).toBe(false);
    expect(describeClient(req({ "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36" }))).toMatch(/Chrome/);
  });
  it("believes forwarding headers only from loopback while the tunnel runs", () => {
    const via = (peer: string, headers: Record<string, string>) => ({ headers, socket: { remoteAddress: peer } }) as unknown as http.IncomingMessage;
    expect(clientAddress(via("127.0.0.1", { "cf-connecting-ip": "9.9.9.9" }), true)).toBe("9.9.9.9");
    expect(clientAddress(via("::ffff:127.0.0.1", { "x-forwarded-for": "8.8.8.8, 1.1.1.1" }), true)).toBe("8.8.8.8");
    expect(clientAddress(via("127.0.0.1", { "cf-connecting-ip": "9.9.9.9" }), false)).toBe("127.0.0.1");
    expect(clientAddress(via("203.0.113.5", { "cf-connecting-ip": "9.9.9.9" }), true)).toBe("203.0.113.5");
  });
  it("believes the address a trusted local proxy added, and nothing the visitor sent", () => {
    const via = (peer: string, headers: Record<string, string>) => ({ headers, socket: { remoteAddress: peer } }) as unknown as http.IncomingMessage;
    // Off by default: everything behind the proxy is the proxy.
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "8.8.8.8" }))).toBe("127.0.0.1");
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "8.8.8.8" }), false, true)).toBe("8.8.8.8");
    // The proxy appends the real peer: an entry the visitor sent first does not pick the address.
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "1.2.3.4, 8.8.8.8" }), false, true)).toBe("8.8.8.8");
    expect(clientAddress(via("::1", { "x-forwarded-for": "2001:db8::7" }), false, true)).toBe("2001:db8::7");
    // cf-connecting-ip belongs to the tunnel; without the tunnel it is a header anyone can send.
    expect(clientAddress(via("127.0.0.1", { "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "8.8.8.8" }), false, true)).toBe("8.8.8.8");
    expect(clientAddress(via("127.0.0.1", { "cf-connecting-ip": "9.9.9.9" }), false, true)).toBe("127.0.0.1");
    // Only a loopback peer is the proxy.
    expect(clientAddress(via("203.0.113.5", { "x-forwarded-for": "8.8.8.8" }), false, true)).toBe("203.0.113.5");
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "not an address" }), false, true)).toBe("127.0.0.1");
    expect(clientAddress(via("127.0.0.1", {}), false, true)).toBe("127.0.0.1");
    // The tunnel keeps its behaviour, with or without the setting.
    expect(clientAddress(via("127.0.0.1", { "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "8.8.8.8" }), true, true)).toBe("9.9.9.9");
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "1.2.3.4, 8.8.8.8" }), true, true)).toBe("8.8.8.8");
    expect(clientAddress(via("127.0.0.1", { "x-forwarded-for": "8.8.8.8, 1.1.1.1" }), true, false)).toBe("8.8.8.8");
  });
  it("adapts the chat page", () => {
    expect(webAppHtml('<html lang="en" data-host="desktop"><script src="renderer.js"></script>')).toContain("web-bridge.js");
  });
});
