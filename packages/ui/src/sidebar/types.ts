/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Turn model, agent events, and the streaming reducer are shared with the host
// (host owns authoritative state; the webview just renders it).
import type {
  Mode,
  AgentEvent,
  Attachment,
  ToolBlock,
  TextBlock,
  ThinkingBlock,
  ErrorBlock,
  AssistantBlock,
  UserTurn,
  AssistantTurn,
  Turn,
} from "@opencursor/core/shared/turns";
import type { ChatWorkspaceState, ConversationGoal, GoalStatus, QueuedMessage, ReviewTarget } from "@opencursor/core/shared/chatSession";
import type { ApprovalPolicy } from "@opencursor/core/agent/approvalPolicy";
import type { CustomContextRange } from "@opencursor/core/shared/contextBudget";
import type { SessionSettingPatch, SessionStateView } from "@opencursor/core/shared/sessionSettings";
import type { FolderStateFields, FolderSwitchMessage, SearchResultsFields, SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { RenameConversationMessage, ReorderPinnedMessage, SetGroupOrderMessage } from "@opencursor/core/shared/sessionManage";
export type { ApprovalPolicy } from "@opencursor/core/agent/approvalPolicy";
export type {
  Mode,
  AgentEvent,
  Attachment,
  ToolBlock,
  TextBlock,
  ThinkingBlock,
  ErrorBlock,
  AssistantBlock,
  UserTurn,
  AssistantTurn,
  Turn,
};
export { applyEvent, applyToBlocks, parsePartialArgs, closeTrailingThinking, forceSettleOpenWork, renderMentionTokens, parseMentionTokens } from "@opencursor/core/shared/turns";

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  archivedAt?: number;
  excerpt?: string;
  /** Per-conversation opt-in to editing assistant text and reasoning. */
  allowModelOutputEdits?: boolean;
  /** Desktop: the folder that owns this session (SessionFolder.id). Absent in the VS Code extension. */
  folderId?: string;
  /** The session this one was forked from; absent for sessions that predate fork tracking. */
  forkedFrom?: string;
  /** When the user pinned it (epoch ms); absent = not pinned. Stored with the session, not per window. */
  pinnedAt?: number;
  /** Position among the pinned sessions (lower first), set by drag-and-drop or Move up/down. */
  pinOrder?: number;
}

export interface PersonaInfo {
  id: string;
  name: string;
  description: string;
  /** Icon name for built-in personas (an IconName). */
  icon?: string;
}

export interface ModelOption {
  key: string;
  label: string;
  description?: string;
  type: "select" | "toggle";
  values?: string[];
  value: string;
  /** Token range for a typed value; absent when only the listed values are allowed. */
  custom?: CustomContextRange;
}

export type ModelKind = "openai" | "anthropic" | "google" | "openrouter" | "ollama" | "llamacpp" | "mimo" | "atlascloud" | "astraflow" | "claude-code" | "codex" | "antigravity";

export interface ModelDef {
  id: string;
  name: string;
  kind: ModelKind | ModelKind[];
  options: ModelOption[];
  group?: "default" | "other";
  /** Provider display name (for grouping in the picker). */
  providerName?: string;
  /** Provider id this model is served by. */
  providerId?: string;
}

/** Freshness of one model source (sent with modelsFetched). */
export interface ModelSourceStatus {
  /** Sidebar-style source id: `<providerId>`, `__oauth__:<kind>` or `__ollama__`. */
  scope: string;
  /** Settings-style provider id: `<providerId>`, `oauth:<kind>` or `ollama`. */
  providerId: string;
  providerName: string;
  /** "stale" = last refresh failed, last-known models shown; "error" = failed and nothing is shown. */
  status: "ok" | "stale" | "error";
  error?: string;
  fetchedAt?: number;
}

export interface ModelsStatus {
  /** A network refresh is running. */
  refreshing: boolean;
  sources: ModelSourceStatus[];
}

