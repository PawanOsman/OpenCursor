/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { SshError, type SshErrorKind } from "@opencursor/core/remote/types";
import type { DesktopErrorCode } from "@opencursor/ui/shared/desktopApi";

const KIND_TO_CODE: Partial<Record<SshErrorKind, DesktopErrorCode>> = {
	dns: "SSH_UNREACHABLE", refused: "SSH_UNREACHABLE", unreachable: "SSH_UNREACHABLE", lost: "SSH_UNREACHABLE",
	timeout: "SSH_TIMEOUT", auth: "SSH_AUTH", "key-passphrase": "SSH_AUTH", "key-perms": "SSH_AUTH", agent: "SSH_AUTH",
	"hostkey-unknown": "SSH_HOSTKEY", "hostkey-changed": "SSH_HOSTKEY", "no-ssh": "SSH_UNSUPPORTED", protocol: "SSH_UNREACHABLE", proxyjump: "SSH_UNREACHABLE",
};

/** Converts SSH / remote filesystem failures into the "[CODE] message" errors the renderer understands. */
export function toDesktopError(error: unknown, fallback: DesktopErrorCode = "INTERNAL"): Error {
	if (error instanceof Error && /^\[[A-Z_]+\] /.test(error.message)) return error;
	if (error instanceof SshError) {
		const code = KIND_TO_CODE[error.info.kind] ?? "SSH_UNREACHABLE";
		return new Error(`[${code}] ${error.info.message}${error.info.hint ? ` ${error.info.hint}` : ""}`.slice(0, 300));
	}
	const errno = (error as NodeJS.ErrnoException | undefined)?.code;
	if (errno === "ENOENT") return new Error("[NOT_FOUND] No such file or folder on the host");
	if (errno === "EACCES" || errno === "EPERM") return new Error("[UNREADABLE] Permission denied on the host");
	if (errno === "ENOTDIR") return new Error("[NOT_A_DIRECTORY] Not a folder");
	if (errno === "EISDIR") return new Error("[NOT_A_FILE] Not a file");
	if (errno === "EEXIST") return new Error("[BAD_ARGUMENT] Already exists");
	return new Error(`[${fallback}] ${error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "Remote operation failed"}`);
}
