/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

export interface McpServerConfig {
  name: string;
  transport: "stdio" | "sse" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  oauth?: { clientId?: string; scopes?: string[] };
  enabled: boolean;
  cwd?: string;
  timeoutMs?: number;
  scope?: "user" | "project";
  description?: string;
}

export interface SubagentDef {
  id: string;
  name: string;
  description: string;
  prompt: string;
  readonly: boolean;
  model?: string;
  builtin?: boolean;
}

/** A named group of subagents, selectable as a squad in Project mode. */
export interface TeamDef {
  id: string;
  name: string;
  description: string;
  subagentIds: string[];
  builtin?: boolean;
}

/** Unified hook events covering OpenCursor, Cursor and Claude Code trigger points. */
export type HookEvent =
  | "beforeSubmit"
  | "beforeShell"
  | "beforeMcp"
  | "beforeReadFile"
  | "beforeEdit"
  | "afterEdit"
  | "afterRun"
  | "notification"
  | "subagentStop"
  | "preCompact"
  | "sessionStart"
  | "sessionEnd";

/**
 * Unified event catalog: one label per trigger, with the equivalent native
 * event name for Cursor hooks.json and Claude Code settings.json (when supported).
 */
export const HOOK_EVENTS: { id: HookEvent; label: string; cursor?: string; claude?: string; claudeMatcher?: string }[] = [
  { id: "beforeSubmit", label: "Before prompt submit", cursor: "beforeSubmitPrompt", claude: "UserPromptSubmit" },
  { id: "beforeShell", label: "Before shell command", cursor: "beforeShellExecution", claude: "PreToolUse", claudeMatcher: "Bash" },
  { id: "beforeMcp", label: "Before MCP tool", cursor: "beforeMCPExecution", claude: "PreToolUse" },
  { id: "beforeReadFile", label: "Before file read", cursor: "beforeReadFile", claude: "PreToolUse", claudeMatcher: "Read" },
  { id: "beforeEdit", label: "Before file mutation", claude: "PreToolUse", claudeMatcher: "Write|Edit|NotebookEdit|Delete" },
  { id: "afterEdit", label: "After file edit", cursor: "afterFileEdit", claude: "PostToolUse", claudeMatcher: "Edit" },
  { id: "afterRun", label: "Agent finished (stop)", cursor: "stop", claude: "Stop" },
  { id: "notification", label: "Notification", claude: "Notification" },
  { id: "subagentStop", label: "Subagent finished", claude: "SubagentStop" },
  { id: "preCompact", label: "Before history compaction", claude: "PreCompact" },
  { id: "sessionStart", label: "Session start", claude: "SessionStart" },
  { id: "sessionEnd", label: "Session end", claude: "SessionEnd" },
];

export interface HookDef {
  id: string;
  event: HookEvent;
  command: string;
  enabled: boolean;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  prompt: string;
  builtin?: boolean;
  icon?: string;
}

import { PROVIDER_PRESETS, type ProviderKind } from "@opencursor/core/shared/providerCatalog";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import { OAUTH_PROVIDER_DEFINITIONS, type OAuthProviderKind } from "@opencursor/core/shared/oauthProviders";
export { PROVIDER_PRESETS, POPULAR_KINDS, FREE_KINDS } from "@opencursor/core/shared/providerCatalog";
export type { ProviderKind } from "@opencursor/core/shared/providerCatalog";

export interface ProviderApiKey {
  id: string;
  label: string;
  enabled?: boolean;
  hasKey?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  hasKey?: boolean;
  apiKeys?: ProviderApiKey[];
  apiKeyBalance?: "first" | "round-robin";
  model?: string;
  /** Undefined = enabled. Multiple providers can be enabled at once. */
  enabled?: boolean;
}


/** Built-in "popular" providers shown as connect-by-key cards. */


export interface ModelOption {
  key: string;
  label: string;
  description?: string;
  type: "select" | "toggle";
  values?: string[];
  value: string;
}

export type ModelKind = ProviderKind | OAuthProviderKind;

export interface ModelDef {
  id: string;
  name: string;
  kind: ModelKind | ModelKind[];
  /** Enabled by default in the picker (undefined = true). */
  enabled?: boolean;
  options?: ModelOption[];
  group?: "default" | "other";
  providerId?: string;
  providerName?: string;
  /** Composer/sidebar id for this row (`<scope>::<modelId>`), sent by the host in the settings model list. */
  scopedId?: string;
}

