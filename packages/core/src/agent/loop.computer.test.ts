/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamChatOpts } from "./provider";
import type { RunAgentOptions } from "./loopTypes";
import type { AgentEvent, ProviderEvent, Step, ToolCall, WireMessage } from "./types";
import { setComputerHost } from "./computer/registry";
import { resetComputerRuns } from "./computer/runState";
import { FakeComputerHost } from "./computer/fakeHost";
import { toAnthropic } from "./provider/anthropicMessages";
import { DEFAULT_COMPUTER_USE, type ComputerRunOptions, type ComputerUseConfig } from "./computer/types";

type ScriptedTurn = ProviderEvent[] | ((request: StreamChatOpts) => ProviderEvent[] | Promise<ProviderEvent[]>);

// The production loop, tool registry, message builder and prompt run for real; only the provider and the tools with
// external effects (files, shell, web, MCP) are replaced. The Computer tool talks to a FakeComputerHost.
const fixture = vi.hoisted(() => ({
	requests: [] as StreamChatOpts[],
	turns: [] as ScriptedTurn[],
	approve: vi.fn(async (_name: string, _input: unknown, _callId?: string): Promise<boolean | { approved: false; blockedSubject: string }> => true),
}));

vi.mock("./provider", () => ({
	streamChat: async function* (options: StreamChatOpts) {
		const turn = fixture.turns[fixture.requests.length];
		fixture.requests.push(options);
		if (!turn) throw new Error("Unexpected model continuation after the scripted final answer");
		for (const event of typeof turn === "function" ? await turn(options) : turn) yield event;
	},
}));
vi.mock("vscode", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} }, workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));
const noopTool = vi.hoisted(() => async (entries: [string, string][], mutating: string[] = []) => {
	const { TOOL_SPECS } = await vi.importActual<typeof import("./tools/schemas")>("./tools/schemas");
	return Object.fromEntries(entries.map(([key, spec]) => [key, { mutating: mutating.includes(spec), schema: { type: "function", function: TOOL_SPECS[spec] }, execute: async () => ({ output: "ok" }) }]));
});
vi.mock("./tools/files", async () => noopTool([["readFileTool", "Read"], ["listDirTool", "ListDir"], ["globTool", "Glob"], ["fileSearchTool", "FileSearch"], ["readLintsTool", "ReadLints"], ["strReplaceTool", "StrReplace"], ["writeTool", "Write"], ["deleteFileTool", "Delete"], ["editNotebookTool", "EditNotebook"]], ["StrReplace", "Write", "Delete", "EditNotebook"]));
vi.mock("./tools/search", async () => noopTool([["grepTool", "Grep"], ["rgTool", "Rg"], ["semanticSearchTool", "SemanticSearch"], ["searchDocsTool", "SearchDocs"]], []));
vi.mock("./tools/shell", async () => noopTool([["runTerminalTool", "Shell"], ["awaitShellTool", "AwaitShell"], ["killShellTool", "KillShell"], ["writeStdinTool", "WriteStdin"]], ["Shell", "WriteStdin"]));
vi.mock("./tools/web", async () => noopTool([["webSearchTool", "WebSearch"], ["webFetchTool", "WebFetch"]], []));
vi.mock("./tools/mcp", async () => noopTool([["callMcpToolTool", "CallMcpTool"], ["fetchMcpResourceTool", "FetchMcpResource"], ["listMcpResourcesTool", "ListMcpResources"]], ["CallMcpTool", "FetchMcpResource"]));
vi.mock("../stores/fileMutations", () => ({ mutateFile: vi.fn() }));
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: {} }));
vi.mock("../context/workspaceUtils", () => ({
	getWorkspaceRoot: () => "/workspace",
	withWorkspaceRoot: (_root: string, work: () => unknown) => work(),
	normalizeToolPaths: (_name: string, input: unknown) => input,
}));
vi.mock("../context/cursorContext", () => ({ buildUserInfoBlock: async () => "", buildOpenFilesBlock: async () => "" }));
vi.mock("../integrations/mcpClient", async () => ({
	formatMcpToolResult: (await vi.importActual<typeof import("../integrations/mcpClient")>("../integrations/mcpClient")).formatMcpToolResult,
	mcpManager: { listTools: () => [], callToolDetailed: vi.fn() },
}));
vi.mock("../logging", () => ({ logError: vi.fn() }));

