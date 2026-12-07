/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The title bar's web access switch: one control that turns the local web server and its Cloudflare tunnel on or off together.
// It drives the same RemoteAccess controller as Settings > Remote access, and keeps the access token out of the page.
import type { RemoteAccessHost, RemoteAccessStatus } from "@opencursor/core/shared/remoteAccessHost";
import type { DesktopRemoteState } from "@opencursor/ui/shared/desktopApi";

/** The sign-in link the web view understands (the token rides in the fragment, so it is never sent to a server or logged). */
export function signInLink(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/#token=${encodeURIComponent(token)}`;
}

/** Collapses the controller's server and tunnel status into the switch's single state. */
export function switchState(status: RemoteAccessStatus): DesktopRemoteState {
  const on = status.enabled;
  if (!on) return { on, phase: "off" };
  if (status.error) return { on, phase: "error", error: status.error };
  if (!status.running) return { on, phase: "starting" };
  const tunnel = status.tunnel;
  if (!tunnel.enabled) return { on, phase: "local" };
  if (tunnel.state === "running" && tunnel.url) return { on, phase: "public" };
  if (tunnel.state === "error") return { on, phase: "local", error: tunnel.error };
  return { on, phase: "starting" };
}

/** Both settings follow the switch, so what the title bar shows and what Settings shows never disagree. */
export async function setRemote(remote: RemoteAccessHost, on: boolean): Promise<DesktopRemoteState> {
  if (on) {
    // The tunnel is wanted first: starting the server then brings both up in one step.
    await remote.rpc("setTunnel", { enabled: true });
    await remote.rpc("setEnabled", { enabled: true });
  } else {
    await remote.rpc("setEnabled", { enabled: false });
    await remote.rpc("setTunnel", { enabled: false });
  }
  return remoteState(remote);
}

export async function remoteState(remote: RemoteAccessHost): Promise<DesktopRemoteState> {
  return switchState(await remote.rpc("status", undefined) as RemoteAccessStatus);
}

/** Copies the sign-in link for the address people can reach now: the tunnel's when it is up, otherwise this computer's. */
export async function copySignInLink(remote: RemoteAccessHost, write: (text: string) => void): Promise<{ kind: "public" | "local" }> {
  const status = await remote.rpc("status", undefined) as RemoteAccessStatus;
  const publicUrl = status.tunnel.state === "running" ? status.tunnel.url : undefined;
  const base = publicUrl ?? status.localUrl;
  if (!status.running || !base) throw new Error("Remote access is not running yet.");
  const { token } = await remote.rpc("revealToken", undefined) as { token: string };
  write(signInLink(base, token));
  return { kind: publicUrl ? "public" : "local" };
}
