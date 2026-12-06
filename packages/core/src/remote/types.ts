/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";

export type HostSource = "config" | "saved";

export interface SavedSshHost {
	id: string; // "saved:<uuid>"
	alias: string;
	hostName: string;
	port?: number;
	user?: string;
	identityFile?: string;
	identitiesOnly?: boolean;
	proxyJump?: string;
	auth?: "key" | "agent" | "password";
	hostKeyPolicy: "ask" | "strict";
	knownHostsMode: "user" | "app";
	serverAliveInterval?: number;
	connectTimeoutSec?: number;
	defaultFolder?: string;
	extraOptions?: Record<string, string>;
	createdAt: number;
	updatedAt: number;
}

export interface ResolvedHost {
	hostName: string;
	user: string;
	port: number;
	identityFiles: string[];
	proxyJump?: string;
	proxyCommand?: string;
	hostKeyAlias?: string;
	identityAgent?: string;
	strictHostKeyChecking?: string;
	raw: Record<string, string[]>;
}

export interface ConfigHostEntry {
	alias: string;
	sourceFile: string;
	line: number;
	system?: boolean;
}

export interface SshHostSummary {
	id: string;
	source: HostSource;
	alias: string;
	hostName?: string;
	user?: string;
	port?: number;
	proxyJump?: string;
	identityFile?: string;
	sourceFile?: string;
	line?: number;
	system?: boolean;
	warn?: string;
}

export type SshErrorKind =
	| "dns" | "refused" | "timeout" | "unreachable" | "hostkey-unknown" | "hostkey-changed" | "auth"
	| "key-passphrase" | "key-perms" | "proxyjump" | "agent" | "no-ssh" | "protocol" | "cancelled" | "lost" | "unknown";

export interface SshErrorInfo { kind: SshErrorKind; message: string; hint?: string; fingerprint?: string }

export interface ServerInfo {
	os: string;
	shell: string;
	home: string;
	caps: { gnuStat: boolean; rg: boolean; git: boolean; find: boolean; bash: boolean };
}

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "reconnecting" | "failed";
export interface ConnectionState {
	status: ConnectionStatus;
	since: number;
	latencyMs?: number;
	error?: SshErrorInfo;
	serverInfo?: ServerInfo;
}

export class SshError extends Error {
	readonly info: SshErrorInfo;
	code?: string;
	constructor(info: SshErrorInfo, code?: string) {
		super(info.message);
		this.name = "SshError";
		this.info = info;
		this.code = code;
	}
}

export interface FsStatsLike {
	size: number;
	mtimeMs: number;
	mode: number;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}
export interface DirentLike {
	name: string;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}

export interface ExecResult { stdout: Buffer; stderr: Buffer; code: number | null; signal?: string; truncated: boolean }
export interface RunOptions {
	cwd?: string;
	env?: Record<string, string>;
	stdin?: string | Buffer;
	signal?: AbortSignal;
	timeoutMs?: number;
	maxBytes?: number;
}

export interface WorkspaceExec {
	run(command: string, o?: RunOptions): Promise<ExecResult>;
	spawn(command: string, o: { cwd: string; env?: Record<string, string>; tty?: { cols: number; rows: number }; login?: boolean }): ChildProcess;
	/** Best effort termination of the remote process tree behind a spawned job. */
	killRemote(proc: ChildProcess): Promise<boolean>;
}

export interface WorkspaceFs {
	stat(p: string): Promise<FsStatsLike>;
	lstat(p: string): Promise<FsStatsLike>;
	readFile(p: string, o?: { encoding?: BufferEncoding | null; signal?: AbortSignal } | BufferEncoding): Promise<Buffer | string>;
	readRange(p: string, start: number, length: number, signal?: AbortSignal): Promise<Buffer>;
	writeFile(p: string, data: string | Uint8Array, o?: { mode?: number }): Promise<void>;
	readdir(p: string, o?: { withFileTypes?: boolean }): Promise<string[] | DirentLike[]>;
	mkdir(p: string, o?: { recursive?: boolean }): Promise<void>;
	rm(p: string, o?: { recursive?: boolean; force?: boolean }): Promise<void>;
	unlink(p: string): Promise<void>;
	rename(a: string, b: string): Promise<void>;
	realpath(p: string): Promise<string>;
	access(p: string, mode?: number): Promise<void>;
	chmod(p: string, mode: number): Promise<void>;
	createReadStream(p: string, o?: { start?: number; end?: number; encoding?: BufferEncoding; signal?: AbortSignal }): Readable;
}

/** What `withRemoteScope` installs for the duration of a run. */
export interface RemoteScope {
	hostId: string;
	label: string; // user@host
	root: string; // posix path
	exec: WorkspaceExec;
	fs: WorkspaceFs;
	caps?: ServerInfo["caps"];
}