/** Freshness of one model source, as reported with `modelsFetched`. */
export interface ModelSourceStatus {
  /** Sidebar-style source id: `<providerId>`, `__oauth__:<kind>` or `__ollama__`. */
  scope: string;
  /** Settings-style provider id: `<providerId>`, `oauth:<kind>` or `ollama`. */
  providerId: string;
  providerName: string;
  /** "stale" = last refresh failed, last-known models shown; "error" = failed with nothing to show. */
  status: "ok" | "stale" | "error";
  error?: string;
  fetchedAt?: number;
}

export interface ModelsStatus {
  /** A network refresh is running. */
  refreshing: boolean;
  sources: ModelSourceStatus[];
}

/** Sidebar-style source scope for a settings-style provider id (`oauth:<kind>` → `__oauth__:<kind>`, `ollama` → `__ollama__`). */
export function scopeForProviderId(providerId: string): string {
  if (providerId.startsWith("oauth:")) return `__oauth__:${providerId.slice("oauth:".length)}`;
  if (providerId === "ollama" || providerId === "local:ollama") return "__ollama__";
  return providerId;
}

/** Scoped enable/disable key for a model row: its `scopedId`, else `<scope>::<id>`, else the bare id. */
export function modelRowKey(model: Pick<ModelDef, "id" | "providerId" | "scopedId">): string {
  return model.scopedId || (model.providerId ? `${scopeForProviderId(model.providerId)}::${model.id}` : model.id);
}

/**
 * Effective enablement of one model row (contract: a scoped entry wins over a bare one,
 * else the catalog default applies).
 */
export function isModelRowEnabled(
  model: Pick<ModelDef, "id" | "providerId" | "scopedId">,
  enabledModels: readonly string[],
  disabledModels: readonly string[],
  defaultOn: (id: string) => boolean,
): boolean {
  const key = modelRowKey(model);
  if (key !== model.id) {
    if (disabledModels.includes(key)) return false;
    if (enabledModels.includes(key)) return true;
  }
  if (disabledModels.includes(model.id)) return false;
  if (enabledModels.includes(model.id)) return true;
  return defaultOn(model.id);
}

/**
 * Set the enablement of some rows without changing any other row. A legacy bare entry shared
 * with rows outside `targets` is first converted into explicit scoped entries for those rows,
 * then removed, so toggling one provider's row never flips another provider's copy.
 */
export function setModelRowsEnabled(
  targets: readonly Pick<ModelDef, "id" | "providerId" | "scopedId">[],
  enable: boolean,
  allRows: readonly Pick<ModelDef, "id" | "providerId" | "scopedId">[],
  enabledModels: readonly string[],
  disabledModels: readonly string[],
  defaultOn: (id: string) => boolean,
): { enabledModels: string[]; disabledModels: string[] } {
  const en = new Set(enabledModels);
  const dis = new Set(disabledModels);
  const targetKeys = new Set(targets.map(modelRowKey));
  const read = (row: Pick<ModelDef, "id" | "providerId" | "scopedId">) => isModelRowEnabled(row, [...en], [...dis], defaultOn);
  for (const target of targets) {
    const key = modelRowKey(target);
    if (key !== target.id && (en.has(target.id) || dis.has(target.id))) {
      // Pin every other row that currently relies on this bare entry, then drop it.
      const seen = new Set<string>();
      for (const row of allRows) {
        const rowKey = modelRowKey(row);
        if (row.id !== target.id || targetKeys.has(rowKey) || rowKey === row.id || seen.has(rowKey)) continue;
        seen.add(rowKey);
        if (en.has(rowKey) || dis.has(rowKey)) continue;
        if (read(row)) en.add(rowKey);
        else dis.add(rowKey);
      }
      en.delete(target.id);
      dis.delete(target.id);
    }
    if (enable) { dis.delete(key); en.add(key); }
    else { en.delete(key); if (defaultOn(target.id)) dis.add(key); }
  }
  return { enabledModels: [...en], disabledModels: [...dis] };
}

export interface LlamacppServerConfig {
  host?: string;
  port?: number;
  ctxSize?: number;
  jinja?: boolean;
  flashAttn?: "on" | "off" | "auto";
  nGpuLayers?: string;
  threads?: number;
  parallel?: number;
  batchSize?: number;
  ubatchSize?: number;
  cacheTypeK?: string;
  cacheTypeV?: string;
  mmprojPath?: string;
  draftModelPath?: string;
  specDraftNMax?: number;
  draftNGpuLayers?: string;
  noMmap?: boolean;
  mlock?: boolean;
  extraArgs?: string;
}

