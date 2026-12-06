/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
// Keep the real tool registry; only the absent editor runtime is mocked.
vi.mock("vscode", () => ({}));
import { NO_FOLDER_UNAVAILABLE_TOOLS, withNoFolderTools } from "./noFolder";
import { TOOLS, TOOL_SPECS } from "./tools";

describe("no-folder tool list", () => {
	it("only names tools that exist in the registry", () => {
		for (const name of NO_FOLDER_UNAVAILABLE_TOOLS) expect(TOOL_SPECS[name] ?? TOOLS[name], name).toBeTruthy();
	});
	it("withholds nothing for a missing folder: the agent keeps every ability", () => {
		expect(NO_FOLDER_UNAVAILABLE_TOOLS).toHaveLength(0);
		for (const name of ["Read", "Write", "StrReplace", "Delete", "Glob", "Grep", "Rg", "ListDir", "SemanticSearch", "Shell", "AwaitShell", "WriteStdin", "RunChecks", "WebSearch", "Computer"]) {
			expect(NO_FOLDER_UNAVAILABLE_TOOLS).not.toContain(name);
		}
	});
	it("never adds to the unavailable list, with or without a folder, and deduplicates the base", () => {
		expect(withNoFolderTools(["Computer"], true)).toEqual(["Computer"]);
		const merged = withNoFolderTools(["Read", "Computer"], false);
		expect(merged).toEqual(["Read", "Computer"]);
		expect(merged).not.toContain("Shell");
		expect(merged).not.toContain("Grep");
	});
});
