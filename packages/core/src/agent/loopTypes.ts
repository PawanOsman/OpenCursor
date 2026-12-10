/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { SamplingParams, ModelParams } from "./provider";
import type { OAuthKind } from "./oauth";
import type { AskQuestionItem } from "./tools";
import type { AgentEvent, Attachment, Mode, Step } from "./types";
import type { SubagentDef } from "../stores/featureStore";
import type { TeamDef } from "./teams";
import type { ContextState } from "./contextState";

/** An event delivered to a run. `source` is the short label the UI shows; `text` is what the model reads. */
export interface RunNotification { source: string; text: string }

/** Every input needed to drive a single {@link runAgent} run. */
export interface RunAgentOptions {
	workspaceRoot?: string;
	executionProfile?: import("./execution").ExecutionProfile;
	/** Host capability ceiling, inherited by every child. */
	unavailableTools?: string[];
	runId?: string;
	goal?: { objective: string; status: string; tokenBudget?: number; tokensUsed: number };
	onGoalUsage?: (deltaTokens: number) => void;
	onGoalStatus?: (status: "active" | "paused" | "blocked" | "budgetLimited" | "complete") => void;
	/** Internal parent budget ceiling, shared by concurrently running children. */
	budgetExhausted?: () => boolean;
	drainSteering?: () => string[] | Promise<string[]>;
	/**
	 * Events for this run that are not user guidance: a background command of the conversation exited, another
	 * conversation wrote. Drained at step boundaries and while the run is parked on background work.
	 */
	drainNotifications?: () => RunNotification[];
	/** Resolves when the host has steering or a notification for this run (or the signal aborts). Lets a parked run wake. */
	waitForWake?: (signal: AbortSignal) => Promise<void>;
	/** The prompt is not the user's words but an event that woke the conversation; the value names its source. */
	promptNotification?: string;
	/** Subagent runs: hands a message to the parent while this run keeps working. */
	onMessageParent?: (message: string) => void;
	/**
	 * Lets background subagents outlive the run that started them. When the model ends its reply with such subagents
	 * still working, the run finishes and hands them over (adopt); the host reports their results and messages to the
	 * conversation, and passes the ones still working to later runs (alive). Without it the run parks instead.
	 */
	detached?: DetachHost;
	/** Messaging between conversations, offered to top-level runs. */
	conversations?: import("./tools/types").ConversationControl;
	/** Keep full tool input and results in run events: for hosts with no transcript to hold them (the worker journal). */
	fullRunEvents?: boolean;
	onRunEvent?: (event: { type: string; at: number; data?: unknown }) => Promise<void>;
	apiBaseUrl: string;
	apiKey: string;
	/** Live same-provider credential pool, shared by child and summary requests. */
	apiKeyPool?: import("./provider/apiKeyPool").ApiKeyPool;
	model: string;
	mode: Mode;
	prompt: string;
	/**
	 * Manual compaction (/compact): summarize the stored history now, save the checkpoint and end the run without a
	 * model reply. `prompt` is not sent to the model. `instructions` are added to the summarisation prompt.
	 */
	forceCompact?: { instructions?: string };
	attachments?: Attachment[];
	history: Step[];
	/** Mutable working-memory checkpoint; persist beside the full transcript. */
	contextState?: ContextState;
	changeOwner?: import("../stores/pendingChanges").ChangeOwner;
	/** Stable conversation key for transports that support prompt cache routing. */
	promptCacheKey?: string;
	/** Conversation owner for retained terminal evidence, shared by parent and children. */
	shellOwnerKey?: string;
	maxTokens?: number;
	/** Max loop steps before pausing (0/undefined = default 200). */
	maxSteps?: number;
	/** Keep going past the step limit instead of pausing. */
	autoContinue?: boolean;
	/** Ultracode switch of the session: the run gets the Workflow tool and the orchestration policy (top-level agent/debug runs only). */
	ultracode?: boolean;
	/** Live view of the switch: turning Ultracode off mid-run stops any further Workflow call and any further workflow agent at once (wins over `ultracode`). */
	isUltracode?: () => boolean;
	/** Live view of the Auto Continue setting, so turning it on mid-run applies at once (wins over `autoContinue`). */
	isAutoContinue?: () => boolean;
	/** Model context window (tokens). History is trimmed to fit, reserving maxTokens for the reply. */
	contextTokens?: number;
	sampling?: SamplingParams;
	modelParams?: ModelParams;
	anthropic?: boolean;
	/** OAuth account provider (Claude Code / Codex) for this run. */
	oauthKind?: OAuthKind;
	systemPromptOverride?: string;
	extraInstructions?: string;
	enableFileReading: boolean;
	enableTerminalSuggestions: boolean;
	enableWorkspaceContext?: boolean;
	enableWebSearch?: boolean;
	enableWebFetch?: boolean;
	approve?: (toolName: string, input: any, callId?: string) => Promise<boolean | { approved: false; blockedSubject: string }>;
	isSubagent?: boolean;
	/** Read-only parent brief and original user requests for a delegated run. */
	inheritedContext?: { instructions: string; userRequests: string; summary?: string };
	customSubagents?: SubagentDef[];
	/** All configured subagent teams. */
	teams?: TeamDef[];
	/** Teams assigned to this run (Project mode). */
	activeTeamIds?: string[];
	/** Default model for subagents ("" = inherit this run's model). */
	subagentModel?: string;
	/** Model ids selectable for this run's provider; a Task model outside this list is ignored. */
	availableModels?: string[];
	/** Resolve options for a different child/summary model; never inherit incompatible reasoning controls. */
	resolveModelOptions?: (model: string) => Pick<RunAgentOptions, "contextTokens" | "maxTokens" | "modelParams" | "sampling">;
	/** Called when a subagent starts, so the UI can offer a per-subagent stop. */
	registerSubagentAbort?: (callId: string, abort: () => void) => void;
	/** Ask the user clarifying questions via the chat UI (ask_question tool). */
	askUser?: (callId: string, header: string | undefined, questions: AskQuestionItem[], signal?: AbortSignal) => Promise<Record<string, string[]>>;
	onAfterRun?: () => void;
	/** Blocking before-shell hook: resolves with a block reason to veto the command. */
	onBeforeShell?: (command: string, signal?: AbortSignal) => Promise<string | undefined> | void;
	onAfterEdit?: (path: string) => void;
	/**
	 * Generic hook trigger for the remaining events (beforeMcp, beforeReadFile, subagentStop, preCompact).
	 * For blocking "before" events the resolved string (if any) vetoes the action.
	 */
	onHook?: (event: import("../integrations/hooksRunner").TriggerEvent, context: Record<string, string>, tool?: string, signal?: AbortSignal) => Promise<string | undefined> | void;
	/** Computer use wiring (desktop only). Absent => the Computer tool is not offered. */
	computer?: import("./computer/types").ComputerRunOptions;
	signal: AbortSignal;
	emit: (e: AgentEvent) => void;
}

/** A background subagent that continues after its run ended. `promise` resolves with its final report. */
export interface DetachedAgent { id: string; title: string; abort: AbortController; promise: Promise<string> }
export interface DetachHost {
	adopt(agents: DetachedAgent[]): void;
	alive(): DetachedAgent[];
	/** A detached subagent wrote to its parent. */
	message(note: { id: string; title: string; text: string }): void;
}
