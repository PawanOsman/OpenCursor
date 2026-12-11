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
import type { DetachedAgent, DetachHost, RunAgentOptions } from "./loopTypes";
import type { AgentEvent, ChatReasoning, ProviderEvent, ResponsesReasoning, Step, ToolCall, WireMessage } from "./types";
import type { Tool } from "./tools/types";
import type { ToolSpec } from "./tools/schemas";
import { OPTIONAL_BUILTIN_TOOLS } from "./deferredTools";
import { ApiKeyPool } from "./provider/apiKeyPool";

type ScriptedTurn = ProviderEvent[] | ((request: StreamChatOpts) => ProviderEvent[] | Promise<ProviderEvent[]>);

// Keep the production loop, mode registry, todo handlers, ledger, message builder,
// and budget fitting. Replace only the provider and tools with external effects.
const fixture = vi.hoisted(() => {
	const executions: { name: string; input: unknown }[] = [];
	const tool = (spec: ToolSpec, mutating = false): Tool => ({
		mutating,
		schema: { type: "function", function: spec },
		execute: async (input) => {
			executions.push({ name: spec.name, input });
			return { output: spec.name === "Read" ? "file contents" : "ok" };
		},
	});
	return {
		tool,
		executions,
		requests: [] as StreamChatOpts[],
		turns: [] as ScriptedTurn[],
		approve: vi.fn(async (_name: string, _input: unknown, _callId?: string) => true),
		callMcp: vi.fn(async (): Promise<import("../integrations/mcpClient").McpToolResult> => ({ content: [{ type: "text", text: "MCP completed" }] })),
	};
});

vi.mock("./provider", () => ({
	streamChat: async function* (options: StreamChatOpts) {
		const turn = fixture.turns[fixture.requests.length];
		fixture.requests.push(options);
		if (!turn) throw new Error("Unexpected model continuation after the scripted final answer");
		for (const event of typeof turn === "function" ? await turn(options) : turn) yield event;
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
	disposeShellSession: vi.fn(), toolTimeoutMs: () => 0,
	withToolTimeout: <T>(promise: Promise<T>) => promise,
	setSubagentRunner: vi.fn(), setQuestionAsker: vi.fn(), setToolTimeoutOverrides: vi.fn(),
	DEFAULT_TOOL_TIMEOUTS_SEC: {}, getSubagentRunner: vi.fn(), getQuestionAsker: vi.fn(),
	slugify: vi.fn(), makeDiff: vi.fn(), firstDiffLine: vi.fn(),
}));
vi.mock("../stores/fileMutations", () => ({ mutateFile: vi.fn() }));
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: {} }));
vi.mock("../context/workspaceUtils", () => ({
	getWorkspaceRoot: () => "/workspace",
	hasWorkspaceFolder: () => true,
	withWorkspaceRoot: (_root: string, work: () => unknown) => work(),
	normalizeToolPaths: (_name: string, input: unknown) => input,
}));
vi.mock("../context/cursorContext", () => ({
	buildUserInfoBlock: async () => "", buildOpenFilesBlock: async () => "",
}));
vi.mock("./approvalPolicy", async () => ({
	...await vi.importActual<typeof import("./approvalPolicy")>("./approvalPolicy"),
	actionTypeForCall: (name: string) => ["Write", "Shell", "WritePlan"].includes(name) ? "edits" : undefined,
}));
vi.mock("./prompt", () => ({ systemPrompt: (mode: string) => `You are a coding assistant in ${mode} mode.` }));
vi.mock("../integrations/mcpClient", async () => ({
	formatMcpToolResult: (await vi.importActual<typeof import("../integrations/mcpClient")>("../integrations/mcpClient")).formatMcpToolResult,
	mcpManager: {
		listTools: () => [{ qualifiedName: "mcp__test__write", server: "test", tool: { name: "write", inputSchema: {} } }],
		callToolDetailed: fixture.callMcp,
	},
}));
vi.mock("../logging", () => ({ logError: vi.fn() }));

