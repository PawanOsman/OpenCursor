/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// HTTP + WebSocket server for the web view. In the desktop app it listens on 127.0.0.1 only: remote access goes through a tunnel
// (cloudflared) that connects to it locally. Server mode (see serverConfig.ts) does the same unless the operator names another address. The built renderer is served as is, with a bridge script in place of the Electron preload;
// the bridge talks to the main process over one WebSocket per tab, signed in with the session cookie.
import * as http from "node:http";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { clearedCookie, LoginThrottle, readCookie, SESSION_COOKIE, sessionCookie, tokensEqual, type SessionStore } from "./auth";
import { parseClientFrame, WS_MAX_BYTES, type ServerFrame } from "./wsProtocol";
import type { ViewId, ViewRouter } from "./viewRouter";

export interface WebServerOptions {
  distDir: string;
  port: number;
  /** Address to listen on. Default 127.0.0.1 (this computer only); server mode passes the configured one. */
  host?: string;
  token(): string;
  sessions: SessionStore;
  router: ViewRouter;
  throttle?: LoginThrottle;
  /** True while the tunnel is up: only then may cf-connecting-ip / x-forwarded-for be believed (and only from a loopback peer). */
  trustProxy?(): boolean;
  /** Server mode's "trustProxy" setting: a reverse proxy on this machine is in front, so the address it adds to x-forwarded-for is believed (from a loopback peer only). */
  trustedProxy?: boolean;
  log?(message: string): void;
}

export interface RunningWebServer {
  port: number;
  url: string;
  /** Closes every browser connection (sign-out, token change). */
  disconnectAll(): void;
  close(): Promise<void>;
  connections(): number;
}

/** Files of the built app a browser may load. The chat page itself is served at "/" (adapted), never by name. */
const ASSET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(js|css|png|svg|html|woff2)$/;
const MIME: Record<string, string> = { js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", png: "image/png", svg: "image/svg+xml", html: "text/html; charset=utf-8", woff2: "font/woff2" };
const NOT_SERVED = new Set(["index.html", "login.html"]);
const MAX_BODY = 4096;
const MAX_CONNECTIONS = 16;

const BASE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
const APP_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SETTINGS_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const LOGIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Behind cloudflared the browser used https; the tunnel tells us so. */
export function requestIsHttps(req: http.IncomingMessage): boolean {
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  return proto === "https" || String(req.headers["cf-visitor"] ?? "").includes("\"https\"");
}

const isLoopback = (address: string | undefined) => !!address && (address === "::1" || address === "127.0.0.1" || address.startsWith("::ffff:127.") || address.startsWith("127."));

/**
 * The browser's address. The forwarding headers are believed only when the socket peer is loopback (the tunnel's or the local proxy's own
 * connection) and one of the two was switched on; otherwise anyone could pick the address they are counted under.
 * - `trustProxy` (the Cloudflare tunnel is running): cf-connecting-ip, then the first x-forwarded-for entry.
 * - `trustedProxy` (server mode's setting for a reverse proxy on this machine): the LAST x-forwarded-for entry, which is the one that proxy
 *   added itself. Earlier entries arrive from the visitor and are not believed. Without it every visitor behind the proxy would count
 *   as 127.0.0.1, and ten wrong tokens from one of them would lock all of them out.
 */
export function clientAddress(req: http.IncomingMessage, trustProxy = false, trustedProxy = false): string {
  const peer = req.socket.remoteAddress;
  if (!isLoopback(peer)) return peer ?? "unknown";
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map(item => item.trim()).filter(Boolean);
  if (trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.length < 64) return cf;
    if (!trustedProxy && forwarded.length && forwarded[0].length < 64) return forwarded[0];
  }
  if (trustedProxy) {
    const last = forwarded[forwarded.length - 1];
    if (last && last.length < 64 && /^[0-9A-Fa-f:.]+$/.test(last)) return last;
  }
  return peer ?? "unknown";
}

/** Cross-site requests are refused: the page that sends a state-changing request must come from this server's own host. */
export function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== "string") return false;
  let host: string;
  try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
  const own = [req.headers.host, req.headers["x-forwarded-host"]].filter((value): value is string => typeof value === "string").map(value => value.split(",")[0].trim().toLowerCase());
  return own.includes(host);
}

