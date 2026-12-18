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
import { isLoopbackHost, reachableUrls, type ServerConfig } from "./serverConfig";
import { signInLink } from "./remoteSwitch";

export interface ServerController {
  serve(options: { host: string; port: number; tunnel: boolean; cloudflaredPath?: string; token?: string; trustProxy?: boolean }): Promise<RemoteAccessStatus>;
  currentToken(): Promise<string>;
  status(): Promise<RemoteAccessStatus>;
  /**
   * Writes the sign-in links (they hold the access token) to a file only this user can read, in the app's data folder, and returns its
   * path. An empty list removes the file. The links never go to the log: stdout ends up in journald, docker logs and terminal scrollback.
   */
  writeSignInLinks?(links: readonly string[]): Promise<string | undefined>;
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
  const status = await controller.serve({ host: config.host, port: config.port, tunnel: config.tunnel, ...(config.cloudflaredPath ? { cloudflaredPath: config.cloudflaredPath } : {}), ...(config.token ? { token: config.token } : {}), ...(config.trustProxy ? { trustProxy: true } : {}) });
  if (!status.running) {
    io.error(`OpenCursor server could not start: ${status.error ?? "unknown error"}`);
    return false;
  }
  // No token is ever printed. A token the operator chose is theirs to know; a generated one is handed over in a file only this user
  // can read (its path is printed), because the log is kept and shipped to places the operator does not think of as holding a password.
  const urls = reachableUrls(config.host, status.port, io.addresses);
  io.log(`OpenCursor server is running on ${config.host}:${status.port}`);
  for (const url of urls) io.log(`  Open: ${url}`);
  if (!isLoopbackHost(config.host)) {
    io.error(`WARNING: the server listens on ${config.host} over plain HTTP. The access token and the session cookie cross the network unencrypted, and anyone who can reach port ${status.port} can try tokens. Put it behind a firewall, a VPN or an HTTPS reverse proxy, or listen on 127.0.0.1 (the default) and use --tunnel.`);
  }
  const links: string[] = [];
  const publish = async (bases: readonly string[]): Promise<boolean> => {
    if (config.token) return false;
    try {
      const token = await controller.currentToken();
      links.push(...bases.map(base => signInLink(base, token)));
      const file = await controller.writeSignInLinks?.(links);
      if (!file) throw new Error("this build cannot write it");
      io.log(`  Sign-in link (it holds the access token) written to: ${file}`);
      return true;
    } catch (error) {
      io.error(`The sign-in link could not be written to a file (${error instanceof Error ? error.message : String(error)}). It is not printed here. Set your own token with OPENCURSOR_SERVER_TOKEN or "token" in the configuration file and start again.`);
      return false;
    }
  };
  if (config.token) {
    // A link file left by an earlier start with a generated token no longer opens anything useful: remove it.
    await controller.writeSignInLinks?.([]).catch(() => undefined);
    io.log("  Sign in with the access token from your configuration.");
  } else if (await publish(urls)) {
    io.log("  Anyone who can read that file can run commands on this machine: keep it private.");
  }

  if (config.tunnel) {
    for (let waited = 0; waited < TUNNEL_WAIT_MS; waited += TUNNEL_POLL_MS) {
      const now = await controller.status();
      if (now.tunnel.state === "running" && now.tunnel.url) { io.log(`  Public (Cloudflare tunnel): ${now.tunnel.url}`); await publish([now.tunnel.url]); return true; }
      if (now.tunnel.state === "error") { io.error(`The Cloudflare tunnel did not start: ${now.tunnel.error ?? "unknown error"}. The server is still reachable on the addresses above.`); return true; }
      await sleep(TUNNEL_POLL_MS);
    }
    io.error("The Cloudflare tunnel is still not up after 90 seconds. The server is reachable on the addresses above.");
  }
  return true;
}