export interface LlamacppModel {
  id: string;
  name: string;
  filePath: string;
  repo?: string;
  file: string;
  sizeBytes?: number;
  port: number;
  autoLoad: boolean;
  useCustomConfig?: boolean;
  contextLength?: number;
  config?: LlamacppServerConfig;
}

export interface LlamacppStatus {
  installed: boolean;
  states?: Record<string, string>;
  endpoints?: Record<string, string>;
  running: Record<string, boolean>;
  loading: Record<string, boolean>;
  errors: Record<string, string>;
  logs: Record<string, string[]>;
}

export interface HfGgufResult {
  repo: string;
  file: string;
  sizeBytes?: number;
  downloads?: number;
  likes?: number;
  sha256?: string;
}

export interface OllamaModel {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
}

export interface OllamaStatus {
  installed: boolean;
  reachable?: boolean;
  endpoint?: string;
  version?: string;
  states?: Record<string, string>;
  progress?: Record<string, string>;
  capabilities?: Record<string, string[]>;
  loaded?: Record<string, { sizeBytes?: number; vramBytes?: number; contextLength?: number; expiresAt?: string }>;
  pulling: Record<string, number>;
  errors: Record<string, string>;
}

export interface OllamaLibraryModel {
  name: string;
  description?: string;
  pulls?: string;
}

export type OAuthKind = OAuthProviderKind;

export interface OAuthAccountInfo {
  id: string;
  kind: OAuthKind;
  email?: string;
  accountId?: string;
  disabled?: boolean;
}

export type OAuthBalanceStrategy = "first" | "round-robin" | "highest-limit" | "nearest-reset";

export const BALANCE_OPTIONS: { value: OAuthBalanceStrategy; label: string; desc: string }[] = [
  { value: "first", label: "First account", desc: "Prefer the first enabled account, then fail over" },
  { value: "round-robin", label: "Round robin", desc: "Rotate between enabled accounts per request" },
  { value: "highest-limit", label: "Highest remaining limit", desc: "Pick the account with the most quota left" },
  { value: "nearest-reset", label: "Nearest reset time", desc: "Pick the account whose quota resets soonest" },
];

export interface OAuthLimit {
  label: string;
  /** Percent of the quota still available (0–100). */
  remaining: number;
  limit: number;
  resetsAt?: number;
}

export interface OAuthStatus {
  accounts: OAuthAccountInfo[];
  pending?: OAuthKind;
  /** Authorization URL for the current pending login; contains no tokens or verifier. */
  authorizationUrl?: string;
  loginMethod?: "browser" | "device-code" | "import-token";
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  errors: Partial<Record<OAuthKind, string>>;
  balanceStrategy?: OAuthBalanceStrategy;
  balanceStrategies?: Partial<Record<OAuthKind, OAuthBalanceStrategy>>;
}

export const OAUTH_LABEL = Object.fromEntries(OAUTH_PROVIDER_DEFINITIONS.map(provider => [provider.kind, provider.label])) as Record<OAuthKind, string>;

export const OAUTH_PROVIDERS: { kind: OAuthKind; label: string; sub: string }[] = OAUTH_PROVIDER_DEFINITIONS.map(provider => ({ ...provider }));

export interface FeatureConfig {
  providers: ProviderConfig[];
  activeProviderId: string;
  modelOptions: Record<string, ModelOption[]>;
  customModels: ModelDef[];
  mcpServers: McpServerConfig[];
  subagents: SubagentDef[];
  teams: TeamDef[];
  activeTeamIds: string[];
  subagentModel: string;
  autoJudgeModel: string;
  hooks: HookDef[];
  enabledModels: string[];
  disabledModels: string[];
  customPersonas: Persona[];
  activePersonaId: string;
  hiddenPersonaIds: string[];
  disabledLocalModels: string[];
  llamacppModels: LlamacppModel[];
  llamacppContextLength: number;
  llamacppConfig: LlamacppServerConfig;
  notifyOnComplete: boolean;
  autoGenerateTitles: boolean;
  trackUsage: boolean;
  chatTextSize: "compact" | "default" | "large";
  motion: "full" | "system" | "reduced";
  appearance: "system" | "light" | "dark";
  hardwareAcceleration: boolean;
  checkForUpdates: boolean;
  /** "#rrggbb"; empty means the default brand purple. */
  accentColor: string;
  submitWithCtrlEnter: boolean;
  maxTabCount: number;
  perTabDrafts: boolean;
  maxAgentSteps: number;
  /** Per-tool hard timeout overrides in seconds (empty = built-in defaults). */
  toolTimeoutsSec: Record<string, number>;
  autoContinue: boolean;
  completionSound: boolean;
  followUpSuggestions: boolean;
  webSearchEnabled: boolean;
  webFetchEnabled: boolean;
  approvalPolicy: ApprovalPolicy;
  indexingEnabled: boolean;
  indexNewFolders: boolean;
  /** Computer use (desktop app only). The host normalises it; see @opencursor/core agent/computer/settings. */
  computerUse: ComputerUseConfig;
  /** Defaults for new chats that have no other home in Settings (mirror of FeatureConfig.newChat in the core feature store). */
  newChat?: { mode: string; computerEnabled?: boolean; customModes?: Record<string, ApprovalMode> };
  /** Device for local embeddings: "cpu" (default), "dml:<adapter>", "cuda:<index>" or "coreml". */
  embedAccelerator?: string;
}