import { runAgent } from "./loop";
import { writePlanTool } from "./tools/agent";
import { TOOLS } from "./tools";
import * as cursorContext from "../context/cursorContext";
import { mcpManager } from "../integrations/mcpClient";

function call(name: string, input: unknown, id: string): ToolCall {
	return { name, arguments: JSON.stringify(input), id };
}

function toolTurn(...calls: ToolCall[]): ProviderEvent[] {
	return [...calls.map((call): ProviderEvent => ({ type: "tool-call", call })), { type: "done", finishReason: "tool_calls" }];
}

function answer(text: string, finishReason = "stop"): ProviderEvent[] {
	return [{ type: "text-delta", text }, { type: "done", finishReason }];
}

async function run(turns: ScriptedTurn[], options: Partial<RunAgentOptions> = {}) {
	fixture.turns.push(...turns);
	const history: Step[] = options.history ?? [];
	const events: AgentEvent[] = [];
	await runAgent({
		apiBaseUrl: "https://provider.invalid", apiKey: "", model: "test-model",
		mode: "agent", prompt: "Complete the requested task", history,
		maxSteps: 12, enableFileReading: true, enableTerminalSuggestions: true,
		enableWorkspaceContext: false, approve: fixture.approve,
		signal: new AbortController().signal, emit: (event) => events.push(event),
		...options,
	});
	return { history, events };
}

function expectFinished(events: AgentEvent[], text: string, requests: number) {
	expect(events.filter((event) => event.type === "error")).toEqual([]);
	expect(events).toContainEqual({ type: "run-status", status: "finished" });
	expect(events).toContainEqual(expect.objectContaining({ type: "run-result", text }));
	expect(fixture.requests).toHaveLength(requests);
}

beforeEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	fixture.requests.length = 0;
	fixture.turns.length = 0;
	fixture.executions.length = 0;
});

const toolNames = (request: StreamChatOpts) => request.tools?.map((tool) => tool.function.name) ?? [];
const systemText = (request: StreamChatOpts) => JSON.stringify(request.messages[0]);
const isChild = (request: StreamChatOpts) => JSON.stringify(request.messages).includes("Workflow harness");
const META = "export const meta = { name: 'demo', description: 'demo workflow' };\n";

