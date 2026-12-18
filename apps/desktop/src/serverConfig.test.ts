/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER_HOST, defaultConfigFile, isLoopbackHost, loadServerConfig, reachableUrls, serverRequested } from "./serverConfig";

const HOME = path.join(path.sep, "home", "svc");
const TOKEN = "a1B2c3D4e5F6";
const load = (argv: string[] = [], env: NodeJS.ProcessEnv = {}, files: Record<string, string> = {}) =>
  loadServerConfig({ argv: ["opencursor", "--server", ...argv], env, home: HOME, readFile: file => files[file] });

describe("server mode switch", () => {
  it("is on with --server or OPENCURSOR_SERVER=1, and off otherwise", () => {
    expect(serverRequested(["x", "--server"], {})).toBe(true);
    expect(serverRequested(["x"], { OPENCURSOR_SERVER: "1" })).toBe(true);
    expect(serverRequested(["x"], {})).toBe(false);
  });
});

describe("server configuration", () => {
  it("listens on this computer only, on port 4317, without a tunnel, unless told otherwise", () => {
    expect(load()).toEqual({ host: "127.0.0.1", port: 4317, tunnel: false });
    expect(DEFAULT_SERVER_HOST).toBe("127.0.0.1");
    expect(isLoopbackHost(DEFAULT_SERVER_HOST)).toBe(true);
  });

  it("listens on the network only when the operator names the address", () => {
    expect(load(["--host", "0.0.0.0"]).host).toBe("0.0.0.0");
    expect(load(["--host=0.0.0.0"]).host).toBe("0.0.0.0");
    expect(load([], { OPENCURSOR_SERVER_HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
    expect(load([], {}, { [defaultConfigFile(HOME)]: JSON.stringify({ host: "0.0.0.0" }) }).host).toBe("0.0.0.0");
    expect(load([], {}, { [defaultConfigFile(HOME)]: JSON.stringify({ host: "192.168.1.9" }) }).host).toBe("192.168.1.9");
  });

  it("tells loopback addresses from network ones", () => {
    for (const host of ["127.0.0.1", "127.8.9.1", "::1", "[::1]", "localhost", "LOCALHOST", "::ffff:127.0.0.1"]) expect(isLoopbackHost(host), host).toBe(true);
    for (const host of ["0.0.0.0", "::", "192.168.1.9", "10.0.0.1", "example.com", "127.0.0.1.example.com", "1127.0.0.1"]) expect(isLoopbackHost(host), host).toBe(false);
  });

  it("trusts a reverse proxy only when asked to", () => {
    expect(load().trustProxy).toBeUndefined();
    expect(load(["--trust-proxy"]).trustProxy).toBe(true);
    expect(load([], { OPENCURSOR_SERVER_TRUST_PROXY: "1" }).trustProxy).toBe(true);
    expect(load([], {}, { [defaultConfigFile(HOME)]: JSON.stringify({ trustProxy: true }) }).trustProxy).toBe(true);
    expect(load(["--no-trust-proxy"], { OPENCURSOR_SERVER_TRUST_PROXY: "1" }).trustProxy).toBeUndefined();
    expect(load([], { OPENCURSOR_SERVER_TRUST_PROXY: "0" }, { [defaultConfigFile(HOME)]: JSON.stringify({ trustProxy: true }) }).trustProxy).toBeUndefined();
    expect(load([], {}, { [defaultConfigFile(HOME)]: JSON.stringify({ trustProxy: "maybe" }) }).trustProxy).toBeUndefined();
  });

  it("reads the file in the home folder", () => {
    const file = defaultConfigFile(HOME);
    const config = load([], {}, { [file]: JSON.stringify({ host: "127.0.0.1", port: 5000, tunnel: true, cloudflaredPath: "/usr/bin/cloudflared", workspace: "/srv/app", dataDir: "/var/lib/oc", token: TOKEN }) });
    expect(config).toEqual({ host: "127.0.0.1", port: 5000, tunnel: true, cloudflaredPath: "/usr/bin/cloudflared", workspace: "/srv/app", dataDir: "/var/lib/oc", token: TOKEN });
  });

  it("lets the environment override the file, and the command line override both", () => {
    const file = defaultConfigFile(HOME);
    const files = { [file]: JSON.stringify({ port: 5000, tunnel: false, host: "10.0.0.1" }) };
    expect(load([], { OPENCURSOR_SERVER_PORT: "6000", OPENCURSOR_SERVER_TUNNEL: "true" }, files)).toMatchObject({ port: 6000, tunnel: true, host: "10.0.0.1" });
    expect(load(["--port=7000", "--no-tunnel", "--host", "0.0.0.0"], { OPENCURSOR_SERVER_PORT: "6000", OPENCURSOR_SERVER_TUNNEL: "true" }, files)).toMatchObject({ port: 7000, tunnel: false, host: "0.0.0.0" });
  });

  it("takes the token, workspace and cloudflared path from the environment", () => {
    expect(load([], { OPENCURSOR_SERVER_TOKEN: TOKEN, OPENCURSOR_SERVER_WORKSPACE: "/work", OPENCURSOR_CLOUDFLARED_PATH: "/opt/cloudflared" })).toMatchObject({ token: TOKEN, workspace: "/work", cloudflaredPath: "/opt/cloudflared" });
  });

  it("reads an explicit --config file and fails when it is missing", () => {
    const file = path.resolve("/etc/oc.json");
    expect(load(["--config", file], {}, { [file]: JSON.stringify({ port: 4400 }) })).toMatchObject({ port: 4400 });
    expect(() => load(["--config", file])).toThrow(/not found/);
  });

  it("stops on a file that is not valid JSON", () => {
    expect(() => load([], {}, { [defaultConfigFile(HOME)]: "{ nope" })).toThrow(/not valid/);
    expect(() => load([], {}, { [defaultConfigFile(HOME)]: "[]" })).toThrow(/JSON object/);
  });

  it("rejects a bad port, host and a token that is too short", () => {
    expect(() => load([], { OPENCURSOR_SERVER_PORT: "80" })).toThrow(/port/);
    expect(() => load([], { OPENCURSOR_SERVER_PORT: "abc" })).toThrow(/port/);
    expect(() => load(["--host=http://x"])).toThrow(/host/);
    expect(() => load([], { OPENCURSOR_SERVER_TOKEN: "short" })).toThrow(/at least 8/);
  });
});

describe("addresses shown at start-up", () => {
  it("lists this machine's network addresses for 0.0.0.0, and just the host otherwise", () => {
    const interfaces = { lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }], eth0: [{ family: "IPv4", address: "192.168.1.9", internal: false }] } as never;
    expect(reachableUrls("0.0.0.0", 4317, interfaces)).toEqual(["http://localhost:4317", "http://192.168.1.9:4317"]);
    expect(reachableUrls("10.1.2.3", 4317, interfaces)).toEqual(["http://10.1.2.3:4317"]);
  });
});
