/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamChatOpts } from "./provider";
import type { RunAgentOptions } from "./loopTypes";
import type { AgentEvent, ProviderEvent, Step, ToolCall } from "./types";
import type { ContextState } from "./contextState";
import type { Tool } from "./tools/types";
import type { ToolSpec } from "./tools/schemas";

// Same isolation as loop.regression.test.ts: the production loop with only the provider and external tools replaced.
const fixture = vi.hoisted(() => {
	const tool = (spec: ToolSpec, mutating = false): Tool => ({ mutating, schema: { type: "function", function: spec }, execute: async () => ({ output: "ok" }) });
	return { tool, requests: [] as StreamChatOpts[], turns: [] as ((o: StreamChatOpts) => ProviderEvent[])[] };
});

vi.mock("./provider", () => ({
	streamChat: async function* (options: StreamChatOpts) {
		const turn = fixture.turns[fixture.requests.length];
		fixture.requests.push(options);
		if (!turn) throw new Error("Unexpected model request");
		for (const event of turn(options)) yield event;
	},
}));
vi.mock("vscode", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} }, workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));
vi.mock("./tools/files", async () => {
	const { TOOL_SPECS: s } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return {
		readFileTool: fixture.tool(s.Read), listDirTool: fixture.tool(s.ListDir),
		globTool: fixture.tool(s.Glob), fileSearchTool: fixture.tool(s.FileSearch),
		readLintsTool: fixture.tool(s.ReadLints), strReplaceTool: fixture.tool(s.StrReplace, true),
		writeTool: fixture.tool(s.Write, true), deleteFileTool: fixture.tool(s.Delete, true),
		editNotebookTool: fixture.tool(s.EditNotebook, true),
	};
});
vi.mock("./tools/search", async () => {
	const { TOOL_SPECS: s } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return { grepTool: fixture.tool(s.Grep), rgTool: fixture.tool(s.Rg), semanticSearchTool: fixture.tool(s.SemanticSearch), searchDocsTool: fixture.tool(s.SearchDocs) };
});
vi.mock("./tools/shell", async () => {
	const { TOOL_SPECS: s } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return { runTerminalTool: fixture.tool(s.Shell, true), awaitShellTool: fixture.tool(s.AwaitShell), killShellTool: fixture.tool(s.KillShell), writeStdinTool: fixture.tool(s.WriteStdin, true) };
});
vi.mock("./tools/web", async () => {
	const { TOOL_SPECS: s } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return { webSearchTool: fixture.tool(s.WebSearch), webFetchTool: fixture.tool(s.WebFetch) };
});
vi.mock("./tools/mcp", async () => {
	const { TOOL_SPECS: s } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return { callMcpToolTool: fixture.tool(s.CallMcpTool, true), fetchMcpResourceTool: fixture.tool(s.FetchMcpResource, true), listMcpResourcesTool: fixture.tool(s.ListMcpResources) };
});
vi.mock("./tools/shared", () => ({
	disposeShellSession: vi.fn(), toolTimeoutMs: () => 0, withToolTimeout: <T>(promise: Promise<T>) => promise,
	setSubagentRunner: vi.fn(), setQuestionAsker: vi.fn(), setToolTimeoutOverrides: vi.fn(),
	DEFAULT_TOOL_TIMEOUTS_SEC: {}, getSubagentRunner: vi.fn(), getQuestionAsker: vi.fn(),
	slugify: vi.fn(), makeDiff: vi.fn(), firstDiffLine: vi.fn(),
}));
vi.mock("../stores/fileMutations", () => ({ mutateFile: vi.fn() }));
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: {} }));
vi.mock("../context/workspaceUtils", () => ({
	getWorkspaceRoot: () => "/workspace", hasWorkspaceFolder: () => true,
	withWorkspaceRoot: (_root: string, work: () => unknown) => work(), normalizeToolPaths: (_name: string, input: unknown) => input,
}));
vi.mock("../context/cursorContext", () => ({ buildUserInfoBlock: async () => "", buildOpenFilesBlock: async () => "" }));
vi.mock("./prompt", () => ({ systemPrompt: (mode: string) => `You are a coding assistant in ${mode} mode.` }));
vi.mock("../logging", () => ({ logError: vi.fn() }));
vi.mock("../integrations/mcpClient", () => ({ mcpManager: { listTools: () => [] }, formatMcpToolResult: () => "" }));

import { runAgent } from "./loop";

