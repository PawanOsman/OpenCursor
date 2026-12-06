/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as path from "node:path";
import { hostPromptPort } from "@opencursor/core/remote/prompts";
import { disposeRemote, getRemoteRuntime, initRemoteRuntime } from "@opencursor/core/remote/runtime";
import { hostsReply } from "@opencursor/core/remote/settingsMessages";
import type { ConnectionState } from "@opencursor/core/remote/types";
import { fail, handle, opts, str, type IpcHost } from "../ipcCommon";
import { smokeEnabled } from "../smokeMode";
import { toDesktopError } from "./errors";
import { cancelRemoteSearches } from "./remoteFsApi";
export { assertKnownRemoteRef, connectRemoteWorkspace } from "./remoteRoots";

/** Starts the SSH runtime under `<data>/ssh`. Test environments may point it at a fake ssh binary / config (never persisted). */
export async function startSsh(storageDir: string): Promise<void> {
	// Test hooks exist only in smoke runs, are held in memory and are never written to settings.json.
	const smoke = smokeEnabled();
	const binaryPath = smoke ? process.env.OPENCURSOR_SSH_BINARY : undefined;
	const configPath = smoke ? process.env.OPENCURSOR_SSH_CONFIG : undefined;
	await initRemoteRuntime({
		dataDir: path.join(storageDir, "ssh"), prompts: hostPromptPort(),
		...(binaryPath || configPath ? { testOverrides: { binaryPath, configPath } } : {}),
		// A fake ssh in a test run must never trigger a real ssh-keyscan.
		...(binaryPath ? { fingerprintLookup: async () => undefined } : {}),
	});
}

export async function disposeSsh(): Promise<void> {
	cancelRemoteSearches();
	await disposeRemote();
}

export function registerSshApi(host: IpcHost): void {
  const runtime = () => getRemoteRuntime() ?? fail("RUNTIME_UNAVAILABLE", "SSH is not available");
  const hostId = (value: unknown) => {
    const id = str(value, "hostId", 200);
    if (!/^(cfg|saved):/.test(id)) fail("BAD_ARGUMENT", "hostId is invalid");
    return id;
  };

  let wired = false;
  const wire = () => {
    const rt = getRemoteRuntime();
    if (!rt || wired) return;
    wired = true;
    rt.on("status", (id: string, state: ConnectionState) => { try { host.send("desktop:ssh:status", { hostId: id, state }); } catch { /* window closing */ } });
  };
  wire();

  handle(host, "desktop:ssh:hosts", async (_event, raw) => {
    wire();
    const o = opts(raw);
    const rt = runtime();
    if (o.refresh === true) await rt.getBinary(true);
    const { type: _type, ...snapshot } = (await hostsReply(rt)) as { type: string } & Record<string, unknown>;
    return snapshot;
  });
  handle(host, "desktop:ssh:connect", async (_event, raw) => {
    wire();
    try { return await runtime().connect(hostId(opts(raw).hostId)); } catch (e) { throw toDesktopError(e); }
  });
  handle(host, "desktop:ssh:disconnect", async (_event, raw) => { await runtime().disconnect(hostId(opts(raw).hostId)); });
  handle(host, "desktop:ssh:status", () => runtime().statuses());
  handle(host, "desktop:ssh:home", async (_event, raw) => {
    try { return await runtime().home(hostId(opts(raw).hostId)); } catch (e) { throw toDesktopError(e); }
  });
  handle(host, "desktop:ssh:list", async (_event, raw) => {
    const o = opts(raw);
    const dir = str(o.path, "path", 4096);
    try { return await runtime().list(hostId(o.hostId), dir, { files: o.files === true }); } catch (e) { throw toDesktopError(e, "UNREADABLE"); }
  });
  handle(host, "desktop:ssh:mkdir", async (_event, raw) => {
    const o = opts(raw);
    const dir = str(o.path, "path", 4096);
    if (!dir.startsWith("/")) fail("BAD_PATH", "Remote path must be absolute");
    try { await runtime().mkdir(hostId(o.hostId), dir); } catch (e) { throw toDesktopError(e); }
  });
  // "Locate host": point the id of a host that no longer exists at another host, so its sessions work again.
  handle(host, "desktop:ssh:relink", async (_event, raw) => {
    const o = opts(raw);
    const rt = runtime();
    try { rt.relink(hostId(o.fromHostId), hostId(o.toHostId)); } catch (e) { throw toDesktopError(e); }
    wire();
    return rt.relinks();
  });
  // Remove a Locate link: the id is an unknown host again.
  handle(host, "desktop:ssh:unlink", async (_event, raw) => {
    const rt = runtime();
    rt.unlink(hostId(opts(raw).fromHostId));
    return rt.relinks();
  });
}