export type MentionKind =
  | "file" | "folder" | "code" | "doc" | "git" | "composer"
  | "terminal" | "rule" | "branch_diff" | "link" | "element"
  | "skill" | "plugin" | "mcp";

/** Categories shown in the top-level @ menu. */
export type MentionCategory = "files" | "code" | "docs" | "git" | "terminals" | "rules" | "chats" | "branch" | "link" | "skills" | "plugins" | "mcp";

export interface MentionItem {
  path: string;
  name: string;
  kind: MentionKind;
  detail?: string;
  /** Shown dimmed: a disabled plugin, a skill of a disabled plugin, or a disabled MCP server. Still selectable. */
  disabled?: boolean;
}

export interface PendingChangeInfo {
  path: string;
  existedBefore: boolean;
  added?: number;
  removed?: number;
}

// Extension -> webview
export type UiPrefs = { chatTextSize: string; motion?: "full" | "system" | "reduced"; appearance?: "system" | "light" | "dark"; hardwareAcceleration?: boolean; checkForUpdates?: boolean; accentColor?: string; submitWithCtrlEnter: boolean; maxTabCount: number; completionSound: boolean; perTabDrafts: boolean; followUpSuggestions?: boolean };
/** A subagent team as shown in the composer's Project-mode picker. */
export type TeamInfo = { id: string; name: string; description: string; members: string[] };
/** A background command of a conversation that is still running. */
export interface BackgroundJob { id: string; title: string; command: string; startedAt: number }
export type InMessage =
  | { type: "initialState"; mode: Mode; selectedModel: string; activeId?: string; turns: Turn[]; personas: PersonaInfo[]; activePersonaId: string; hasProviders: boolean; teams?: TeamInfo[]; activeTeamIds?: string[]; runningConvIds?: string[]; uiPrefs?: UiPrefs; usedTokens?: number; workspaceState?: ChatWorkspaceState; workspaceRoot?: string; approvalPolicy?: ApprovalPolicy; allowModelOutputEdits?: boolean } & FolderStateFields
  | { type: "workflowState"; queues: Record<string, QueuedMessage[]>; steeringQueues?: Record<string, QueuedMessage[]>; goals: Record<string, ConversationGoal>; parked?: string[]; background?: Record<string, BackgroundJob[]>; liveShells?: Record<string, string[]> }
  | { type: "queueSteeringResult"; convId: string; requestId: string; accepted: boolean }
  | { type: "requestAccepted"; requestId: string; convId: string; created: boolean }
  | { type: "steeringAccepted"; convId: string }
  | { type: "queueDraft"; convId: string; draft: { text: string; attachments: Attachment[] } }
  | ({ type: "conversationSearchResults"; requestId: number; list: ConversationSummary[] } & SearchResultsFields)
  | { type: "configState"; personas: PersonaInfo[]; activePersonaId: string; hasProviders: boolean; teams?: TeamInfo[]; activeTeamIds?: string[]; uiPrefs?: UiPrefs; approvalPolicy?: ApprovalPolicy }
  | { type: "modelsFetched"; models: string[]; modelList?: ModelDef[]; status?: ModelsStatus }
  | { type: "modelSelected"; model: string }
  /** Composer state of the session on screen; sent with initialState/loadConversation/folder switch and on every change. */
  | { type: "sessionState"; convId?: string; state: SessionStateView }
  | { type: "conversations"; list: ConversationSummary[]; activeId?: string; runningConvIds?: string[]; folders?: SessionFolder[]; currentFolderId?: string; groupOrder?: string[] }
  | ({ type: "loadConversation"; activeId?: string; turns: Turn[]; personaId?: string; usedTokens?: number; running?: boolean; workspaceRoot?: string; allowModelOutputEdits?: boolean } & FolderStateFields)
  | FolderSwitchMessage
  | { type: "modelOutputEdited"; convId: string; turns: Turn[] }
  | { type: "error"; convId?: string; message: string }
  | { type: "attachmentsPicked"; attachments: Attachment[] }
  | { type: "fileSearchResults"; requestId: number; items: MentionItem[] }
  | { type: "slashCommands"; requestId: number; commands: import("./components/slashMenu").SlashCommandInfo[] }
  | { type: "mentionSearchResults"; requestId: number; kind: MentionCategory | "quick"; items: MentionItem[] }
  /** Reply to `checkMentions`: mentioned user-scope MCP servers that are configured but disabled. */
  | { type: "mentionCheckResult"; requestId: string; disabled: string[] }
  | { type: "mcpServersEnabled"; requestId: string; enabled: string[] }
  | { type: "insertMention"; mention: MentionItem }
  | { type: "pasteResolved"; requestId: number; mention?: MentionItem }
  | { type: "pendingChanges"; changes: PendingChangeInfo[] }
  | { type: "runStarted"; convId: string; prompt: string; created?: boolean; turns?: Turn[] }
  | { type: "agentEvent"; convId: string; event: AgentEvent }
  | { type: "questionAnswered"; convId: string; callId: string; answers: Record<string, string[]> }
  | { type: "approvalRequest"; convId: string; request: ApprovalRequestInfo }
  | { type: "approvalResolved"; convId: string; requestId: string; approved: boolean }
  /** What a conversation needs from the user, reported by the host because a conversation that is not on screen does not get its transcript events. */
  /** The follow-up offer of a finished run: a two-option question and/or a suggested next prompt (null clears it). */
  | { type: "backgroundOutput"; convId: string; id: string; text: string; done: boolean }
  | { type: "followUps"; convId: string; question: { text: string; options: [{ label: string; message: string }, { label: string; message: string }] } | null; suggestedPrompt: string | null }
  | { type: "threadAttention"; convId: string; state: "question" | "reply" | null }
  | { type: "fileIcon"; filename: string; icon?: FileIconInfo };