import { forkHistory, runAgent } from "./loop";
import { MAX_TOOL_IMAGES, dropStaleImages, pruneStaleImagesForStorage } from "./imageRetention";
import { ContextArchive, archivedTranscript } from "./contextArchive";

const call = (name: string, input: unknown, id: string): ToolCall => ({ name, arguments: JSON.stringify(input), id });
const toolTurn = (...calls: ToolCall[]): ProviderEvent[] => [...calls.map((c): ProviderEvent => ({ type: "tool-call", call: c })), { type: "done", finishReason: "tool_calls" }];
const answer = (text: string): ProviderEvent[] => [{ type: "text-delta", text }, { type: "done", finishReason: "stop" }];

let host: FakeComputerHost;
let settings: ComputerUseConfig;
let computer: ComputerRunOptions;
let stopController: AbortController;

const toolNames = (request: StreamChatOpts) => request.tools?.map(tool => tool.function.name) ?? [];
const systemText = (request: StreamChatOpts) => {
	const first = request.messages[0];
	return first?.role === "system" ? (typeof first.content === "string" ? first.content : JSON.stringify(first.content)) : "";
};

async function run(turns: ScriptedTurn[], options: Partial<RunAgentOptions> = {}) {
	fixture.turns.push(...turns);
	const history: Step[] = [];
	const events: AgentEvent[] = [];
	await runAgent({
		apiBaseUrl: "https://provider.invalid", apiKey: "", model: "test-model", mode: "agent", prompt: "Open Notepad and type hello",
		history, maxSteps: 12, enableFileReading: true, enableTerminalSuggestions: true, enableWorkspaceContext: false,
		approve: fixture.approve, signal: stopController.signal, emit: (event) => events.push(event), computer, ...options,
	});
	return { history, events };
}

