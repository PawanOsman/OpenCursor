/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Deciding whether an IPC message really came from our own renderer frame. A raw string
// compare of the frame's file: URL against pathToFileURL(ourFile).href looks correct but
// fails on some Windows machines even for the trusted frame, which then shows the red
// "Untrusted desktop IPC sender" line. The same file can be spelled several ways:
//   - drive-letter casing (C:\ vs c:\),
//   - 8.3 short names (PROGRA~1, RUNNER~1) when 8dot3 creation is on,
//   - symlinked or junctioned install/temp directories,
//   - percent-encoding of spaces or non-ASCII in the path (portable builds unpack under
//     %TEMP%, which contains the Windows user name),
//   - a trailing #route or ?query the single-page app appends after navigation.
// Comparing the resolved real paths, case-insensitively on Windows, accepts all of those
// while still proving the frame is the exact local file we loaded.

import * as path from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** True when `frameUrl` is a file: URL that points at the same local file as `file`. */
export function frameUrlMatchesFile(frameUrl: string | undefined | null, file: string): boolean {
	if (!frameUrl) return false;
	let framePath: string;
	try {
		framePath = fileURLToPath(frameUrl); // drops any #hash / ?query and decodes %xx
	} catch {
		return false; // not a file: URL (e.g. http/https or about:blank) — never trusted
	}
	return sameLocalFile(framePath, file);
}

function sameLocalFile(a: string, b: string): boolean {
	const na = canonical(a);
	const nb = canonical(b);
	return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * Canonical absolute path. Expands 8.3 short names and symlinks by real-path'ing the longest
 * prefix that actually exists on the native filesystem, then re-joining the rest. The portable
 * build runs from a temp folder on the USB host whose path can be an 8.3 name, and the page
 * lives inside app.asar, whose interior cannot be real-path'd — so we resolve the real temp
 * folder (and the app.asar file itself) and keep the asar-internal tail unchanged. Both the
 * loaded file and the frame URL pass through this identically, so they still compare equal.
 */
function canonical(p: string): string {
	const resolved = path.resolve(p);
	let dir = resolved;
	let tail = "";
	for (;;) {
		try {
			return tail ? path.join(realpathSync.native(dir), tail) : realpathSync.native(dir);
		} catch {
			const parent = path.dirname(dir);
			if (parent === dir) return resolved; // reached the root without resolving anything
			tail = tail ? path.join(path.basename(dir), tail) : path.basename(dir);
			dir = parent;
		}
	}
}
