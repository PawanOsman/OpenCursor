/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Web access for OpenCursor Desktop: owns the settings (on/off, port, tunnel), the access token, the signed-in sessions,
// the local web server and the optional Cloudflare quick tunnel. Settings > Remote access drives it through rpc().
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { RemoteAccessHost, RemoteAccessOp, RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import { isTokenShaped, LoginThrottle, newToken, SessionStore, type StoredSession } from "./auth";
import { startWebServer, type RunningWebServer } from "./webServer";
import { cloudflaredVersion, isCloudflaredName, locateCloudflared, QuickTunnel } from "./tunnel";
import type { ViewRouter } from "./viewRouter";

export const DEFAULT_PORT = 4317;
const TOKEN_KEY = "ocursor.remoteAccess.token";
const MISS_RECHECK_MS = 30_000;
/** Server mode's sign-in links, in the data folder (mode 0600). */
export const SIGN_IN_FILE = "server-sign-in.txt";

export interface RemoteAccessConfig {
  enabled: boolean;
  port: number;
  tunnel: boolean;
  cloudflaredPath?: string;
}

export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
}

export interface RemoteAccessOptions {
  storageDir: string;
  distDir: string;
  secrets: SecretStore;
  router: ViewRouter;
  /** True while the call being served came from a signed-in browser rather than the desktop window. Those calls may not change what is exposed or executed. */
  callerIsRemote?(): boolean;
  log?(message: string): void;
}

/** Ops that change what is exposed or run on this PC, or reveal the way in: the desktop window only. */
export const DESKTOP_ONLY_OPS: ReadonlySet<RemoteAccessOp> = new Set<RemoteAccessOp>(["setEnabled", "setPort", "setTunnel", "setCloudflaredPath", "revealToken", "regenerateToken"]);

/** The configured cloudflared must be an absolute path to an existing file named cloudflared(.exe). Returns an error text, or undefined when fine. */
export async function checkCloudflaredPath(value: string): Promise<string | undefined> {
  if (!path.isAbsolute(value)) return "Enter the full path to cloudflared, or leave it empty to find it automatically.";
  if (!isCloudflaredName(value)) return "The file must be named cloudflared (cloudflared.exe on Windows).";
  const stat = await fs.stat(value).catch(() => undefined);
  if (!stat?.isFile()) return `There is no file at ${value}.`;
  return undefined;
}

export function validPort(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;
}

export function normalizeConfig(raw: unknown): RemoteAccessConfig {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const cloudflaredPath = typeof value.cloudflaredPath === "string" && value.cloudflaredPath.trim() && value.cloudflaredPath.length < 1024 ? value.cloudflaredPath.trim() : undefined;
  return {
    enabled: value.enabled === true,
    port: validPort(value.port) ? value.port : DEFAULT_PORT,
    tunnel: value.tunnel === true,
    ...(cloudflaredPath ? { cloudflaredPath } : {}),
  };
}

export class RemoteAccess implements RemoteAccessHost {
  private config: RemoteAccessConfig = normalizeConfig({});
  private sessions!: SessionStore;
  private readonly throttle = new LoginThrottle();
  private server: RunningWebServer | undefined;
  private serverError: string | undefined;
  private token: string | undefined;
  private readonly tunnel: QuickTunnel;
  private cloudflared: { path?: string; version?: string } = {};
  private missedAt = 0;
  /** Listen address; unset = this computer only (the desktop app). Server mode sets it. */
  private host: string | undefined;
  /** Server mode's "trustProxy" setting: a reverse proxy on this machine is in front of the web server. */
  private trustedProxy = false;
  private readonly file: string;
  private readonly sessionsFile: string;
  /** Serializes start/stop so quick toggles never leave two servers or a stray tunnel. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: RemoteAccessOptions) {
    this.file = path.join(options.storageDir, "remote-access.json");
    this.sessionsFile = path.join(options.storageDir, "remote-sessions.json");
    this.tunnel = new QuickTunnel(() => undefined, message => this.log(message));
  }

  /** Reads the saved settings. Web access always starts off: it opens a door into this PC, so it is turned on again on purpose each time the app starts. */
  async initialize(): Promise<void> {
    this.config = normalizeConfig(await readJson(this.file));
    if (this.config.enabled) {
      this.config = { ...this.config, enabled: false };
      await writeJson(this.file, this.config).catch(() => undefined);
    }
    const stored = await readJson(this.sessionsFile);
    this.sessions = new SessionStore(Array.isArray(stored) ? stored as StoredSession[] : [], list => { void writeJson(this.sessionsFile, list).catch(() => undefined); });
  }