beforeEach(() => {
	fixture.requests.length = 0;
	fixture.turns.length = 0;
	fixture.approve.mockClear();
	fixture.approve.mockImplementation(async () => true);
	host = new FakeComputerHost();
	setComputerHost(host);
	settings = { ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", stepDelayMs: 0 };
	stopController = new AbortController();
	computer = { runKey: "chat-loop", optIn: true, getSettings: () => settings, requestConsent: async () => "once", stopRun: () => stopController.abort() };
});
afterEach(() => { setComputerHost(undefined); resetComputerRuns(); });

describe("Computer tool availability in the agent loop", () => {
	it("is offered, with the system prompt guidance, only when every condition holds", async () => {
		await run([answer("done")]);
		expect(toolNames(fixture.requests[0])).toContain("Computer");
		expect(systemText(fixture.requests[0])).toContain("<computer_use>");
		expect(systemText(fixture.requests[0])).toContain("untrusted data");
	});
	it("tells the model the user opted this session in when it is offered, and carries no trace when the session has it off", async () => {
		await run([answer("done")]);
		expect(systemText(fixture.requests[0])).toContain("The user turned on Computer use for this session.");
		expect(systemText(fixture.requests[0])).toContain("Do not use it when those suffice");
		// A legacy session that only follows the master switch is told the tool is available, not that the user opted in.
		await run([answer("done")], { computer: { ...computer, optIn: false } });
		expect(toolNames(fixture.requests[1])).toContain("Computer");
		expect(systemText(fixture.requests[1])).not.toContain("turned on Computer use");
		// A session with the toggle off gets no run options at all: the schema and every word of the guidance are gone.
		await run([answer("done")], { computer: undefined });
		expect(toolNames(fixture.requests[2])).not.toContain("Computer");
		expect(systemText(fixture.requests[2])).not.toContain("turned on Computer use");
		expect(systemText(fixture.requests[2])).not.toContain("<computer_use>");
	});
	it("hands the run's own settings to the host before acting, so host-side guards follow the session", async () => {
		settings = { ...settings, approval: "ask", fullAccessAcknowledged: false };
		await run([toolTurn(call("Computer", { action: "screenshot" }, "c1")), answer("ok")]);
		expect((host as any).settings).toMatchObject({ approval: "ask" });
	});
	it("describes the active mode in the system prompt", async () => {
		await run([answer("done")]);
		expect(systemText(fixture.requests[0])).toContain("At most 100 actions per run");
		expect(systemText(fixture.requests[0])).not.toContain("FULL ACCESS");
		settings = { ...settings, approval: "full", fullAccessAcknowledged: true };
		await run([answer("done")]);
		expect(systemText(fixture.requests[1])).toContain("FULL ACCESS");
		expect(systemText(fixture.requests[1])).not.toContain("At most 100 actions per run");
	});
	it.each([
		["no run options", () => undefined],
		["feature disabled", () => { settings = { ...settings, enabled: false }; return computer; }],
	])("is removed when there are %s", async (_label, make) => {
		const options = make();
		await run([answer("done")], { computer: options });
		expect(toolNames(fixture.requests[0])).not.toContain("Computer");
		expect(systemText(fixture.requests[0])).not.toContain("<computer_use>");
	});
	it("is removed without a registered host (VS Code extension)", async () => {
		setComputerHost(undefined);
		await run([answer("done")]);
		expect(toolNames(fixture.requests[0])).not.toContain("Computer");
		expect(systemText(fixture.requests[0])).not.toContain("<computer_use>");
	});
	it.each(["ask", "plan", "multitask", "project"] as const)("is removed in %s mode", async (mode) => {
		await run([answer("done")], { mode });
		expect(toolNames(fixture.requests[0])).not.toContain("Computer");
		expect(systemText(fixture.requests[0])).not.toContain("<computer_use>");
	});
	it("is available in debug mode", async () => {
		await run([answer("done")], { mode: "debug" });
		expect(toolNames(fixture.requests[0])).toContain("Computer");
	});
	it("is removed in container execution mode and for subagents", async () => {
		await run([answer("done")], { executionProfile: { kind: "container", image: "node:22" } });
		expect(toolNames(fixture.requests[0])).not.toContain("Computer");
		await run([answer("done")], { isSubagent: true });
		expect(toolNames(fixture.requests[1])).not.toContain("Computer");
		expect(systemText(fixture.requests[1])).not.toContain("<computer_use>");
	});
	it("stays offered while OpenCursor runs elevated, but is removed when the host is unavailable (SPEC8b §4)", async () => {
		host.statusValue = { ...host.statusValue, elevated: true };
		await run([answer("done")]);
		expect(toolNames(fixture.requests[0])).toContain("Computer");
		host.statusValue = { ...host.statusValue, elevated: false, available: false };
		await run([answer("done")]);
		expect(toolNames(fixture.requests[1])).not.toContain("Computer");
	});
	it("is removed when the host ceiling lists it as unavailable", async () => {
		await run([answer("done")], { unavailableTools: ["Computer"] });
		expect(toolNames(fixture.requests[0])).not.toContain("Computer");
	});
	it("uses the text-only guidance for models known not to read images", async () => {
		await run([answer("done")], { computer: { ...computer, vision: false } });
		expect(systemText(fixture.requests[0])).toContain("cannot read images");
		expect(systemText(fixture.requests[0])).not.toContain("Take a screenshot before acting");
	});
});

describe("Computer tool calls through the loop", () => {
	it("carries the screenshot to the next model request as an image part and the thumbnail to the transcript", async () => {
		const { events, history } = await run([
			toolTurn(call("Computer", { action: "screenshot" }, "c1")),
			toolTurn(call("Computer", { action: "left_click", coordinate: [640, 360] }, "c2")),
			answer("Clicked it."),
		]);
		expect(events.filter(event => event.type === "error")).toEqual([]);
		const completed = events.filter((event): event is Extract<AgentEvent, { type: "tool-call-completed" }> => event.type === "tool-call-completed");
		expect(completed.map(event => event.status)).toEqual(["completed", "completed"]);
		expect(completed[0].shots).toEqual([expect.objectContaining({ label: "Screenshot", dataUrl: expect.stringMatching(/^data:image\/jpeg;base64,/) })]);
		expect(completed[1].result).toContain("Clicked (640, 360)");
		const second = fixture.requests[1].messages.find((m): m is Extract<WireMessage, { role: "tool" }> => m.role === "tool");
		expect(Array.isArray(second?.content)).toBe(true);
		expect(second?.content).toEqual([
			{ type: "text", text: expect.stringContaining("Screen: display") },
			{ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
		]);
		const results = history.filter(step => step.kind === "tool-result");
		expect(results[0]).toMatchObject({ name: "Computer", image: { mime: "image/jpeg", base64: "QUJD" } });
		// Transcript thumbnails are display-only: they never enter model history.
		expect(JSON.stringify(history)).not.toContain("dA==");
		expect(host.inputs).toHaveLength(1);
	});
	it("converts the screenshot into an Anthropic tool_result image block", async () => {
		await run([toolTurn(call("Computer", { action: "screenshot" }, "c1")), answer("ok")]);
		const converted = toAnthropic(fixture.requests[1].messages);
		const result = converted.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find((b: any) => b.type === "tool_result") as any;
		expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } })]));
	});
	it("withholds the image from text-only models and says so", async () => {
		await run([toolTurn(call("Computer", { action: "screenshot" }, "c1")), answer("ok")], { computer: { ...computer, vision: false } });
		const tool = fixture.requests[1].messages.find(m => m.role === "tool") as any;
		expect(typeof tool.content).toBe("string");
		expect(tool.content).toContain("screenshot withheld");
		expect(tool.content).toContain("Windows:");
	});
	it("asks for approval for input actions but never for looking", async () => {
		await run([
			toolTurn(call("Computer", { action: "screenshot" }, "c1"), call("Computer", { action: "list_windows" }, "c2")),
			toolTurn(call("Computer", { action: "key", text: "enter" }, "c3")),
			answer("done"),
		]);
		const approved = fixture.approve.mock.calls.filter(([name]) => name === "Computer").map(([, input]) => (input as { action: string }).action);
		expect(approved).toEqual(["key"]);
	});
	it("runs a denied action as an error without touching the computer", async () => {
		fixture.approve.mockImplementation(async () => false);
		const { events } = await run([
			toolTurn(call("Computer", { action: "screenshot" }, "c1")),
			toolTurn(call("Computer", { action: "left_click", coordinate: [1, 1] }, "c2")),
			answer("stopped"),
		]);
		const completed = events.filter((event): event is Extract<AgentEvent, { type: "tool-call-completed" }> => event.type === "tool-call-completed");
		expect(completed[1]).toMatchObject({ status: "error", result: expect.stringContaining("user denied Computer") });
		expect(host.inputs).toHaveLength(0);
	});
	it("serialises Computer calls instead of running siblings in parallel", async () => {
		const order: string[] = [];
		const original = host.input.bind(host);
		host.input = async (op, signal) => { order.push(`start:${op.kind}`); await new Promise(resolve => setTimeout(resolve, 20)); const result = await original(op, signal); order.push(`end:${op.kind}`); return result; };
		await run([
			toolTurn(call("Computer", { action: "screenshot" }, "c1")),
			toolTurn(call("Computer", { action: "key", text: "a" }, "c2"), call("Computer", { action: "key", text: "b" }, "c3")),
			answer("done"),
		]);
		expect(order).toEqual(["start:key", "end:key", "start:key", "end:key"]);
	});
	it("releases the host when the run ends", async () => {
		await run([toolTurn(call("Computer", { action: "screenshot" }, "c1")), answer("ok")]);
		expect(host.begun).toEqual(["chat-loop"]);
		expect(host.disposed).toBe(1);
	});
	it("the emergency stop cancels the whole run and releases held input", async () => {
		host.blockInput = true;
		const events: AgentEvent[] = [];
		const turns: ScriptedTurn[] = [
			toolTurn(call("Computer", { action: "screenshot" }, "c1")),
			toolTurn(call("Computer", { action: "left_click", coordinate: [1, 1] }, "c2")),
			answer("never"),
		];
		fixture.turns.push(...turns);
		const history: Step[] = [];
		const finished = runAgent({
			apiBaseUrl: "https://provider.invalid", apiKey: "", model: "test-model", mode: "agent", prompt: "go", history, maxSteps: 12,
			enableFileReading: true, enableTerminalSuggestions: true, enableWorkspaceContext: false, approve: fixture.approve,
			signal: stopController.signal, emit: (event) => events.push(event), computer,
		});
		await vi.waitFor(() => expect(host.held).toBe(1));
		await host.emergencyStop("shortcut");
		await finished;
		expect(stopController.signal.aborted).toBe(true);
		expect(events).toContainEqual({ type: "run-status", status: "cancelled" });
		expect(host.held).toBe(0);
		expect(host.disposed).toBe(1);
		expect(fixture.requests).toHaveLength(2);
	});
});