describe("Ultracode gating", () => {
	it.each([
		["agent", undefined, false],
		["agent", false, false],
		["agent", true, true],
		["debug", true, true],
		["ask", true, true],
		["plan", true, true],
		["multitask", true, true],
		["project", true, true],
		["ask", false, false],
		["multitask", false, false],
	] as const)("%s mode with ultracode=%s offers Workflow: %s", async (mode, ultracode, offered) => {
		// Plan mode nudges for a saved plan, so extra answers are queued; only the first request matters here.
		await run([answer("Done"), answer("Done"), answer("Done")], { mode, ultracode });
		expect(toolNames(fixture.requests[0]).includes("Workflow")).toBe(offered);
		expect(systemText(fixture.requests[0]).includes("<ultracode>")).toBe(offered);
		expect(systemText(fixture.requests[0]).includes("Ultracode is ON")).toBe(offered);
	});

	it("leaves the stable system prompt and tool block byte-identical when the switch is off", async () => {
		await run([answer("Done")], { ultracode: false });
		await run([answer("Done")], { ultracode: undefined });
		expect(systemText(fixture.requests[0])).toBe(systemText(fixture.requests[1]));
		expect(fixture.requests[0].tools).toEqual(fixture.requests[1].tools);
	});

	it("never offers Workflow to a subagent even when the parent has the switch on", async () => {
		const { events } = await run([
			toolTurn(call("Task", { prompt: "Look around", description: "Scout" }, "scout")),
			request => { expect(toolNames(request)).not.toContain("Workflow"); expect(toolNames(request)).not.toContain("Task"); expect(systemText(request)).not.toContain("<ultracode>"); return answer("Scouted"); },
			request => { expect(toolNames(request)).toContain("Workflow"); return answer("Done"); },
		], { ultracode: true });
		expectFinished(events, "Done", 3);
	});

	it("honours a host that marks the tool unavailable", async () => {
		await run([answer("Done")], { ultracode: true, unavailableTools: ["Workflow"] });
		expect(toolNames(fixture.requests[0])).not.toContain("Workflow");
		expect(systemText(fixture.requests[0])).not.toContain("<ultracode>");
	});

	it("keeps Workflow after a mid-run mode switch and adds the mode note", async () => {
		const script = META + "return 1;";
		const { events, history } = await run([
			request => { expect(toolNames(request)).toContain("Workflow"); expect(systemText(request)).toContain("<ultracode>"); return toolTurn(call("SwitchMode", { target_mode_id: "plan" }, "switch")); },
			request => {
				expect(toolNames(request)).toContain("Workflow");
				expect(systemText(request)).toContain("MODE NOTE (Plan)");
				return toolTurn(call("Workflow", { script, description: "late" }, "late"));
			},
			answer("Plan mode kept Workflow out"),
			answer("Plan mode kept Workflow out"),
			answer("Plan mode kept Workflow out"),
		], { ultracode: true });
		expect(events.filter((event) => event.type === "tool-call-completed" && event.callId === "switch")).toHaveLength(1);
		const late = history.find((step) => step.kind === "tool-result" && step.callId === "late");
		expect(late).toMatchObject({ status: "completed" });
	});

	it("blocks Workflow calls once the switch is turned off mid-run", async () => {
		let on = true;
		const { history } = await run([
			request => { expect(toolNames(request)).toContain("Workflow"); on = false; return toolTurn(call("Workflow", { script: META + "return 1;", description: "late" }, "late")); },
			answer("Done"),
		], { ultracode: true, isUltracode: () => on });
		expect(history.find((step) => step.kind === "tool-result" && step.callId === "late")).toMatchObject({ status: "error", output: expect.stringContaining("Ultracode is off") });
	});

	it("rejects a Workflow call when the switch is off", async () => {
		const { history } = await run([
			toolTurn(call("Workflow", { script: META + "return 1;", description: "x" }, "wf")),
			answer("Done"),
		], { ultracode: false });
		expect(history.find((step) => step.kind === "tool-result" && step.callId === "wf")).toMatchObject({ status: "error", output: expect.stringContaining("unknown or disabled tool") });
	});
});

describe("Workflow ordering", () => {
	it("never overlaps two Workflow calls, or a Workflow and a read, from the same assistant message", async () => {
		let active = 0;
		let peak = 0;
		const original = TOOLS.Workflow.execute;
		const exec = async (input: unknown) => {
			active++; peak = Math.max(peak, active);
			await new Promise(resolve => setTimeout(resolve, 20));
			active--;
			return { output: "ok", outcome: { status: "completed" as const } };
		};
		(TOOLS.Workflow as { execute: Tool["execute"] }).execute = exec as Tool["execute"];
		const readTool = TOOLS.Read;
		const readExecute = readTool.execute;
		let readSawWorkflow = false;
		(readTool as { execute: Tool["execute"] }).execute = (async () => { if (active > 0) readSawWorkflow = true; return { output: "file contents" }; }) as Tool["execute"];
		try {
			const script = META + "return 1;";
			const { events } = await run([
				toolTurn(call("Workflow", { script, description: "a" }, "wf1"), call("Workflow", { script, description: "b" }, "wf2"), call("Read", { path: "a.ts" }, "rd")),
				answer("Done"),
			], { ultracode: true });
			expectFinished(events, "Done", 2);
			expect(peak).toBe(1);
			expect(readSawWorkflow).toBe(false);
		} finally {
			(TOOLS.Workflow as { execute: Tool["execute"] }).execute = original;
			(readTool as { execute: Tool["execute"] }).execute = readExecute;
		}
	});
});