// ---- Approval policy (mirror of src/agent/approvalPolicy.ts) ----
export type ApprovalMode = "allow" | "ask" | "review" | "deny";
export interface ApprovalRule {
  mode: ApprovalMode;
  allowlist: string[];
  denylist: string[];
}
export type ApprovalActionType = "shell" | "edits" | "delete" | "mcp" | "web" | "outside" | "computer" | "conversation";
export type ApprovalPolicy = Record<ApprovalActionType, ApprovalRule>;

const approvalRule = (mode: ApprovalMode): ApprovalRule => ({ mode, allowlist: [], denylist: [] });
export const DEFAULT_APPROVAL: ApprovalPolicy = {
  shell: approvalRule("ask"),
  edits: approvalRule("ask"),
  delete: approvalRule("ask"),
  mcp: approvalRule("ask"),
  web: approvalRule("ask"),
  outside: approvalRule("ask"),
  computer: approvalRule("ask"),
  conversation: approvalRule("ask"),
};

/** Cumulative token usage for one model (host: usageStore). */
export interface ModelUsage {
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  cacheReadInputTokens?: number;
  cacheWriteReported?: boolean;
  promptTokens: number;
  completionTokens: number;
  requests: number;
  lastUsed: number;
}

export interface McpStatus {
  name: string;
  connected: boolean;
  toolCount: number;
  tools?: string[];
  error?: string;
  authState?: "none" | "required" | "authorizing" | "authenticated";
  scope?: "user" | "project";
  failure?: { kind: string; title: string; hint: string; detail?: string };
}

export interface RuleInfo {
  file: string;
  path?: string;
  alwaysApply: boolean;
  globs: string;
  description: string;
  origin?: "project" | "data" | "external" | "plugin";
  source?: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  pluginId?: string;
  origin?: "project" | "data" | "external" | "plugin";
  source?: string;
}

export const EMPTY_FEATURES: FeatureConfig = {
  providers: [],
  activeProviderId: "",
  modelOptions: {},
  customModels: [],
  mcpServers: [],
  subagents: [],
  teams: [],
  activeTeamIds: [],
  subagentModel: "",
  autoJudgeModel: "",
  hooks: [],
  enabledModels: [],
  disabledModels: [],
  customPersonas: [],
  activePersonaId: "default",
  hiddenPersonaIds: [],
  disabledLocalModels: [],
  llamacppModels: [],
  llamacppContextLength: 65536,
  llamacppConfig: { host: "127.0.0.1", ctxSize: 65536, jinja: true, flashAttn: "auto", nGpuLayers: "auto", parallel: 1 },
  notifyOnComplete: true,
  autoGenerateTitles: true,
  trackUsage: true,
  chatTextSize: "default",
  motion: "full",
  appearance: "system",
  hardwareAcceleration: true,
  checkForUpdates: true,
  accentColor: "",
  submitWithCtrlEnter: false,
  maxTabCount: 0,
  perTabDrafts: false,
  maxAgentSteps: 50,
  toolTimeoutsSec: {},
  autoContinue: false,
  completionSound: false,
  followUpSuggestions: true,
  webSearchEnabled: true,
  webFetchEnabled: true,
  approvalPolicy: DEFAULT_APPROVAL,
  indexingEnabled: true,
  indexNewFolders: true,
  computerUse: DEFAULT_COMPUTER_USE,
  newChat: { mode: "agent" },
};

export function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}
