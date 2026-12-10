/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { fs } from "../../remote/scopedFs";
import { safePath } from "../../context/workspaceUtils";
import { assertExecutionPath } from "../execution";
import { defineTool } from "./types";

// ---- PresentFiles ----
export const presentFilesTool = defineTool("PresentFiles", false, async (input) => {
	const raw = Array.isArray(input?.files) ? input.files : typeof input?.files === "string" ? [input.files] : [];
	const requested: string[] = [...new Set<string>(raw.filter((value: unknown): value is string => typeof value === "string" && value.trim() !== "").map((value: string) => value.trim()))].slice(0, 20);
	if (!requested.length) return { output: "error: files is required and must list at least one path" };
	const files: Array<{ path: string; size: number }> = [], missing: string[] = [];
	for (const entry of requested) {
		try {
			const abs = safePath(entry);
			assertExecutionPath(abs);
			const info = await fs.stat(abs);
			if (info.isFile()) files.push({ path: abs, size: info.size }); else missing.push(entry);
		} catch { missing.push(entry); }
	}
	const note = missing.length ? ` These do not exist or are not files: ${missing.join(", ")}. Create them or correct the paths and call PresentFiles again.` : "";
	return { output: JSON.stringify({ files, missing }) + note };
});
