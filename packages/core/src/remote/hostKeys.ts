/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { execFile } from "node:child_process";
import { locateBinary } from "./sshBinary";

export interface KeyFingerprint { keyType?: string; fingerprint?: string }

/**
 * Fetch the server's host key fingerprint with ssh-keyscan + ssh-keygen -lf (nothing is written anywhere).
 * Used to complete the "trust this host" confirmation when the askpass prompt text was truncated
 * (Windows .cmd launchers cut an argument at the first newline).
 */
export function lookupFingerprint(host: string, port = 22, timeoutMs = 6000): Promise<KeyFingerprint | undefined> {
	const scan = locateBinary("ssh-keyscan");
	const keygen = locateBinary("ssh-keygen");
	if (!scan || !keygen || !/^[A-Za-z0-9._:%\[\]-]{1,255}$/.test(host) || host.startsWith("-")) return Promise.resolve(undefined);
	return new Promise((resolve) => {
		execFile(scan.file, ["-T", String(Math.ceil(timeoutMs / 1000)), "-p", String(port), "--", host], { timeout: timeoutMs + 1000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
			if (err || !stdout.trim()) { resolve(undefined); return; }
			const child = execFile(keygen.file, ["-lf", "-"], { timeout: 5000, windowsHide: true }, (e2, out) => {
				const m = /(SHA256:[A-Za-z0-9+/=]+).*\((\w+)\)/.exec(String(out));
				resolve(e2 || !m ? undefined : { fingerprint: m[1], keyType: m[2] });
			});
			child.stdin?.on("error", () => {});
			child.stdin?.end(stdout);
		});
	});
}