/** A short, harmless description of the browser for "in use in ..." notices. */
export function describeClient(req: http.IncomingMessage, trustProxy = false, trustedProxy = false): string {
  const agent = String(req.headers["user-agent"] ?? "");
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const os = /Windows/.test(agent) ? "Windows" : /iPhone|iPad/.test(agent) ? "iOS" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""} (${clientAddress(req, trustProxy, trustedProxy)})`;
}

/** The desktop chat page, adapted for the browser: the bridge script stands in for the Electron preload. */
export function webAppHtml(indexHtml: string): string {
  return indexHtml
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, "")
    // Phones: draw edge to edge (safe areas are padded in CSS) and shrink the page, not overlay it, when the keyboard opens.
    .replace('<meta name="viewport" content="width=device-width, initial-scale=1">', '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">')
    .replace('<html lang="en" data-host="desktop">', '<html lang="en" data-host="desktop" data-web="1">')
    .replace('<script src="renderer.js"></script>', '<script src="web-bridge.js"></script><script src="renderer.js"></script>');
}

export function loginHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · OpenCursor</title>
<style>
:root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{width:min(360px,calc(100vw - 32px));display:grid;gap:14px}
h1{font-size:18px;margin:0;display:flex;gap:10px;align-items:center}h1 img{width:28px;height:28px}
p{margin:0;font-size:13px;opacity:.75;line-height:1.45}
form{display:grid}
input{box-sizing:border-box;width:100%;font:inherit;font-size:14px;padding:9px 11px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:transparent;color:inherit}
button{font:inherit;font-size:14px;padding:9px 11px;border-radius:8px;border:0;background:#2f6feb;color:#fff;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
#error{color:#d1242f;font-size:13px;min-height:1.2em}
</style></head>
<body><main>
<h1><img src="icon.png" alt="">OpenCursor</h1>
<p>Enter the access token shown in OpenCursor Desktop under Settings, Remote access.</p>
<form id="form"><input id="token" type="password" autocomplete="current-password" aria-label="Access token" placeholder="Access token" required autofocus></form>
<button id="submit" type="submit" form="form">Sign in</button>
<div id="error" role="alert"></div>
</main><script src="login.js"></script></body></html>`;
}

