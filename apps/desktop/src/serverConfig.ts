/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Server mode: OpenCursor run as a service on a machine with no display (`opencursor --server`). It opens the web server and, if asked,
// the Cloudflare tunnel by itself, so the app is used from a browser. The settings come from the command line, environment variables
// or a JSON file in the user's home folder, in that order of priority. Electron-free so it can be tested and read before the app starts.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * This computer only. Server mode speaks plain HTTP, so listening on the network sends the access token and the session cookie in clear
 * text: that is the operator's decision (`--host 0.0.0.0`, OPENCURSOR_SERVER_HOST or "host" in the file), never the default. A tunnel or a
 * reverse proxy on the same machine reaches the server on this address.
 */
export const DEFAULT_SERVER_HOST = "127.0.0.1";
export const DEFAULT_SERVER_PORT = 4317;
/** A fixed access token (the installer makes 12 letters and digits). Sign-in attempts are throttled per address, so a short one is workable; the generated one is 43 characters. */
export const MIN_TOKEN_LENGTH = 8;

export interface ServerConfig {
  /** Address the web server listens on. Default 127.0.0.1 (this computer only); 0.0.0.0 = every network interface, when asked for. */
  host: string;
  port: number;
  /** Also open a Cloudflare quick tunnel (needs cloudflared). */
  tunnel: boolean;
  cloudflaredPath?: string;
  /** A fixed access token (from the environment or the file); otherwise the one the app generated and stored is used. */
  token?: string;
  /** Folder the agent works in. */
  workspace?: string;
  /** Where the app keeps its data (default: the usual per-user data folder). */
  dataDir?: string;
  /**
   * A reverse proxy on this machine (nginx, Caddy) stands in front of the server: believe the address it adds to X-Forwarded-For, so
   * sign-in attempts are counted per visitor and not all under 127.0.0.1. Off unless asked for; only connections from loopback are believed.
   */
  trustProxy?: boolean;
}

export interface ServerConfigInput {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  home?: string;
  readFile?(file: string): string | undefined;
}

export const defaultConfigFile = (home = os.homedir()) => path.join(home, ".opencursor", "server.json");

/** `--server` or OPENCURSOR_SERVER=1. */
export function serverRequested(argv: readonly string[], env: NodeJS.ProcessEnv): boolean {
  return argv.includes("--server") || env.OPENCURSOR_SERVER === "1" || env.OPENCURSOR_SERVER === "true";
}

function flag(argv: readonly string[], name: string): string | undefined {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === `--${name}`) return argv[index + 1] && !argv[index + 1].startsWith("--") ? argv[index + 1] : "";
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return undefined;
}

function bool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(text)) return true;
  if (["0", "false", "no", "off"].includes(text)) return false;
  return undefined;
}

const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;

/** Where the file is read from: --config, then OPENCURSOR_SERVER_CONFIG, then ~/.opencursor/server.json (which may be absent). */
export function configFilePath(input: ServerConfigInput): { file: string; explicit: boolean } {
  const given = text(flag(input.argv, "config")) ?? text(input.env.OPENCURSOR_SERVER_CONFIG);
  return given ? { file: path.resolve(given), explicit: true } : { file: defaultConfigFile(input.home), explicit: false };
}

/** True when only this computer can reach the address. */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return value === "localhost" || value === "::1" || /^127(?:\.\d{1,3}){3}$/.test(value) || /^::ffff:127(?:\.\d{1,3}){3}$/.test(value);
}

/** A host is an IP address or a name; anything with a slash, space or scheme is a mistake worth stopping on. */
export function validHost(value: string): boolean {
  return value.length <= 253 && /^[A-Za-z0-9.:_-]+$/.test(value);
}

export function validServerPort(value: unknown): value is number {
  // Same range as Settings > Remote access; put a reverse proxy in front for 80 or 443.
  return Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;
}

/** Merges the file, the environment and the command line (the last wins). Throws a message the operator can act on. */
export function loadServerConfig(input: ServerConfigInput): ServerConfig {
  const { argv, env } = input;
  const read = input.readFile ?? ((file: string) => { try { return fs.readFileSync(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; } });
  const { file, explicit } = configFilePath(input);
  let fromFile: Record<string, unknown> = {};
  const raw = read(file);
  if (raw === undefined) {
    if (explicit) throw new Error(`Server config file not found: ${file}`);
  } else {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it must be a JSON object");
      fromFile = parsed as Record<string, unknown>;
    } catch (error) { throw new Error(`Server config file ${file} is not valid: ${(error as Error).message}`); }
  }

  const pick = <T>(...values: Array<T | undefined>): T | undefined => values.find(value => value !== undefined);
  const host = pick(text(flag(argv, "host")), text(env.OPENCURSOR_SERVER_HOST), text(fromFile.host)) ?? DEFAULT_SERVER_HOST;
  if (!validHost(host)) throw new Error(`Invalid server host "${host}". Use an address such as 0.0.0.0 or 127.0.0.1.`);

  const portText = pick(text(flag(argv, "port")), text(env.OPENCURSOR_SERVER_PORT));
  const port = portText !== undefined ? Number(portText) : fromFile.port === undefined ? DEFAULT_SERVER_PORT : fromFile.port;
  if (!validServerPort(port)) throw new Error(`Invalid server port "${String(portText ?? fromFile.port)}". Use a number from 1024 to 65535.`);

  const tunnelFlag = argv.includes("--tunnel") ? true : argv.includes("--no-tunnel") ? false : undefined;
  const tunnel = pick(tunnelFlag, bool(env.OPENCURSOR_SERVER_TUNNEL), bool(fromFile.tunnel)) ?? false;

  const token = pick(text(env.OPENCURSOR_SERVER_TOKEN), text(fromFile.token));
  if (token !== undefined && (token.length < MIN_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token))) {
    throw new Error(`The access token must be at least ${MIN_TOKEN_LENGTH} characters of letters, digits, "-" or "_". Leave it out to use a generated one.`);
  }

  const cloudflaredPath = pick(text(flag(argv, "cloudflared")), text(env.OPENCURSOR_CLOUDFLARED_PATH), text(fromFile.cloudflaredPath));
  const workspace = pick(text(flag(argv, "workspace")), text(env.OPENCURSOR_SERVER_WORKSPACE), text(fromFile.workspace));
  const dataDir = pick(text(env.OPENCURSOR_DATA_DIR), text(fromFile.dataDir));
  const proxyFlag = argv.includes("--trust-proxy") ? true : argv.includes("--no-trust-proxy") ? false : undefined;
  const trustProxy = pick(proxyFlag, bool(env.OPENCURSOR_SERVER_TRUST_PROXY), bool(fromFile.trustProxy)) ?? false;
  return {
    host, port, tunnel,
    ...(cloudflaredPath ? { cloudflaredPath } : {}),
    ...(token ? { token } : {}),
    ...(workspace ? { workspace } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(trustProxy ? { trustProxy } : {}),
  };
}

/** The addresses a browser can use to reach the server, for the start-up message. */
export function reachableUrls(host: string, port: number, interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
  if (host !== "0.0.0.0" && host !== "::") return [`http://${host.includes(":") ? `[${host}]` : host}:${port}`];
  const urls = [`http://localhost:${port}`];
  for (const list of Object.values(interfaces)) {
    for (const item of list ?? []) if (item.family === "IPv4" && !item.internal) urls.push(`http://${item.address}:${port}`);
  }
  return urls;
}
