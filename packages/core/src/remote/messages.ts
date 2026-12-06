/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Settings page <-> host message contract for Remote / SSH. Types only: safe to import from the UI. */
import type { ConnectionState, SavedSshHost, ServerInfo, SshErrorInfo, SshHostSummary } from "./types";

export interface SshSettings {
	binaryPath?: string;
	configPath?: string;
	rememberPassphrase: boolean;
	defaultHostKeyMode: "ask" | "strict";
	maxConcurrent: number;
	keepAliveSec: number;
	controlPersistMin: number;
}

export const DEFAULT_SSH_SETTINGS: SshSettings = {
	rememberPassphrase: false,
	defaultHostKeyMode: "ask",
	maxConcurrent: 4,
	keepAliveSec: 15,
	controlPersistMin: 10,
};

export type SshRequest =
	| { type: "sshHosts"; refresh?: boolean }
	| { type: "sshSaveHost"; host: Partial<SavedSshHost>; requestId?: string }
	| { type: "sshDeleteHost"; id: string }
	| { type: "sshTest"; requestId: string; id?: string; host?: Partial<SavedSshHost> }
	| { type: "sshTestCancel"; requestId: string }
	| { type: "sshConnect"; id: string }
	| { type: "sshDisconnect"; id: string }
	| { type: "sshResolve"; alias: string }
	| { type: "sshPickKey"; requestId?: string }
	| { type: "sshPickBinary"; requestId?: string }
	| { type: "sshSetSettings"; settings: Partial<SshSettings> }
	| { type: "sshForgetHostKey"; id: string; requestId?: string }
	| { type: "sshImportConfigHost"; alias: string };

export const SSH_REQUEST_TYPES: readonly string[] = [
	"sshHosts", "sshSaveHost", "sshDeleteHost", "sshTest", "sshTestCancel", "sshConnect", "sshDisconnect",
	"sshResolve", "sshPickKey", "sshPickBinary", "sshSetSettings", "sshForgetHostKey", "sshImportConfigHost",
];

export interface SshTestResult {
	ok: boolean;
	error?: SshErrorInfo;
	serverInfo?: ServerInfo;
	latencyMs?: number;
	fingerprint?: string;
	resolved?: { hostName: string; user: string; port: number; identityFiles: string[]; proxyJump?: string };
	log: string;
}

export type SshReply =
	| { type: "sshHostsData"; config: SshHostSummary[]; saved: SavedSshHost[]; binary: { path: string; version: string; override: boolean } | null; configPath: string; settings: SshSettings; status: Record<string, ConnectionState>; platform: string; recent?: { hostId: string; path: string }[]; relinks?: Record<string, string> }
	| { type: "sshSaved"; requestId?: string; host: SavedSshHost }
	| { type: "sshError"; requestId?: string; field?: string; message: string }
	| { type: "sshTestEvent"; requestId: string; phase: "log" | "phase" | "done"; line?: string; name?: string; result?: SshTestResult }
	| { type: "sshStatus"; hostId: string; state: ConnectionState }
	| { type: "sshResolved"; alias: string; resolved?: SshTestResult["resolved"]; error?: string }
	| { type: "sshKeyPicked"; requestId?: string; path?: string; kind: "key" | "binary" }
	| { type: "sshForgotten"; requestId?: string; id: string; ok: boolean; message: string }
	| { type: "sshUnavailable"; reason: string };