/** The parent's scripted turns in order; every child request gets the same reply (they run at the same time as the parent). */
function dispatch(parent: ScriptedTurn[], child: (request: StreamChatOpts) => ProviderEvent[] | Promise<ProviderEvent[]>, spare = 12): ScriptedTurn[] {
	let at = 0;
	return Array.from({ length: parent.length + spare }, (): ScriptedTurn => async (request) => {
		if (isChild(request)) return child(request);
		const next = parent[at++];
		if (!next) throw new Error("unexpected parent request");
		return typeof next === "function" ? next(request) : next;
	});
}
const lastRequestText = () => JSON.stringify(fixture.requests[fixture.requests.length - 1].messages);

describe("Workflow end to end (background)", () => {
	const script = META + [
		"phase('Build');",
		"const out = await parallel([",
		"  () => agent('same prompt', { label: 'one' }),",
		"  () => agent('same prompt', { label: 'two', readonly: true }),",
		"]);",
		"return { out };",
	].join("\n");

	it("returns at once, runs the agents (opened from the card), and delivers the report to the agent", async () => {
		const { events, history } = await run(dispatch([
			toolTurn(call("Workflow", { script, description: "demo run" }, "wf")),
			answer("Started the workflow"),
			request => { expect(isChild(request)).toBe(false); return answer("Workflow reviewed"); },
		], request => answer("child says " + (systemText(request).includes("ask mode") ? "ro" : "rw"))), { ultracode: true });
		expect(events.filter((event) => event.type === "error")).toEqual([]);
		expect(events).toContainEqual(expect.objectContaining({ type: "run-result", text: "Workflow reviewed" }));
		const children = fixture.requests.filter(isChild);
		expect(children).toHaveLength(2);
		// Identical prompts both ran: no duplicate-task suppression.
		expect(JSON.stringify(children[0].messages)).toContain("same prompt");
		expect(JSON.stringify(children[1].messages)).toContain("same prompt");
		for (const child of children) { expect(toolNames(child)).not.toContain("Workflow"); expect(toolNames(child)).not.toContain("Task"); }
		expect(children.map((child) => systemText(child).includes("ask mode")).sort()).toEqual([false, true]);
		// The call itself finished at once with the start notice.
		const result = history.find((step) => step.kind === "tool-result" && step.callId === "wf");
		expect(result).toMatchObject({ status: "completed", output: expect.stringContaining("started in the background") });
		// The report reaches the agent as a finished background task.
		const report = lastRequestText();
		expect(report).toContain("2 agents started, 2 ok, 0 failed");
		expect(report).toMatch(/child says (rw|ro)/);
		// Each agent announces itself with its own id so the Workflow card can open its transcript.
		for (const id of ["wf.w1", "wf.w2"]) {
			expect(events).toContainEqual(expect.objectContaining({ type: "tool-call-started", callId: id, name: "Task", input: expect.objectContaining({ description: expect.any(String) }) }));
			expect(events).toContainEqual(expect.objectContaining({ type: "subagent-event", callId: id }));
			expect(events).toContainEqual(expect.objectContaining({ type: "tool-call-completed", callId: id, name: "Task", status: "completed" }));
		}
		expect(events.some((event) => event.type === "tool-call-progress" && event.callId === "wf" && event.text.includes("\"current\":\"Build\""))).toBe(true);
		expect(events.some((event) => event.type === "tool-call-progress" && event.callId === "wf" && event.text.includes("\"outcome\":\"completed\""))).toBe(true);
	});

	it("runs several workflows at the same time without waiting for the first", async () => {
		let active = 0;
		let peak = 0;
		const slow = META + "const r = await agent('lane ' + args, { label: 'lane' }); return r;";
		const { events } = await run(dispatch([
			toolTurn(call("Workflow", { script: slow, description: "one", args: "a" }, "w1"), call("Workflow", { script: slow, description: "two", args: "b" }, "w2"), call("Workflow", { script: slow, description: "three", args: "c" }, "w3")),
			answer("Three workflows are running"),
			answer("All three finished"),
			answer("All three finished"),
			answer("All three finished"),
			answer("All three finished"),
		], async () => {
			active++; peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 30));
			active--;
			return answer("ok");
		}), { ultracode: true });
		expect(events).toContainEqual(expect.objectContaining({ type: "run-result", text: "All three finished" }));
		expect(peak).toBe(3);
		const reports = JSON.stringify(fixture.requests.filter((request) => !isChild(request)).map((request) => request.messages));
		for (const name of ["w1", "w2", "w3"]) expect(reports).toContain("task " + name);
	});

	it("keeps running after the run ends and reports through the host", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const adopted: DetachedAgent[] = [];
		const { events } = await run(dispatch([
			toolTurn(call("Workflow", { script, description: "long" }, "wf")),
			answer("Running in the background"),
		], async () => { await gate; return answer("done late"); }), { ultracode: true, detached: { adopt: (agents) => adopted.push(...agents), alive: () => [], message: vi.fn() } });
		expect(events).toContainEqual({ type: "run-status", status: "finished" });
		expect(events.some((event) => event.type === "subagents-detached")).toBe(true);
		expect(adopted.map((agent) => agent.id)).toEqual(["wf"]);
		release();
		await expect(adopted[0].promise).resolves.toContain("2 agents started, 2 ok, 0 failed");
	});

	it("runs more agents at once than the four-collaborator limit, never more than six", async () => {
		let active = 0;
		let peak = 0;
		const many = META + "return (await parallel(Array.from({ length: 10 }, (_, i) => () => agent('lane ' + i, { label: 'l' + i })))).filter(Boolean).length;";
		const { events } = await run(dispatch([
			toolTurn(call("Workflow", { script: many, description: "many" }, "wf")),
			answer("Started"),
			answer("All lanes ran"),
		], async () => {
			active++; peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 20));
			active--;
			return answer("ok");
		}, 16), { ultracode: true });
		expect(events).toContainEqual(expect.objectContaining({ type: "run-result", text: "All lanes ran" }));
		expect(peak).toBeGreaterThan(4);
		expect(peak).toBeLessThanOrEqual(6);
	});

	it("reports a failing child as null and keeps the workflow going", async () => {
		const failing = META + "const r = await agent('doomed'); return { r };";
		await run(dispatch([
			toolTurn(call("Workflow", { script: failing, description: "x" }, "wf")),
			answer("Started"),
			answer("Handled"),
		], () => { throw new Error("provider exploded"); }), { ultracode: true });
		const report = lastRequestText();
		expect(report).toContain("1 agent started, 0 ok, 1 failed");
		expect(report).toContain("\\\"r\\\":null");
	});

	it("rejects a broken script before anything starts", async () => {
		const { history } = await run([
			toolTurn(call("Workflow", { script: "this is not a workflow", description: "bad" }, "wf")),
			answer("Fixing it"),
		], { ultracode: true });
		expect(history.find((step) => step.kind === "tool-result" && step.callId === "wf")).toMatchObject({ status: "error", output: expect.stringContaining("error:") });
	});

	it("stops every workflow agent when the run is stopped", async () => {
		const controller = new AbortController();
		const { events } = await run(dispatch([
			toolTurn(call("Workflow", { script, description: "stop me" }, "wf")),
			async () => { controller.abort(); return answer("late"); },
		], async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return answer("late"); }), { ultracode: true, signal: controller.signal });
		expect(events.some((event) => event.type === "tool-call-progress" && event.callId === "wf" && event.text.includes("\"outcome\":\"cancelled\""))).toBe(true);
	});
});
