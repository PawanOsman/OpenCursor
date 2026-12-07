/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Server mode start-up: turns web access (and the tunnel, when asked) on and tells the operator how to sign in. Electron-free.
import type { RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import { reachableUrls, type ServerConfig } from "./serverConfig";
import { signInLink } from "./remoteSwitch";

export interface ServerController {
  serve(options: { host: string; port: number; tunnel: boolean; cloudflaredPath?: string; token?: string }): Promise<RemoteAccessStatus>;
  currentToken(): Promise<string>;
  status(): Promise<RemoteAccessStatus>;
}

export interface ServerIo {
  log(message: string): void;
  error(message: string): void;
  /** Resolves after the delay; replaced in tests. */
  sleep?(ms: number): Promise<void>;
  addresses?: Parameters<typeof reachableUrls>[2];
}

const TUNNEL_WAIT_MS = 90_000;
const TUNNEL_POLL_MS = 1_000;

/** Starts serving. Returns false when the web server could not start (the process should then exit with an error). */
export async function startServerMode(controller: ServerController, config: ServerConfig, io: ServerIo): Promise<boolean> {
  const sleep = io.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const status = await controller.serve({ host: config.host, port: config.port, tunnel: config.tunnel, ...(config.cloudflaredPath ? { cloudflaredPath: config.cloudflaredPath } : {}), ...(config.token ? { token: config.token } : {}) });
  if (!status.running) {
    io.error(`OpenCursor server could not start: ${status.error ?? "unknown error"}`);
    return false;
  }
  // A token the operator chose is not repeated in the log; a generated one has to be shown or nobody could sign in.
  const token = await controller.currentToken();
  const link = (base: string) => config.token ? base : signInLink(base, token);
  io.log(`OpenCursor server is running on ${config.host}:${status.port}`);
  for (const url of reachableUrls(config.host, status.port, io.addresses)) io.log(`  Open: ${link(url)}`);
  if (!config.token) io.log("  The sign-in link above holds the access token. Anyone with it can run commands on this machine: keep it private.");
  else io.log("  Sign in with the access token from your configuration.");

  if (config.tunnel) {
    for (let waited = 0; waited < TUNNEL_WAIT_MS; waited += TUNNEL_POLL_MS) {
      const now = await controller.status();
      if (now.tunnel.state === "running" && now.tunnel.url) { io.log(`  Public (Cloudflare tunnel): ${link(now.tunnel.url)}`); return true; }
      if (now.tunnel.state === "error") { io.error(`The Cloudflare tunnel did not start: ${now.tunnel.error ?? "unknown error"}. The server is still reachable on the addresses above.`); return true; }
      await sleep(TUNNEL_POLL_MS);
    }
    io.error("The Cloudflare tunnel is still not up after 90 seconds. The server is reachable on the addresses above.");
  }
  return true;
}