  /**
   * Server mode: no desktop window to switch anything on, so the settings come from the operator (see serverConfig.ts). The web server
   * starts at once on `host` and the tunnel with it when asked. Not saved: the next start reads the same configuration again.
   */
  async serve(options: { host: string; port: number; tunnel: boolean; cloudflaredPath?: string; token?: string; trustProxy?: boolean }): Promise<RemoteAccessStatus> {
    this.host = options.host;
    this.trustedProxy = options.trustProxy === true;
    if (options.token) this.token = options.token;
    this.config = normalizeConfig({ enabled: true, port: options.port, tunnel: options.tunnel, cloudflaredPath: options.cloudflaredPath });
    this.cloudflared = {};
    this.missedAt = 0;
    await this.serialize(() => this.apply());
    return this.status();
  }

  /** The access token: the fixed one from the configuration, or the stored (generated) one. */
  async currentToken(): Promise<string> { return this.accessToken(); }

  /**
   * Server mode: the sign-in links (they hold the access token) go to a file in the data folder that only this user can read, never to
   * the log. Returns the file's path; an empty list removes the file.
   */
  async writeSignInLinks(links: readonly string[]): Promise<string | undefined> {
    const file = path.join(this.options.storageDir, SIGN_IN_FILE);
    if (!links.length) { await fs.rm(file, { force: true }); return undefined; }
    const temp = `${file}.${process.pid}.tmp`;
    await fs.mkdir(this.options.storageDir, { recursive: true });
    await fs.writeFile(temp, `${links.join("\n")}\n`, { mode: 0o600 });
    // The mode above only applies to a new file: make sure of it, then replace the old one in a single step.
    await fs.chmod(temp, 0o600).catch(() => undefined);
    await fs.rename(temp, file);
    return file;
  }

  async dispose(): Promise<void> {
    await this.serialize(async () => {
      this.tunnel.stop();
      await this.server?.close();
      this.server = undefined;
    });
  }

  async rpc(op: RemoteAccessOp, args: unknown): Promise<unknown> {
    const arg = args && typeof args === "object" ? args as Record<string, unknown> : {};
    if (DESKTOP_ONLY_OPS.has(op) && this.options.callerIsRemote?.()) throw new Error("This setting can only be changed from the OpenCursor Desktop window, not from a browser.");
    switch (op) {
      case "status": return this.status();
      case "setEnabled":
        await this.update({ enabled: arg.enabled === true });
        return this.status();
      case "setPort": {
        if (!validPort(arg.port)) throw new Error("Choose a port between 1024 and 65535.");
        await this.update({ port: arg.port });
        return this.status();
      }
      case "setTunnel":
        await this.update({ tunnel: arg.enabled === true });
        return this.status();
      case "setCloudflaredPath": {
        const value = typeof arg.path === "string" ? arg.path.trim() : "";
        if (value) { const problem = await checkCloudflaredPath(value); if (problem) throw new Error(problem); }
        this.cloudflared = {};
        this.missedAt = 0;
        await this.update({ cloudflaredPath: value || undefined });
        return this.status();
      }
      case "revealToken": return { token: await this.accessToken() };
      case "regenerateToken": {
        const token = newToken();
        await this.options.secrets.store(TOKEN_KEY, token);
        this.token = token;
        this.signOutAll();
        return { token };
      }
      case "signOutAll":
        this.signOutAll();
        return this.status();
      case "useDesktop":
        this.options.router.activate("desktop");
        return this.status();
      default: throw new Error("Unknown remote access request.");
    }
  }