function history(): Step[] {
	const steps: Step[] = [{ kind: "user", text: "Inspect the dependency initialization." }];
	for (let i = 0; i < 10; i++) {
		const call: ToolCall = { name: "Read", arguments: JSON.stringify({ path: `f${i}.ts` }), id: `c${i}` };
		steps.push({ kind: "assistant", text: "", calls: [call] },
			{ kind: "tool-result", callId: call.id, name: "Read", status: "completed", output: `${"Prior source detail\n".repeat(120)}${i}` });
	}
	steps.push({ kind: "assistant", text: "Done inspecting.", calls: [] });
	return steps;
}

async function run(options: Partial<RunAgentOptions>) {
	const events: AgentEvent[] = [];
	await runAgent({
		apiBaseUrl: "https://provider.invalid", apiKey: "", model: "test-model", mode: "agent", prompt: "/compact",
		history: [], maxSteps: 5, enableFileReading: true, enableTerminalSuggestions: true, enableWorkspaceContext: false,
		signal: new AbortController().signal, emit: (event) => events.push(event), ...options,
	});
	return events;
}

beforeEach(() => { fixture.requests.length = 0; fixture.turns.length = 0; });

describe("manual compaction (forceCompact)", () => {
	it("summarizes stored history, saves the checkpoint and ends without a model reply", async () => {
		const stored = history();
		const contextState: ContextState = {};
		fixture.turns.push((request) => {
			expect(request.tools).toBeUndefined();
			const system = JSON.stringify(request.messages[0]);
			expect(system).toContain("Focus on the database schema");
			return [{ type: "text-delta", text: "- Inspected ten files." }, { type: "done", finishReason: "stop" }];
		});
		const events = await run({ history: stored, contextState, forceCompact: { instructions: "Focus on the database schema" } });
		expect(fixture.requests).toHaveLength(1);
		const compaction = events.filter((e) => e.type === "compaction");
		expect(compaction[0]).toMatchObject({ status: "running", manual: true });
		expect(compaction[1]).toMatchObject({ status: "done", manual: true, summary: expect.stringContaining("- Inspected ten files.") });
		// Every user request of the summarized part rides along verbatim, so none is lost to the summary.
		expect((compaction[1] as { summary: string }).summary).toContain("Every user request in the summarized part");
		const done = compaction[1] as Extract<AgentEvent, { type: "compaction" }>;
		expect(done.tokensBefore!).toBeGreaterThan(done.tokensAfter!);
		expect(events).toContainEqual({ type: "run-status", status: "finished" });
		expect(events.some((e) => e.type === "text-delta" || e.type === "run-result")).toBe(false);
		expect(contextState.checkpoint?.steps[0]).toMatchObject({ kind: "user", synthetic: true });
		expect(JSON.stringify(contextState.checkpoint?.steps)).toContain("Inspected ten files");
		// The lossless transcript is untouched and no "/compact" user turn entered the model history.
		expect(stored).toEqual(history());
	});

	it("summarizes a long session in pieces, each merged into the running summary, instead of keeping only its two ends", async () => {
		const seen: string[] = [];
		for (let i = 0; i < 12; i++) fixture.turns.push((request) => {
			seen.push(JSON.stringify(request.messages));
			return [{ type: "text-delta", text: `- summary after request ${seen.length}` }, { type: "done", finishReason: "stop" }];
		});
		const events = await run({ history: history(), contextState: {}, contextTokens: 4500, forceCompact: {} });
		expect(seen.length).toBeGreaterThan(1);
		expect(seen[0]).not.toContain("Summary of the earlier parts");
		expect(seen[1]).toContain("Summary of the earlier parts");
		expect(seen[1]).toContain("summary after request 1");
		const done = events.find((e) => e.type === "compaction" && e.status === "done") as { summary: string } | undefined;
		expect(done?.summary).toContain(`summary after request ${seen.length}`);
		expect(done?.summary).toContain("Inspect the dependency initialization.");
	});

	it("reports nothing to compact for a short conversation without calling the model", async () => {
		const events = await run({ history: [{ kind: "user", text: "hi" }, { kind: "assistant", text: "hello", calls: [] }], contextState: {}, forceCompact: {} });
		expect(fixture.requests).toHaveLength(0);
		expect(events).toContainEqual(expect.objectContaining({ type: "compaction", status: "done", manual: true }));
		expect(events).toContainEqual({ type: "run-status", status: "finished" });
	});

	it("keeps the history and reports an error when the summary fails", async () => {
		const stored = history();
		const contextState: ContextState = {};
		fixture.turns.push(() => { throw new Error("provider down"); });
		const events = await run({ history: stored, contextState, forceCompact: {} });
		expect(events).toContainEqual(expect.objectContaining({ type: "compaction", status: "failed", manual: true }));
		expect(events).toContainEqual({ type: "run-status", status: "error" });
		expect(contextState.checkpoint).toBeUndefined();
	});
});
