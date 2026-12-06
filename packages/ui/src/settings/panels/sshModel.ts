/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Pure helpers of the Remote / SSH settings page (no React, no host access). */
import type { ConnectionState, SavedSshHost, SshHostSummary } from "@opencursor/core/remote/types";

export type HostDraft = {
  id?: string;
  alias: string;
  hostName: string;
  port: string;
  user: string;
  auth: "key" | "agent" | "password";
  identityFile: string;
  identitiesOnly: boolean;
  proxyJump: string;
  hostKeyPolicy: "ask" | "strict";
  knownHostsMode: "user" | "app";
  connectTimeoutSec: string;
  serverAliveInterval: string;
  compression: boolean;
  defaultFolder: string;
};

export const emptyDraft = (): HostDraft => ({
  alias: "", hostName: "", port: "", user: "", auth: "key", identityFile: "", identitiesOnly: false, proxyJump: "",
  hostKeyPolicy: "ask", knownHostsMode: "user", connectTimeoutSec: "", serverAliveInterval: "", compression: false, defaultFolder: "",
});

export function draftFromHost(host: SavedSshHost): HostDraft {
  return {
    id: host.id, alias: host.alias, hostName: host.hostName, port: host.port ? String(host.port) : "", user: host.user ?? "",
    auth: host.auth ?? "key", identityFile: host.identityFile ?? "", identitiesOnly: !!host.identitiesOnly, proxyJump: host.proxyJump ?? "",
    hostKeyPolicy: host.hostKeyPolicy, knownHostsMode: host.knownHostsMode,
    connectTimeoutSec: host.connectTimeoutSec ? String(host.connectTimeoutSec) : "", serverAliveInterval: host.serverAliveInterval !== undefined ? String(host.serverAliveInterval) : "",
    compression: host.extraOptions?.Compression === "yes", defaultFolder: host.defaultFolder ?? "",
  };
}

/** The payload the host validates again (the UI check is for fast feedback only). */
export function hostFromDraft(d: HostDraft): Partial<SavedSshHost> {
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
  return {
    ...(d.id ? { id: d.id } : {}),
    alias: d.alias.trim(), hostName: d.hostName.trim(), port: num(d.port), user: d.user.trim() || undefined, auth: d.auth,
    identityFile: d.auth === "password" ? undefined : d.identityFile.trim() || undefined, identitiesOnly: d.identitiesOnly || undefined,
    proxyJump: d.proxyJump.trim() || undefined, hostKeyPolicy: d.hostKeyPolicy, knownHostsMode: d.knownHostsMode,
    connectTimeoutSec: num(d.connectTimeoutSec), serverAliveInterval: num(d.serverAliveInterval),
    defaultFolder: d.defaultFolder.trim() || undefined, extraOptions: d.compression ? { Compression: "yes" } : undefined,
  };
}

const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HOST = /^[A-Za-z0-9._:%[\]-]{1,255}$/;
const USER = /^[A-Za-z0-9._][A-Za-z0-9._@\\-]{0,63}$/;
const JUMP = /^[A-Za-z0-9._@:%[\]-]+(,[A-Za-z0-9._@:%[\]-]+)*$/;

export type DraftErrors = Partial<Record<keyof HostDraft, string>>;

export function validateDraft(d: HostDraft, taken: { saved: SavedSshHost[]; configAliases: string[] }): DraftErrors {
  const errors: DraftErrors = {};
  const alias = d.alias.trim();
  if (!ALIAS.test(alias)) errors.alias = "Use letters, digits and . _ - (no spaces).";
  else if (taken.configAliases.includes(alias)) errors.alias = "This alias is already defined in your SSH config.";
  else if (taken.saved.some((h) => h.alias === alias && h.id !== d.id)) errors.alias = "A saved host already uses this alias.";
  const host = d.hostName.trim();
  if (!host || !HOST.test(host) || host.startsWith("-")) errors.hostName = "Enter a host name or IP address.";
  if (d.port.trim() !== "") { const p = Number(d.port); if (!Number.isInteger(p) || p < 1 || p > 65535) errors.port = "Port must be 1 to 65535."; }
  if (d.user.trim() && !USER.test(d.user.trim())) errors.user = "User name contains invalid characters.";
  if (d.proxyJump.trim() && !JUMP.test(d.proxyJump.trim())) errors.proxyJump = "Use [user@]host[:port], separated by commas.";
  if (d.identityFile.trim().startsWith("-")) errors.identityFile = "Invalid key path.";
  if (d.defaultFolder.trim() && !/^(\/|~)/.test(d.defaultFolder.trim())) errors.defaultFolder = "Use an absolute path or one starting with ~.";
  for (const key of ["connectTimeoutSec", "serverAliveInterval"] as const) {
    if (d[key].trim() !== "") { const n = Number(d[key]); if (!Number.isInteger(n) || n < 0 || n > 3600) errors[key] = "Enter whole seconds (0-3600)."; }
  }
  return errors;
}

/** Equivalent `ssh` command line (preview only; never executed). */
export function previewCommand(d: HostDraft): string {
  const parts = ["ssh"];
  const add = (k: string, v: string | undefined) => { if (v && v.trim()) parts.push(`-o ${k}=${/\s/.test(v) ? `"${v}"` : v}`); };
  add("HostName", d.hostName); add("Port", d.port); add("User", d.user);
  if (d.auth !== "password") add("IdentityFile", d.identityFile);
  if (d.identitiesOnly || (d.auth === "key" && d.identityFile.trim())) add("IdentitiesOnly", "yes");
  add("ProxyJump", d.proxyJump);
  if (d.auth === "password") { add("PreferredAuthentications", "keyboard-interactive,password"); add("PubkeyAuthentication", "no"); }
  add("StrictHostKeyChecking", d.hostKeyPolicy === "strict" ? "yes" : "ask");
  if (d.compression) add("Compression", "yes");
  parts.push(d.alias.trim() || "<alias>");
  return parts.join(" ");
}

export const PHASES: { id: string; label: string }[] = [
  { id: "resolve", label: "Resolve" }, { id: "tcp", label: "Connect" }, { id: "kex", label: "Key exchange" },
  { id: "hostkey", label: "Host key" }, { id: "auth", label: "Sign in" }, { id: "exec", label: "Run" },
];

export function statusLabel(state?: ConnectionState): { text: string; tone: "ok" | "warn" | "bad" | "idle" } {
  switch (state?.status) {
    case "connected": return { text: "Connected", tone: "ok" };
    case "connecting": return { text: "Connecting", tone: "warn" };
    case "reconnecting": return { text: "Reconnecting", tone: "warn" };
    case "failed": return { text: "Failed", tone: "bad" };
    default: return { text: "Not connected", tone: "idle" };
  }
}

export const hostTitle = (h: Pick<SshHostSummary, "alias" | "user" | "hostName">): string =>
  `${h.user ? h.user + "@" : ""}${h.hostName && h.hostName !== h.alias ? h.hostName : h.alias}`;