function send(res: http.ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...BASE_HEADERS, ...headers });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function startWebServer(options: WebServerOptions): Promise<RunningWebServer> {
  const throttle = options.throttle ?? new LoginThrottle();
  const log = options.log ?? (() => undefined);
  const trustedProxy = options.trustedProxy === true;
  const sockets = new Map<WebSocket, { viewId: ViewId; session: string }>();
  const sessionOf = (req: http.IncomingMessage) => {
    const id = readCookie(req.headers.cookie, SESSION_COOKIE);
    return id && options.sessions.check(id) ? id : undefined;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const secure = requestIsHttps(req);
      if (url.pathname === "/api/login") {
        if (req.method !== "POST") return send(res, 405, "");
        if (!sameOrigin(req)) return send(res, 403, "Cross-site sign-in refused.");
        const address = clientAddress(req, options.trustProxy?.() ?? false, trustedProxy);
        const wait = throttle.retryAfter(address);
        if (wait > 0) return send(res, 429, "Too many attempts. Try again later.", { "retry-after": String(Math.ceil(wait / 1000)) });
        let token: unknown;
        try { token = (JSON.parse(await readBody(req)) as { token?: unknown }).token; } catch { return send(res, 400, "Bad request."); }
        if (!tokensEqual(token, options.token())) {
          throttle.fail(address);
          log(`OpenCursor web: failed sign-in from ${address}`);
          return send(res, 401, "That access token is not right. Copy it again from Settings › Remote access in OpenCursor Desktop (Show, then copy).");
        }
        throttle.succeed(address);
        const id = options.sessions.create(describeClient(req, options.trustProxy?.() ?? false, trustedProxy));
        log(`OpenCursor web: signed in ${describeClient(req, options.trustProxy?.() ?? false, trustedProxy)}`);
        return send(res, 204, "", { "set-cookie": sessionCookie(id, secure) });
      }
      if (url.pathname === "/api/logout") {
        if (req.method !== "POST") return send(res, 405, "");
        if (!sameOrigin(req)) return send(res, 403, "");
        options.sessions.end(readCookie(req.headers.cookie, SESSION_COOKIE));
        return send(res, 204, "", { "set-cookie": clearedCookie(secure) });
      }
      if (url.pathname === "/api/ping") return send(res, 200, JSON.stringify({ signedIn: !!sessionOf(req) }), { "content-type": "application/json" });
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "");
      if (url.pathname === "/") {
        if (!sessionOf(req)) return send(res, 200, loginHtml(), { "content-type": MIME.html, "content-security-policy": LOGIN_CSP, "x-frame-options": "DENY" });
        const html = await fs.readFile(path.join(options.distDir, "index.html"), "utf8");
        return send(res, 200, webAppHtml(html), { "content-type": MIME.html, "content-security-policy": APP_CSP, "x-frame-options": "DENY" });
      }
      // Built app files carry no user data; they are served without a session (the sandboxed settings frame sends no cookie).
      const name = url.pathname.slice(1);
      if (!ASSET.test(name) || NOT_SERVED.has(name)) return send(res, 404, "");
      try {
        const data = await fs.readFile(path.join(options.distDir, name));
        const ext = name.slice(name.lastIndexOf(".") + 1);
        const extra: Record<string, string> = name === "settings.html" ? { "content-security-policy": SETTINGS_CSP } : {};
        return send(res, 200, data, { "content-type": MIME[ext], ...extra });
      } catch { return send(res, 404, ""); }
    })().catch(error => { log(`OpenCursor web: request failed: ${error instanceof Error ? error.message : String(error)}`); if (!res.headersSent) send(res, 500, ""); else res.destroy(); });
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;

  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_BYTES, perMessageDeflate: false });
  server.on("upgrade", (req, socket, head) => {
    const reject = (status: number) => { socket.write(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/api/ws") return reject(404);
    if (!sameOrigin(req)) return reject(403);
    const session = sessionOf(req);
    if (!session) return reject(401);
    if (sockets.size >= MAX_CONNECTIONS) return reject(503);
    wss.handleUpgrade(req, socket, head, ws => attach(ws, req, session));
  });

  let nextId = 0;
  function attach(ws: WebSocket, req: http.IncomingMessage, session: string): void {
    const push = (frame: ServerFrame) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame)); };
    const label = describeClient(req, options.trustProxy?.() ?? false, trustedProxy);
    const viewId = options.router.addRemote({ id: `${++nextId}`, label, push: (channel, args) => push({ t: "event", ch: channel, args }) });
    sockets.set(ws, { viewId, session });
    let alive = true;
    const heartbeat = setInterval(() => {
      // A dead tunnel can leave the socket open; no pong in 30s closes it.
      if (!alive) { ws.terminate(); return; }
      alive = false;
      // The session may have ended (sign out all): close it then.
      if (!options.sessions.check(session)) { ws.close(4401, "Signed out"); return; }
      ws.ping();
    }, 30_000);
    heartbeat.unref();
    ws.on("pong", () => { alive = true; });
    ws.on("message", (raw, isBinary) => {
      const frame = isBinary ? undefined : parseClientFrame(raw.toString());
      if (!frame) { ws.close(4400, "Bad message"); return; }
      if (frame.t === "send") { options.router.post(viewId, frame.ch, frame.args); return; }
      options.router.invoke(viewId, frame.ch, frame.args).then(
        value => push({ t: "result", id: frame.id, ok: true, value }),
        error => push({ t: "result", id: frame.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    });
    ws.on("close", () => {
      clearInterval(heartbeat);
      sockets.delete(ws);
      options.router.removeRemote(viewId);
    });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const port = (server.address() as AddressInfo).port;
  const host = options.host ?? "127.0.0.1";
  return {
    port,
    // A wildcard address is not one a browser can open; the local name works on the machine itself.
    url: `http://${host === "0.0.0.0" || host === "::" ? "localhost" : host.includes(":") ? `[${host}]` : host}:${port}`,
    connections: () => sockets.size,
    disconnectAll() { for (const ws of sockets.keys()) ws.close(4401, "Signed out"); },
    close: () => new Promise<void>(resolve => {
      for (const ws of sockets.keys()) ws.terminate();
      wss.close();
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