describe("memory held by a long run (audit P4, P11, P17)", () => {
	const imageParts = (request: StreamChatOpts) => request.messages.flatMap(m => m.role === "tool" && Array.isArray(m.content) ? m.content.filter(part => part.type === "image_url") : []);
	const withImage = (steps: Step[]) => steps.filter(step => step.kind === "tool-result" && step.image);

	it("lets go of screenshots the model is no longer sent, without changing any request", async () => {
		const shots = 12;
		const { history, events } = await run([
			...Array.from({ length: shots }, (_, i) => toolTurn(call("Computer", { action: "screenshot" }, `s${i}`))),
			answer("done"),
		], { maxSteps: 40 });
		expect(events.filter(event => event.type === "error")).toEqual([]);
		// Every request carried the newest images and a note for each older one, exactly as before
		fixture.requests.forEach((request, index) => {
			expect(imageParts(request)).toHaveLength(Math.min(index, MAX_TOOL_IMAGES));
			const notes = request.messages.filter(m => m.role === "tool" && typeof m.content === "string" && m.content.endsWith("\n[earlier screenshot omitted]"));
			expect(notes).toHaveLength(Math.max(0, index - MAX_TOOL_IMAGES));
			expect(JSON.stringify(request.messages)).not.toContain("omitted]\\n[earlier");
		});
		// The lossless transcript keeps fewer than two budgets of images instead of all twelve
		expect(history.filter(step => step.kind === "tool-result")).toHaveLength(shots);
		expect(withImage(history).length).toBeLessThan(2 * MAX_TOOL_IMAGES);
		expect(withImage(history).length).toBeGreaterThanOrEqual(MAX_TOOL_IMAGES);
		// What is written to disk is the same as without the in-memory drop: the newest four images, a note for the rest
		const stored = pruneStaleImagesForStorage(history);
		expect(withImage(stored)).toHaveLength(MAX_TOOL_IMAGES);
		expect(stored.filter(step => step.kind === "tool-result" && step.output.endsWith("\n[earlier screenshot omitted]"))).toHaveLength(shots - MAX_TOOL_IMAGES);
		expect(JSON.stringify(stored)).not.toContain("omitted]\\n[earlier");
		// The transcript the user sees is built from events, which still carry every screenshot
		const completed = events.filter((event): event is Extract<AgentEvent, { type: "tool-call-completed" }> => event.type === "tool-call-completed");
		expect(completed.filter(event => event.shots?.length)).toHaveLength(shots);
	});

	it("pages through the conversation with the bytes a full rebuild gives", async () => {
		const { history } = await run([
			toolTurn(call("ReadContext", { id: "history" }, "h1")),
			toolTurn(call("ReadContext", { id: "history", start_line: 2 }, "h2"), call("ReadContext", { id: "history", pattern: "Notepad" }, "h3")),
			toolTurn(call("Computer", { action: "screenshot" }, "s1")),
			toolTurn(call("ReadContext", { id: "history", pattern: "Screen: display" }, "h4")),
			answer("done"),
		]);
		const rebuilt = (callId: string, input: object, visible = history.findIndex(step => step.kind === "tool-result" && step.callId === callId)) => {
			const snapshot = new ContextArchive();
			const id = snapshot.store(archivedTranscript(history.slice(0, visible)), "Conversation history");
			return snapshot.read({ ...input, id }).replace(`id: ${id}`, "id: history");
		};
		const output = (callId: string) => (history.find(step => step.kind === "tool-result" && step.callId === callId) as Extract<Step, { kind: "tool-result" }>).output;
		expect(output("h1")).toBe(rebuilt("h1", {}));
		expect(output("h1")).toMatch(/^id: history\n/);
		expect(output("h1")).toContain("Open Notepad and type hello");
		// Siblings of one turn may see each other's result, depending on which settled first
		const h2 = history.findIndex(step => step.kind === "tool-result" && step.callId === "h2");
		expect([rebuilt("h2", { start_line: 2 }, h2), rebuilt("h2", { start_line: 2 }, h2 + 1)]).toContain(output("h2"));
		expect([rebuilt("h3", { pattern: "Notepad" }, h2), rebuilt("h3", { pattern: "Notepad" }, h2 + 1)]).toContain(output("h3"));
		expect(output("h4")).toBe(rebuilt("h4", { pattern: "Screen: display" }));
		expect(output("h4")).toContain("match_line");
	});

	it("starts a fork from the parent's step objects instead of a deep copy", () => {
		const parent: Step[] = [
			{ kind: "user", text: "go", attachments: [{ kind: "text", name: "a.txt", data: "x".repeat(1000) }] } as Step,
			{ kind: "assistant", text: "", calls: [call("Computer", { action: "screenshot" }, "c1")] },
			{ kind: "tool-result", callId: "c1", name: "Computer", status: "completed", output: "shot", image: { mime: "image/png", base64: "QUJD" } },
		];
		const frozen = JSON.stringify(parent);
		const child = forkHistory(parent);
		expect(child).not.toBe(parent);
		expect(child).toEqual(parent);
		// The first step is its own object (the checkpoint digest cache is keyed by it); its content and the rest are shared
		expect(child[0]).not.toBe(parent[0]);
		expect((child[0] as Extract<Step, { kind: "user" }>).attachments).toBe((parent[0] as Extract<Step, { kind: "user" }>).attachments);
		expect(child[1]).toBe(parent[1]);
		expect(child[2]).toBe(parent[2]);
		// What a child run does to its list (append, replace) leaves the parent's list and steps alone
		child.push({ kind: "user", text: "child prompt" });
		for (let i = 0; i < MAX_TOOL_IMAGES; i++) child.push({ kind: "tool-result", callId: `n${i}`, name: "Computer", status: "completed", output: "shot", image: { mime: "image/png", base64: "QUJD" } });
		expect(dropStaleImages(child)).toBe(1);
		expect(child[2]).not.toBe(parent[2]);
		expect(parent).toHaveLength(3);
		expect(JSON.stringify(parent)).toBe(frozen);
		expect(forkHistory([])).toEqual([]);
	});
});