/** Icon resolved from the IDE's active file-icon theme (data-URI assets). */
export type FileIconInfo =
  | { kind: "img"; src: string }
  | { kind: "font"; fontFamily: string; src: string; format: string; char: string; color?: string; size?: string };

export type ApprovalActionType = "shell" | "edits" | "delete" | "mcp" | "web" | "outside" | "computer" | "conversation";
export type ApprovalMode = "allow" | "ask" | "review" | "deny";

export interface ApprovalRequestInfo {
  requestId: string;
  convId: string;
  /** Tool call this approval belongs to, so the prompt renders on that tool card. */
  callId?: string;
  toolName: string;
  actionType: ApprovalActionType;
  subject: string;
  detail: string;
  suggestion?: string;
  /** Computer-use consent card; see PendingApproval.consent in @opencursor/core. */
  consent?: { kind: "session" | "app" | "action"; app: string; title: string };
}

// webview -> extension
export type OutMessage =
  | { type: "ready" }
  | { type: "sendMessage"; convId?: string | null; text: string; attachments?: Attachment[]; fromIndex?: number; model?: string; mode?: Mode; revertFiles?: boolean; requestId?: string }
  | { type: "updateChatWorkspace"; state: Partial<ChatWorkspaceState> }
  | { type: "queueAction"; convId: string; id: string; action: "remove" | "run" | "steer" | "up" | "down" | "edit" }
  | { type: "steerMessage"; convId: string; text: string }
  | { type: "forkConversation"; id: string; /** Fork only up to and including this turn. */ turnIndex?: number }
  | { type: "archiveConversation"; id: string; archived: boolean }
  | { type: "pinConversation"; id: string; pinned: boolean }
  | RenameConversationMessage
  | ReorderPinnedMessage
  | SetGroupOrderMessage
  | { type: "searchConversations"; query: string; archived: boolean; requestId: number }
  | { type: "setGoal"; convId?: string; objective: string; tokenBudget?: number }
  | { type: "setGoalStatus"; convId: string; status: GoalStatus }
  | { type: "startReview"; target: ReviewTarget }
  | { type: "listSlashCommands"; requestId: number }
  | { type: "createWorktreeConversation"; title?: string }
  | { type: "continueRun"; always?: boolean }
  | { type: "revertToMessage"; index: number; revertFiles?: boolean }
  | { type: "browseAttachments" }
  | { type: "openSettings"; section?: string }
  | { type: "setApprovalPreset"; preset: "ask" | "review" | "allow" }
  /** Per-session composer edit (SPEC5.md). convId null/absent = the new, unsent session, whose edits become the defaults for new sessions. */
  | { type: "setSessionSetting"; convId?: string | null; patch: SessionSettingPatch }
  | { type: "openBrowserTab"; url?: string }
  | { type: "exportConversation"; convId?: string; format?: "json" | "markdown" }
  | { type: "newConversation"; personaId?: string; folderId?: string }
  | { type: "folderAction"; folderId: string; action: "newChat" | "open" | "locate" }
  | { type: "setPersona"; personaId: string }
  | { type: "selectConversation"; id: string }
  | { type: "deleteConversation"; id: string }
  | { type: "setModelOutputEditing"; convId: string; enabled: boolean }
  | { type: "editModelOutput"; convId: string; turnIndex: number; blockIndex: number; kind: "text" | "thinking" | "steering"; previousText: string; text: string }
  | { type: "cancelRun"; convId?: string }
  | { type: "stopBackground"; convId?: string; id?: string }
  | { type: "watchBackground"; convId?: string; id: string }
  | { type: "unwatchBackground" }
  | { type: "cancelSubagent"; callId: string; reason?: "timeout" | "user" }
  /** The user writes to a working subagent from its transcript tab. agentId: the collaborator when the card belongs to a resumed one. */
  | { type: "messageSubagent"; convId?: string; callId: string; agentId?: string; text: string }
  /** Ask the agent to resume an interrupted subagent. */
  | { type: "resumeSubagent"; convId?: string; callId: string; agentId?: string }
  | { type: "answerQuestion"; callId: string; answers: Record<string, string[]> }
  | { type: "resolveApproval"; requestId: string; approve?: boolean; pattern?: string; addPattern?: "allow" | "deny"; setMode?: ApprovalMode; setComputerApproval?: "ask" | "new-apps" | "auto" }
  | { type: "setMode"; mode: Mode }
  | { type: "setActiveTeams"; teamIds: string[] }
  /** force = explicit refresh (Retry in the model picker); otherwise the host may serve its cache. */
  | { type: "fetchModels"; force?: boolean }
  | { type: "selectModel"; model: string }
  | { type: "saveModelOptions"; modelId: string; options: ModelOption[] }
  /** Resets the overrides of the session the composer belongs to (convId null = the new chat). */
  | { type: "resetModelOptions"; modelId: string; convId: string | null }
  | { type: "searchFiles"; query: string; requestId: number }
  | { type: "searchMentions"; kind: MentionCategory | "quick"; query: string; requestId: number }
  /** Interactive send only: ask the host which mentioned MCP servers are disabled (queued sends never ask). */
  | { type: "checkMentions"; requestId: string; text: string }
  | { type: "enableMcpServers"; requestId: string; servers: string[] }
  | { type: "runInTerminal"; command: string; cwd?: string }
  | { type: "openFile"; path: string; startLine?: number; endLine?: number }
  | { type: "openMention"; kind: MentionKind; path: string }
  | { type: "acceptChange"; path: string }
  | { type: "rejectChange"; path: string }
  | { type: "acceptAllChanges" }
  | { type: "rejectAllChanges" }
  | { type: "diffChange"; path: string }
  | { type: "logError"; message: string; info?: string }
  | { type: "openLog" }
  | { type: "getFileIcon"; filename: string }
  | { type: "resolvePastedCode"; text: string; requestId: number };

