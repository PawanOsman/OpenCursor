/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Message and data contracts for the extensibility track (skills/rules scope, skill zip import/export,
 * MCP server test sessions). Types only: implementations live in skillStore.ts, skillArchive.ts, zipArchive.ts,
 * mcpTest.ts and mcpValidate.ts (see SPEC6-extensibility.md). packages/ui keeps an identical copy in
 * packages/ui/src/settings/extensibility.ts because ui cannot import core.
 */

export type InstructionScope = "project" | "user";
/** Where a listed skill/rule file comes from. "data" is the canonical user store; "external" is read-only. */
export type InstructionOrigin = "project" | "data" | "external" | "plugin";

export interface SkillListing { name: string; description: string; path: string; pluginId?: string; origin: InstructionOrigin; /** Human label of the external source, e.g. "~/.cursor/skills". */ source?: string; }
export interface RuleListing { file: string; path?: string; alwaysApply: boolean; globs: string; description: string; origin: InstructionOrigin; source?: string; }

export interface SkillPreviewEntry { path: string; size: number; kind: "text" | "binary" | "script"; }
export interface SkillPreviewItem { id: string; name: string; description: string; folderName: string; files: SkillPreviewEntry[]; totalBytes: number; warnings: string[]; errors?: string[]; conflict?: { existingPath: string; scope: InstructionScope }; }
export interface SkillPreview { uploadId: string; source: "zip" | "folder" | "file"; items: SkillPreviewItem[]; errors: string[]; warnings?: string[]; }

export type SkillImportRequest =
  | { type: "skillUploadChunk"; requestId: string; uploadId: string; index: number; total: number; name: string; dataBase64: string }
  | { type: "skillPickArchive"; requestId: string }
  | { type: "skillPickFolder"; requestId: string }
  | { type: "skillPreview"; requestId: string; uploadId: string }
  | { type: "skillInstall"; requestId: string; uploadId: string; itemIds: string[]; scope: InstructionScope; overwrite: "replace" | "skip" | "rename" }
  | { type: "skillCancelUpload"; uploadId: string }
  | { type: "skillExport"; requestId: string; path: string }
  | { type: "skillImportExternal"; requestId: string; path: string; overwrite: "replace" | "skip" | "rename" }
  | { type: "createInstruction"; requestId: string; kind: "rule" | "skill"; name: string; scope: InstructionScope; description?: string; alwaysApply?: boolean; globs?: string };

export type SkillImportReply =
  | { type: "skillPreview"; requestId: string; preview?: SkillPreview; error?: string }
  | { type: "skillInstalled"; requestId: string; installed: { name: string; path: string }[]; skipped: string[]; error?: string }
  | { type: "skillExported"; requestId: string; savedTo?: string; error?: string }
  | { type: "instructionCreated"; requestId: string; path?: string; error?: string };

export type McpFailureKind = "command-not-found" | "permission-denied" | "process-exited" | "timeout" | "auth-required" | "auth-failed" | "forbidden" | "network" | "tls" | "protocol" | "invalid-config" | "cancelled" | "unknown";
export interface McpFailure { kind: McpFailureKind; title: string; hint: string; detail?: string; }
export interface McpTestToolInfo { name: string; description?: string; inputSchema?: unknown; annotations?: Record<string, unknown>; }
export interface McpTestSummary { serverName?: string; serverVersion?: string; protocolVersion?: string; tools: McpTestToolInfo[]; resourceCount?: number; resourceTemplateCount?: number; promptCount?: number; elapsedMs: number; }

export type McpTestRequest =
  | { type: "mcpTestStart"; testId: string; config: unknown; timeoutMs?: number; scope?: "user" | "project" }
  | { type: "mcpTestCall"; testId: string; callId: string; tool: string; args: unknown }
  | { type: "mcpTestCancel"; testId: string };
export type McpTestEvent =
  | { type: "mcpTestLog"; testId: string; stream: "stdout" | "stderr" | "info" | "http"; text: string; at: number }
  | { type: "mcpTestPhase"; testId: string; phase: "spawning" | "connecting" | "initialize" | "tools" | "resources" | "prompts" | "ready" }
  | { type: "mcpTestResult"; testId: string; ok: true; summary: McpTestSummary }
  | { type: "mcpTestResult"; testId: string; ok: false; failure: McpFailure; logTail: string }
  | { type: "mcpTestCallResult"; testId: string; callId: string; ok: boolean; text: string; isError?: boolean; truncated?: boolean; elapsedMs: number };

export type SkillChunkAck = { type: "skillChunkAck"; requestId: string; uploadId: string; index: number; error?: string };

export type McpProjectRequest =
  | { type: "mcpProjectSave"; requestId: string; server: unknown; originalName?: string }
  | { type: "mcpProjectDelete"; requestId: string; name: string }
  | { type: "mcpProjectTrust"; requestId: string; name: string; /** `ProjectMcpServerInfo.hash` of the definition the user reviewed. */ hash: string };
export type McpProjectReply = { type: "mcpProjectResult"; requestId: string; ok: boolean; error?: string };

/** A server declared by the open folder (.opencursor/mcp.json, or a foreign .cursor/mcp.json / .mcp.json that needs trust). */
export interface ProjectMcpServerInfo {
  name: string;
  transport: "stdio" | "sse" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  oauth?: { clientId?: string; scopes?: string[] };
  timeoutMs?: number;
  description?: string;
  enabled: boolean;
  foreign: boolean;
  trusted: boolean;
  sourceFile: string;
  /** Hash of this exact definition (`definitionHash`); the page sends it back with `mcpProjectTrust` so trust is granted for what was shown. */
  hash: string;
}

/** Extra fields on the Settings `features` reply. */
export interface FeaturesExtras { workspaceRoot?: string; userContentDir: string; projectMcpServers: ProjectMcpServerInfo[] }