  async status(): Promise<RemoteAccessStatus> {
    await this.detectCloudflared();
    const tunnel = this.tunnel.current();
    const remote = this.options.router.activeRemote();
    return {
      enabled: this.config.enabled,
      running: !!this.server,
      port: this.server?.port ?? this.config.port,
      ...(this.server ? { localUrl: this.server.url } : {}),
      ...(this.serverError ? { error: this.serverError } : {}),
      tunnel: { enabled: this.config.tunnel, state: tunnel.state, ...(tunnel.state === "running" ? { url: tunnel.url } : {}), ...(tunnel.state === "error" ? { error: tunnel.error } : {}) },
      cloudflared: { ...this.cloudflared, ...(this.config.cloudflaredPath ? { configuredPath: this.config.cloudflaredPath } : {}) },
      sessions: this.sessions?.count() ?? 0,
      connections: this.server?.connections() ?? 0,
      inUse: remote ? { kind: "browser", label: remote.label } : { kind: "desktop" },
    };
  }

  private async update(patch: Partial<RemoteAccessConfig>): Promise<void> {
    this.config = normalizeConfig({ ...this.config, ...patch });
    await writeJson(this.file, this.config);
    await this.serialize(() => this.apply());
  }

  /** Brings the server and the tunnel in line with the settings. */
  private async apply(): Promise<void> {
    const want = this.config.enabled;
    if (this.server && (!want || this.server.port !== this.config.port)) {
      this.tunnel.stop();
      this.options.router.dropAllRemotes();
      await this.server.close();
      this.server = undefined;
    }
    this.serverError = undefined;
    if (want && !this.server) {
      try {
        const token = await this.accessToken();
        this.server = await startWebServer({
          distDir: this.options.distDir, port: this.config.port, ...(this.host ? { host: this.host } : {}), token: () => this.token ?? token,
          sessions: this.sessions, router: this.options.router, throttle: this.throttle, trustProxy: () => this.tunnel.current().state === "running", trustedProxy: this.trustedProxy, log: message => this.log(message),
        });
        this.log(`OpenCursor web access on ${this.server.url}`);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        this.serverError = code === "EADDRINUSE" ? `Port ${this.config.port} is already in use. Choose another port.` : `Web access did not start: ${error instanceof Error ? error.message : String(error)}`;
        this.log(this.serverError);
      }
    }
    const tunnelState = this.tunnel.current().state;
    if (this.server && this.config.tunnel) {
      if (tunnelState === "stopped" || tunnelState === "error") {
        const binary = await this.detectCloudflared();
        if (binary) this.tunnel.start(binary, this.server.port);
        else this.tunnelMissing();
      }
    } else this.tunnel.stop();
  }

  private tunnelMissing(): void {
    this.tunnel.stop();
    this.tunnel.fail(this.config.cloudflaredPath ? `cloudflared was not found at ${this.config.cloudflaredPath}.` : "cloudflared is not installed. Install it (for example: winget install Cloudflare.cloudflared) or set its path below.");
  }

  /** Finds cloudflared once; a miss is looked up again after a while (it may have been installed meanwhile). */
  private async detectCloudflared(): Promise<string | undefined> {
    if (this.cloudflared.path) return this.cloudflared.path;
    if (Date.now() - this.missedAt < MISS_RECHECK_MS) return undefined;
    const found = await locateCloudflared(this.config.cloudflaredPath);
    this.cloudflared = found ? { path: found, version: await cloudflaredVersion(found) } : {};
    this.missedAt = found ? 0 : Date.now();
    return found;
  }

  private signOutAll(): void {
    this.sessions.endAll();
    this.server?.disconnectAll();
    this.options.router.dropAllRemotes();
  }

  private async accessToken(): Promise<string> {
    if (this.token) return this.token;
    const stored = await this.options.secrets.get(TOKEN_KEY).catch(() => undefined);
    if (isTokenShaped(stored)) { this.token = stored; return stored; }
    const token = newToken();
    await this.options.secrets.store(TOKEN_KEY, token);
    this.token = token;
    return token;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private log(message: string): void { (this.options.log ?? console.log)(message); }
}

async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return undefined; }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
}
