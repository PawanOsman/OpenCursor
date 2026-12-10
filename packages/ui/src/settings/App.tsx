/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { Select } from "../shared/Select";
import { Icon, IconName } from "../shared/icons";
import { vscode, requestHostClose } from "../shared/vscode";
import { ApprovalActionType, ApprovalMode, ApprovalPolicy, DEFAULT_APPROVAL, EMPTY_FEATURES, FeatureConfig, LlamacppStatus, McpStatus, ModelDef, modelRowKey, ModelsStatus, ModelUsage, OAUTH_LABEL, OAuthStatus, OllamaModel, OllamaStatus, Persona, RuleInfo, SkillInfo, uid } from "./features";
import type { ProjectMcpServerInfo } from "./extensibility";
import { BrowserPanel, ComputerPanel, HooksPanel, LlamacppPanel, McpPanel, ModelsPanel, OAuthAccountCard, OllamaPanel, PersonasPanel, ProvidersPanel, RulesPanel, SubagentsPanel } from "./FeaturePanels";
import { ModelSelect } from "../shared/ModelSelect";
import { INITIAL_SAVE_STATE, SAVED_LINGER_MS, SAVE_TIMEOUT_MS, saveLabel, saveReducer } from "./saveFlow";
import { isDesktop, hostCopy } from "../shared/host";
import { RemoteAccessPanel } from "./panels/RemoteAccessPanel";
import { PortablePanel } from "./panels/PortablePanel";
import { CacheUsage } from "./CacheUsage";
import { SshPanel } from "./panels/SshPanel";
import { DocsSection, type DocSourceInfo, type DocsStatus } from "./DocsSection";
import { ControlLabelContext, Toggle } from "./panels/Toggle";
import { ApprovalRulesEditor } from "../shared/rules/ApprovalRulesEditor";
import { setMotionPreference, type MotionPreference } from "../shared/motionPreference";
import { NewChatDefaultsCard } from "./panels/NewChatDefaultsCard";
import { AccentColorField } from "./panels/AccentColorField";
import { applyAccent } from "../shared/accentColor";

interface Settings {
  model: string;
  maxResponseLength: number;
  enableWorkspaceContext: boolean;
  enableFileReading: boolean;
  enableTerminalSuggestions: boolean;
  systemPrompt: string;
}

const DEFAULTS: Settings = {
  model: "",
  maxResponseLength: 0,
  enableWorkspaceContext: true,
  enableFileReading: true,
  enableTerminalSuggestions: true,
  systemPrompt: "",
};

type Section = "general" | "appearance" | "usage" | "agents" | "providers" | "models" | "llamacpp" | "ollama" | "behavior" | "personas" | "rules" | "subagents" | "mcp" | "computer" | "ssh" | "browser" | "remote" | "portable" | "hooks" | "indexing" | "advanced" | "about";

interface IndexStatus {
  indexing: boolean;
  paused?: boolean;
  done: number;
  total: number;
  files: number;
  chunks: number;
  model: string;
  backend?: "local" | "remote";
  device?: string | null;
  accelerator?: "gpu" | "cpu" | "remote" | "pending";
  deviceLabel?: string;
  acceleratorId?: string;
  acceleratorError?: string;
  modelRepo?: string;
  modelDtype?: string;
  modelPooling?: string;
  modelDim?: number;
  remoteBaseUrl?: string;
  runtime?: string;
  platform?: string;
  limitReason?: string;
}
interface EmbedModel {
  id: string;
  name: string;
}

// The navigation rail in a few captioned groups: models and where they come from, how the agent works,
// what the desktop app connects to, and the rest. `group` starts a new caption.
const NAV: { id: Section; label: string; icon: IconName; group?: string }[] = [
  { id: "general", label: "General", icon: "settings" },
  { id: "appearance", label: "Appearance", icon: "image" },
  { id: "providers", label: "Providers", icon: "globe", group: "Models" },
  { id: "models", label: "Models", icon: "model" },
  { id: "llamacpp", label: "llama.cpp", icon: "database" },
  { id: "ollama", label: "Ollama", icon: "database" },
  { id: "usage", label: "Usage & Quota", icon: "history" },
  { id: "agents", label: "Agents", icon: "agent", group: "Agent" },
  { id: "behavior", label: "Behavior", icon: "tools" },
  { id: "personas", label: "Personas", icon: "bot" },
  { id: "rules", label: "Rules & Skills", icon: "ruler" },
  { id: "subagents", label: "Subagents & Teams", icon: "agent" },
  { id: "mcp", label: "Tools & MCPs", icon: "task" },
  ...(isDesktop ? [{ id: "computer" as const, label: "Computer use", icon: "laptop" as const }] : []),
  { id: "hooks", label: "Hooks", icon: "infinity" },
  { id: "indexing", label: "Indexing & Docs", icon: "database" },
  ...(isDesktop ? [{ id: "ssh" as const, label: "Remote / SSH", icon: "terminal" as const, group: "Desktop" }] : []),
  ...(isDesktop ? [{ id: "browser" as const, label: "Browser", icon: "globe" as const }] : []),
  ...(isDesktop ? [{ id: "remote" as const, label: "Remote access", icon: "link" as const }] : []),
  ...(isDesktop ? [{ id: "portable" as const, label: "Portable data", icon: "shieldCheck" as const }] : []),
  { id: "advanced", label: "Advanced", icon: "fileCode", group: "More" },
  { id: "about", label: "About", icon: "book" },
];

/** Built-in tool hard timeouts (seconds). Keep in sync with src/agent/tools/shared.ts. */
const TOOL_TIMEOUT_DEFAULTS: { name: string; sec: number }[] = [
  { name: "Shell", sec: 45 },
  { name: "AwaitShell", sec: 60 },
  { name: "Grep", sec: 20 },
  { name: "Glob", sec: 20 },
  { name: "FileSearch", sec: 15 },
  { name: "SemanticSearch", sec: 30 },
  { name: "SearchDocs", sec: 25 },
  { name: "ListDir", sec: 10 },
  { name: "Read", sec: 15 },
  { name: "ReadLints", sec: 15 },
  { name: "WebSearch", sec: 20 },
  { name: "WebFetch", sec: 25 },
  { name: "StrReplace", sec: 20 },
  { name: "Write", sec: 20 },
  { name: "Delete", sec: 10 },
  { name: "EditNotebook", sec: 20 },
  { name: "CallMcpTool", sec: 45 },
  { name: "FetchMcpResource", sec: 30 },
  { name: "ListMcpResources", sec: 15 },
  { name: "TodoWrite", sec: 15 },
  { name: "TodoRead", sec: 15 },
  { name: "WritePlan", sec: 10 },
  { name: "SwitchMode", sec: 5 },
  { name: "PresentFiles", sec: 10 },
  ...(isDesktop ? [{ name: "Computer", sec: 90 }] : []),
];

/** Search terms per section so the nav filter finds settings inside pages too. */
const SECTION_KEYWORDS: Partial<Record<Section, string>> = {
  general: (isDesktop ? "" : "editor settings keyboard shortcuts ") + "check for updates new version download defaults for new chats default model mode persona approval computer use teams notifications privacy chat titles auto judge model completion sound reset animations motion reduced system",
  usage: "tokens quota limits plan usage oauth account rate limit",
  appearance: "theme light dark mode system accent color text size font animations motion reduced hardware acceleration gpu rendering",
  agents: "submit ctrl enter max tab count web search fetch context conversation tool timeout shell grep",
  models: "enable disable model catalog reasoning effort thinking context",
  providers: "api key openai anthropic google openrouter oauth custom base url connect",
  behavior: "workspace context file reading terminal tools auto edits approval allow deny ask review policy allowlist denylist commands mcp web",
  personas: "persona system prompt custom",
  rules: "rules skills agents.md always apply glob",
  subagents: "subagents teams squad project mode delegate task tool members roster subagent model",
  mcp: "mcp tools servers",
  ssh: "ssh remote host server openssh config known_hosts key proxyjump jump terminal fingerprint password agent",
  computer: "computer use screen mouse keyboard screenshot desktop control automation approval emergency stop audit clipboard",
  browser: "browser user agent headers request response override proxy socks pac cookies third-party certificate dns hosts webrtc geolocation timezone devtools downloads agent allow deny domain permissions javascript images popups search engine start page profile",
  remote: "remote access web browser phone tunnel cloudflare cloudflared trycloudflare token sign in port server",
  portable: "portable usb drive data folder passphrase password encryption keys api keys login tokens unlock another pc computer",
  hooks: "hooks events commands",
  indexing: "codebase index embedding docs semantic sync",
  advanced: "system prompt custom instructions",
  about: "about version license author github repository open source mit pawan osman",
};

/** A group of related settings separated by subtle rules. */
function Group({ children }: { children: React.ReactNode }) {
  return <div className="settings-group">{children}</div>;
}

function NumInput({
  value,
  onChange,
  step,
  min,
  max,
  placeholder,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  step?: string;
  min?: string;
  max?: string;
  placeholder?: string;
}) {
  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      placeholder={placeholder}
      value={value == null ? "" : value}
      onChange={(e) => {
        const t = e.target.value.trim();
        onChange(t === "" ? null : Number(t));
      }}
    />
  );
}

function Row({
  title,
  desc,
  stacked,
  children,
}: {
  title: string;
  desc: string;
  stacked?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={"row" + (stacked ? " stacked" : "")}>
      <div className="row-text">
        <div className="row-title">{title}</div>
        <div className="row-desc">{desc}</div>
      </div>
      <ControlLabelContext.Provider value={title}>
        {stacked ? children : <div className="row-control">{children}</div>}
      </ControlLabelContext.Provider>
    </div>
  );
}

function fmtTokens(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

function UsagePanel({
  usage,
  oauthStatus,
  features,
  setFeatures,
}: {
  usage: Record<string, ModelUsage>;
  oauthStatus: OAuthStatus;
  features: FeatureConfig;
  setFeatures: (p: Partial<FeatureConfig>) => void;
}) {
  const [pending, setPending] = React.useState<"refresh" | "reset">();
  const [notice, setNotice] = React.useState<{ text: string; error?: boolean }>();
  const [quotaRefresh, setQuotaRefresh] = React.useState(0);
  const actionRef = React.useRef<{ requestId: string; action: "refresh" | "reset"; timer: number } | undefined>(undefined);
  React.useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = event.data;
      const active = actionRef.current;
      if (message?.type !== "usageActionResult" || !active || message.requestId !== active.requestId || message.action !== active.action) return;
      if (!["success", "cancelled", "error"].includes(message.status)) return;
      window.clearTimeout(active.timer);
      actionRef.current = undefined;
      setPending(undefined);
      setNotice(message.status === "error"
        ? { text: message.error || "The usage action failed. Try again.", error: true }
        : { text: message.status === "cancelled" ? "Usage reset cancelled." : active.action === "reset" ? "Recorded usage reset." : "Local usage refreshed. Account quota results are shown below." });
    };
    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
      if (actionRef.current) window.clearTimeout(actionRef.current.timer);
      actionRef.current = undefined;
    };
  }, []);
  const runAction = (action: "refresh" | "reset") => {
    if (actionRef.current) return;
    const requestId = uid("usage");
    const timer = window.setTimeout(() => {
      if (actionRef.current?.requestId !== requestId) return;
      actionRef.current = undefined;
      setPending(undefined);
      setNotice({ text: "No response received. Refresh to check the current usage before trying again.", error: true });
    }, 30_000);
    actionRef.current = { requestId, action, timer };
    setPending(action);
    setNotice(undefined);
    if (action === "refresh") setQuotaRefresh(value => value + 1);
    vscode.postMessage({ type: action === "refresh" ? "getUsage" : "resetUsage", requestId });
  };
  const rows = Object.entries(usage).sort((a, b) => b[1].lastUsed - a[1].lastUsed);
  const totals = rows.reduce(
    (t, [, u]) => ({ p: t.p + u.promptTokens, c: t.c + u.completionTokens, r: t.r + u.requests }),
    { p: 0, c: 0, r: 0 }
  );
  const max = Math.max(1, ...rows.map(([, u]) => u.promptTokens + u.completionTokens));
  return (
    <>
      <h1 className="page-title">Usage &amp; Quota</h1>

      <div className="section-label">Token Usage</div>
      <div className="index-card">
        <div className="index-card-title">Total</div>
        <p className="row-desc">
          {fmtTokens(totals.p)} input · {fmtTokens(totals.c)} output tokens across {totals.r} request attempt{totals.r === 1 ? "" : "s"} with reported usage. Includes billed retries. Tracked locally on this machine.
        </p>
        {rows.length === 0 ? (
          <div className="empty-card" style={{ marginTop: 12 }}>No usage recorded yet. Start chatting to see per-model token usage.</div>
        ) : (
          <div style={{ marginTop: 14 }}>
            {rows.map(([model, u]) => {
              const total = u.promptTokens + u.completionTokens;
              return (
                <div key={model} style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4, gap: 12 }}>
                    <span style={{ fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model}</span>
                    <span className="row-desc" style={{ flex: "0 0 auto" }}>
                      {fmtTokens(u.promptTokens)} in · {fmtTokens(u.completionTokens)} out · {u.requests} req
                    </span>
                  </div>
                  <div className="row-desc" style={{ marginBottom: 4 }}><CacheUsage usage={u} /></div>
                  <div className="index-bar"><div className="index-bar-fill" style={{ width: `${Math.max(2, Math.round((total / max) * 100))}%` }} /></div>
                </div>
              );
            })}
          </div>
        )}
        <div className="index-actions">
          <button className="btn-secondary" disabled={!!pending} onClick={() => runAction("refresh")}>
            <Icon name="reset" /> {pending === "refresh" ? "Refreshing…" : "Refresh"}
          </button>
          <button
            className="btn-secondary danger"
            disabled={rows.length === 0 || !!pending}
            onClick={() => runAction("reset")}
          >
            <Icon name="trash" /> {pending === "reset" ? "Awaiting reset…" : "Reset Usage"}
          </button>
        </div>
        {notice && <p className="row-desc" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      </div>

      <Group>
        <Row title="Track Usage" desc="Record per-model token usage locally. No data ever leaves your machine.">
          <Toggle checked={features.trackUsage !== false} onChange={(v) => setFeatures({ trackUsage: v })} />
        </Row>
      </Group>

      <div className="section-label">Account Quota</div>
      <p className="panel-hint">Rate-limit windows for your connected OAuth accounts ({oauthStatus.accounts.map((a) => OAUTH_LABEL[a.kind]).join(", ") || "none connected"}).</p>
      {oauthStatus.accounts.length === 0 ? (
        <div className="empty-card">
          No OAuth accounts connected. Add one in the <strong>Providers → OAuth Accounts</strong> tab to see its quota here.
        </div>
      ) : (
        oauthStatus.accounts.map((a) => <OAuthAccountCard key={a.id} account={a} defaultOpen refreshToken={quotaRefresh} />)
      )}
    </>
  );
}

/** Provider models usable for embeddings (id mentions embed/embedding). */
const isEmbeddingModel = (id: string) => /embed/i.test(id);

interface EmbedAccelerator {
  id: string;
  kind: "cpu" | "gpu";
  backend: string;
  name: string;
  memoryBytes?: number;
}

const BACKEND_LABEL: Record<string, string> = { dml: "DirectML", cuda: "CUDA", coreml: "Core ML" };

function acceleratorLabel(a: EmbedAccelerator): string {
  if (a.kind === "cpu") return "CPU (recommended)";
  const vram = a.memoryBytes ? ` · ${Math.round(a.memoryBytes / 1024 ** 3)} GB` : "";
  return `${a.name}${vram}`;
}

/** Device picker for local embeddings. GPUs are listed by the host (DXGI / nvidia-smi / Core ML). */
function EmbedDeviceRow({ status, features }: { status: IndexStatus; features: FeatureConfig }) {
  const [accelerators, setAccelerators] = React.useState<EmbedAccelerator[] | null>(null);
  React.useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.data?.type === "embedAccelerators") setAccelerators(event.data.accelerators || []);
    };
    window.addEventListener("message", listener);
    vscode.postMessage({ type: "embedAcceleratorsGet" });
    return () => window.removeEventListener("message", listener);
  }, []);
  const selected = features.embedAccelerator || status.acceleratorId || "cpu";
  const list = accelerators ?? [{ id: "cpu", kind: "cpu", backend: "cpu", name: "CPU" }];
  // A saved GPU that is no longer present stays visible so the setting isn't silently lost.
  const options = list.some((a) => a.id === selected) ? list : [...list, { id: selected, kind: "gpu", backend: selected.split(":")[0], name: "Saved GPU (not detected)" } as EmbedAccelerator];
  const remote = status.backend === "remote";
  return (
    <Row
      title="Run Embeddings On"
      desc={remote
        ? "The selected embedding model runs on its provider; this applies to local models."
        : status.acceleratorError
        ? `The selected GPU could not be used, so embeddings run on the CPU: ${status.acceleratorError}`
        : "CPU keeps the GPU free and works everywhere. A dedicated GPU is usually much faster; integrated GPUs can be slower than the CPU."}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Select
          aria-label="Embedding device"
          value={selected}
          disabled={remote || status.indexing || accelerators === null}
          onChange={(event) => vscode.postMessage({ type: "setEmbedAccelerator", id: event.target.value })}
          style={{ maxWidth: 300 }}
        >
          {options.map((a) => <option key={a.id} value={a.id} title={BACKEND_LABEL[a.backend]}>{acceleratorLabel(a)}</option>)}
        </Select>
        <button
          className="btn-ghost sm"
          title="Detect GPUs again"
          aria-label="Detect GPUs again"
          disabled={accelerators === null}
          onClick={() => { setAccelerators(null); vscode.postMessage({ type: "embedAcceleratorsGet", refresh: true }); }}
        >
          <Icon name="reset" />
        </button>
      </div>
    </Row>
  );
}

function IndexingPanel({
  status,
  models,
  modelList,
  docs,
  docsStatus,
  features,
  setFeatures,
}: {
  status: IndexStatus;
  models: EmbedModel[];
  modelList: ModelDef[];
  docs: DocSourceInfo[];
  docsStatus: DocsStatus;
  features: FeatureConfig;
  setFeatures: (p: Partial<FeatureConfig>) => void;
}) {
  const pct = status.total > 0 ? Math.round((status.done / status.total) * 100) : status.files > 0 ? 100 : 0;
  const remoteEmbed = modelList.filter((m) => isEmbeddingModel(m.id));
  const accel = status.accelerator || "pending";
  const accelClass =
    accel === "gpu" ? "gpu" : accel === "cpu" ? "cpu" : accel === "remote" ? "remote" : "pending";
  const accelText =
    accel === "gpu" ? "GPU" : accel === "cpu" ? "CPU" : accel === "remote" ? "Remote" : "Loading...";
  return (
    <>
      <h1 className="page-title">Indexing &amp; Docs</h1>
      <div className="section-label">Codebase</div>
      <div className="index-card">
        <div className="index-card-title">Codebase Indexing</div>
        <p className="row-desc">
          Embed codebase for improved contextual understanding and knowledge. Embeddings and metadata are
          stored locally on your machine - your code never leaves your computer. The index persists across
          restarts; only new or changed files are re-embedded.
        </p>
        <div className="index-divider" />
        <Row title="Enable Indexing" desc="When off, background embedding stops. Existing index files stay on disk; text search remains available.">
          <Toggle
            checked={features.indexingEnabled !== false}
            onChange={(v) => setFeatures({ indexingEnabled: v })}
          />
        </Row>
        <div className="index-progress" style={{ opacity: features.indexingEnabled === false ? 0.5 : 1 }}>
          <div className="index-progress-pct">{pct}%</div>
          <div className="index-bar">
            <div className="index-bar-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="index-progress-meta">
            {features.indexingEnabled === false
              ? `Disabled - ${status.files} files on disk`
              : status.paused
              ? `Paused - ${status.files} files / ${status.chunks || 0} chunks indexed${status.total > status.done ? ` (${status.total - status.done} left in the last sync)` : ""}`
              : status.indexing
              ? `Indexing ${status.done} / ${status.total} files...`
              : `${status.files} files / ${status.chunks || 0} chunks`}
          </div>
          {status.limitReason && <div className="index-progress-meta" role="status">{status.limitReason}</div>}
        </div>
        <div className="index-divider" />
        <div className="index-runtime">
          <div className="index-runtime-head">
            <span className={`index-accel-badge ${accelClass}`}>{accelText}</span>
            <span className="index-runtime-device">{status.deviceLabel || "-"}</span>
          </div>
          <dl className="index-tech">
            <div>
              <dt>Model</dt>
              <dd>
                <code>{status.model}</code>
              </dd>
            </div>
            {status.modelRepo && (
              <div>
                <dt>Repo</dt>
                <dd>
                  <code>{status.modelRepo}</code>
                </dd>
              </div>
            )}
            {status.modelDtype && (
              <div>
                <dt>Dtype</dt>
                <dd>
                  <code>{status.modelDtype}</code>
                </dd>
              </div>
            )}
            {status.modelPooling && (
              <div>
                <dt>Pooling</dt>
                <dd>
                  <code>{status.modelPooling}</code>
                </dd>
              </div>
            )}
            {status.modelDim != null && (
              <div>
                <dt>Dimensions</dt>
                <dd>
                  <code>{status.modelDim}</code>
                </dd>
              </div>
            )}
            {status.device != null && status.device !== "" && (
              <div>
                <dt>ONNX EP</dt>
                <dd>
                  <code>{status.device}</code>
                </dd>
              </div>
            )}
            <div>
              <dt>Backend</dt>
              <dd>
                <code>{status.backend || "local"}</code>
              </dd>
            </div>
            {status.remoteBaseUrl && (
              <div>
                <dt>Endpoint</dt>
                <dd>
                  <code>{status.remoteBaseUrl}</code>
                </dd>
              </div>
            )}
            <div>
              <dt>Runtime</dt>
              <dd>
                <code>{status.runtime || "—"}</code>
              </dd>
            </div>
            <div>
              <dt>Platform</dt>
              <dd>
                <code>{status.platform || "—"}</code>
              </dd>
            </div>
          </dl>
        </div>
        <div className="index-divider" />
        <div className="index-model-row">
          <span className="index-model-label">Embedding model</span>
          <ModelSelect
            models={remoteEmbed}
            value={status.model}
            onChange={(id) => !status.indexing && features.indexingEnabled !== false && vscode.postMessage({ type: "setEmbedModel", modelId: id })}
            customItems={models.map((m) => ({ value: m.id, label: m.name, desc: "local - runs on your machine" }))}
            style={{ maxWidth: 260 }}
          />
          <div className="index-actions" style={{ marginTop: 0, marginLeft: "auto" }}>
            {status.paused ? (
              <button className="btn-secondary" disabled={features.indexingEnabled === false} onClick={() => vscode.postMessage({ type: "resumeIndex" })} title="Continue indexing; files already embedded are skipped">
                <Icon name="play" /> Resume
              </button>
            ) : status.indexing ? (
              <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "pauseIndex" })} title="Stop after the current batch and keep progress. Indexing stays enabled.">
                <Icon name="stop" /> Pause
              </button>
            ) : (
              <button className="btn-secondary" disabled={features.indexingEnabled === false} onClick={() => vscode.postMessage({ type: "syncIndex" })}>
                <Icon name="reset" /> Sync
              </button>
            )}
            <button className="btn-secondary danger" disabled={status.indexing} onClick={() => vscode.postMessage({ type: "deleteIndex" })}>
              <Icon name="trash" /> Delete Index
            </button>
          </div>
        </div>
      </div>
      <div className="index-card rows-card">
        <EmbedDeviceRow status={status} features={features} />
        <Row title="Index New Folders" desc="Automatically index any new folders added to the workspace">
          <Toggle checked={features.indexNewFolders !== false} onChange={(v) => setFeatures({ indexNewFolders: v })} disabled={features.indexingEnabled === false} />
        </Row>
        <Row title="Ignore Files in .cursorignore" desc="Files to exclude from indexing in addition to .gitignore">
          <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openCursorignore" })}>Edit</button>
        </Row>
      </div>
      <DocsSection docs={docs} status={docsStatus} />
    </>
  );
}

export function App() {
  const [section, setSection] = React.useState<Section>("general");
  const [appVersion, setAppVersion] = React.useState<string | undefined>(undefined);
  const contentRef = React.useRef<HTMLElement>(null);
  const navRef = React.useRef<HTMLElement>(null);
  // Phones show the sections behind a menu button; it closes on a pick, on Escape and on a tap outside.
  const [navOpen, setNavOpen] = React.useState(false);
  React.useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);
  // A new page starts at its top.
  React.useEffect(() => { contentRef.current?.scrollTo?.({ top: 0 }); }, [section]);
  const [s, setS] = React.useState<Settings>(DEFAULTS);
  const [apiKey, setApiKey] = React.useState("");
  const [models, setModels] = React.useState<string[]>([]);
  const [modelList, setModelList] = React.useState<ModelDef[]>([]);
  const [modelsStatus, setModelsStatus] = React.useState<ModelsStatus | undefined>(undefined);
  const [features, setFeaturesState] = React.useState<FeatureConfig>(EMPTY_FEATURES);
  const featureSeqRef = React.useRef(0);
  const pendingFeaturesRef = React.useRef(new Map<number, Partial<FeatureConfig>>());
  const [mcpStatus, setMcpStatus] = React.useState<McpStatus[]>([]);
  const [rules, setRules] = React.useState<RuleInfo[]>([]);
  const [extensibility, setExtensibility] = React.useState<{ workspaceRoot?: string; userContentDir?: string; projectMcpServers: ProjectMcpServerInfo[] }>({ projectMcpServers: [] });
  const [skills, setSkills] = React.useState<SkillInfo[]>([]);
  const [builtinPersonas, setBuiltinPersonas] = React.useState<Persona[]>([]);
  const [modelCatalog, setModelCatalog] = React.useState<ModelDef[]>([]);
  const [indexStatus, setIndexStatus] = React.useState<IndexStatus>({ indexing: false, done: 0, total: 0, files: 0, chunks: 0, model: "minilm" });
  const [embedModels, setEmbedModels] = React.useState<EmbedModel[]>([]);
  const [docSources, setDocSources] = React.useState<DocSourceInfo[]>([]);
  const [docsStatus, setDocsStatus] = React.useState<DocsStatus>({ done: 0, total: 0 });
  const [llamacppStatus, setLlamacppStatus] = React.useState<LlamacppStatus>({ installed: false, running: {}, loading: {}, errors: {}, logs: {} });
  const [ollamaStatus, setOllamaStatus] = React.useState<OllamaStatus>({ installed: false, pulling: {}, errors: {} });
  const [ollamaModels, setOllamaModels] = React.useState<OllamaModel[]>([]);
  const [oauthStatus, setOauthStatus] = React.useState<OAuthStatus>({ accounts: [], errors: {} });
  const [usage, setUsage] = React.useState<Record<string, ModelUsage>>({});
  const [navQuery, setNavQuery] = React.useState("");

  React.useEffect(() => { setMotionPreference(features.motion); }, [features.motion]);
  // EMPTY_FEATURES is the state before the host answered: keep the color the page was painted with until then.
  React.useEffect(() => { if (features !== EMPTY_FEATURES) applyAccent(features.accentColor); }, [features]);

  React.useLayoutEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
      contentRef.current.scrollLeft = 0;
    }
  }, [section]);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((prev) => ({ ...prev, [k]: v }));

  // Patch + persist features immediately.
  const setFeatures = (patch: Partial<FeatureConfig>) => {
    setFeaturesState((prev) => ({ ...prev, ...patch }));
    const seq = ++featureSeqRef.current;
    pendingFeaturesRef.current.set(seq, patch);
    // Other views can update model options while this settings page stays open.
    vscode.postMessage({ type: "saveFeatures", features: patch, seq });
  };

  React.useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "saveSuccess") {
        dispatchSave({ type: "success" });
      } else if (msg.type === "saveError") {
        dispatchSave({ type: "failure", error: typeof msg.message === "string" ? msg.message : undefined });
      } else if (msg.type === "loadSettings") {
        setS({ ...DEFAULTS, ...msg.settings });
        if (typeof msg.version === "string") setAppVersion(msg.version);
      } else if (msg.type === "navigate") {
        // An unknown or unavailable section (for example "computer" outside the desktop app) opens General instead of a blank page.
        if (msg.section) setSection(NAV.some((n) => n.id === msg.section) ? msg.section as Section : "general");
      } else if (msg.type === "modelsFetched") {
        // Per-provider fetch/test replies arrive as providerModelsFetched; never let one replace the global list.
        if (msg.providerId) return;
        setModels(msg.models || []);
        if (msg.modelList) setModelList(msg.modelList);
        setModelsStatus(msg.status);
      } else if (msg.type === "features") {
        // Edits the host has not saved yet stay on top: a snapshot taken before them must not revert them.
        const pending = pendingFeaturesRef.current;
        if (typeof msg.ackSeq === "number") for (const seq of [...pending.keys()]) if (seq <= msg.ackSeq) pending.delete(seq);
        setFeaturesState(Object.assign({ ...EMPTY_FEATURES, ...msg.features }, ...pending.values()));
        setMcpStatus(msg.mcpStatus || []);
        setRules(msg.rules || []);
        setSkills(msg.skills || []);
        setExtensibility({ workspaceRoot: msg.workspaceRoot, userContentDir: msg.userContentDir, projectMcpServers: msg.projectMcpServers || [] });
        setBuiltinPersonas(msg.builtinPersonas || []);
        setModelCatalog(msg.modelCatalog || []);
      } else if (msg.type === "indexStatus") {
        setIndexStatus(msg.status);
        if (msg.models) setEmbedModels(msg.models);
      } else if (msg.type === "docSources") {
        setDocSources(msg.docs || []);
        if (msg.status) setDocsStatus(msg.status);
      } else if (msg.type === "docsStatus") {
        setDocsStatus(msg.status);
        // Refresh doc list when an indexing run finishes.
        if (!msg.status?.indexing) vscode.postMessage({ type: "getIndexStatus" });
      } else if (msg.type === "llamacppStatus") {
        setLlamacppStatus(msg.status);
      } else if (msg.type === "ollamaStatus") {
        setOllamaStatus(msg.status);
      } else if (msg.type === "ollamaModels") {
        setOllamaModels(msg.models || []);
      } else if (msg.type === "oauthStatus") {
        setOauthStatus(msg.status);
      } else if (msg.type === "usageData") {
        setUsage(msg.usage || {});
      }
    };
    window.addEventListener("message", handler);
    vscode.postMessage({ type: "getSettings" });
    vscode.postMessage({ type: "getFeatures" });
    vscode.postMessage({ type: "getIndexStatus" });
    vscode.postMessage({ type: "getUsage" });
    vscode.postMessage({ type: "oauthGet" });
    return () => window.removeEventListener("message", handler);
  }, []);

  // Refresh usage numbers whenever the Usage & Quota page is opened.
  React.useEffect(() => {
    if (section === "usage") vscode.postMessage({ type: "getUsage" });
  }, [section]);

  // Fetch models across every enabled provider (grouped). Disabled providers are skipped.
  // force=true only from an explicit "Refresh all"; otherwise the host serves its cache and refreshes it when old.
  const fetchModels = (force?: boolean) => vscode.postMessage(force ? { type: "fetchAllModels", force: true } : { type: "fetchAllModels" });

  const [saveState, dispatchSave] = React.useReducer(saveReducer, INITIAL_SAVE_STATE);
  const save = () => {
    if (saveState.phase === "saving" || saveState.phase === "saved") return;
    dispatchSave({ type: "start" });
    const payload: any = { type: "saveSettings", settings: s };
    if (apiKey) payload.apiKey = apiKey;
    vscode.postMessage(payload);
  };
  // Saving: fail if the host never answers. Saved: show the confirmation briefly, then close the in-window settings dialog.
  React.useEffect(() => {
    if (saveState.phase === "saving") {
      const timer = window.setTimeout(() => dispatchSave({ type: "failure", error: "Saving timed out. Try again." }), SAVE_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
    if (saveState.phase === "saved") {
      const timer = window.setTimeout(() => { requestHostClose(); dispatchSave({ type: "reset" }); }, SAVED_LINGER_MS);
      return () => window.clearTimeout(timer);
    }
  }, [saveState.phase]);

  const navFiltered = navQuery.trim()
    ? NAV.filter((n) => {
        const q = navQuery.trim().toLowerCase();
        return n.label.toLowerCase().includes(q) || (SECTION_KEYWORDS[n.id] || "").includes(q);
      })
    : NAV;

  const current = NAV.find((n) => n.id === section) || NAV[0];
  const openSection = (id: Section) => { setSection(id); setNavOpen(false); };

  return (
    <div className="layout">
      <aside className={"sidebar" + (navOpen ? " nav-open" : "")}>
        <div className="brand">
          <img className="brand-badge" src={document.getElementById("root")?.dataset.icon} alt="" />
          <span>
            <span className="brand-name">Settings</span>
            <span className="brand-sub">OpenCursor</span>
          </span>
        </div>
        {/* Phones only (CSS): the current section, which opens the full list. */}
        <button type="button" className="nav-toggle" aria-expanded={navOpen} aria-controls="settings-nav" onClick={() => setNavOpen((open) => !open)}>
          <Icon name={current.icon} />
          <span className="nav-toggle-label">{current.label}</span>
          <Icon name="chevD" size={14} className="nav-toggle-chev" />
        </button>
        <div className="nav-panel" id="settings-nav">
          <input
            className="nav-search"
            type="search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={navQuery}
            onChange={(e) => setNavQuery(e.target.value)}
          />
          <nav className="nav-list" aria-label="Settings sections" ref={navRef}>
          {navFiltered.map((n) => (
            <React.Fragment key={n.id}>
              {n.group && !navQuery && <div className="nav-group" role="presentation">{n.group}</div>}
              <button className={"nav-item" + (section === n.id ? " active" : "")} aria-current={section === n.id ? "page" : undefined} onClick={() => openSection(n.id)}>
                <Icon name={n.icon} />
                <span>{n.label}</span>
              </button>
              {n.id === "general" && !navQuery && !isDesktop && (
                <button className="nav-item" onClick={() => vscode.postMessage({ type: "openVsCodeSettings" })}>
                  <Icon name="code" />
                  <span>VS Code Settings ↗</span>
                </button>
              )}
            </React.Fragment>
          ))}
          {navFiltered.length === 0 && <div className="nav-empty">No settings match.</div>}
          </nav>
        </div>
      </aside>
      {navOpen && <div className="nav-backdrop" aria-hidden="true" onClick={() => setNavOpen(false)} />}

      <main className="content" ref={contentRef}>
        <div className="settings-page">
        <div className="content-inner" key={section}>
          {section === "general" && (
            <>
              <h1 className="page-title">General</h1>

              <Group>
                <Row title="Providers & API Keys" desc={hostCopy.providersDesc}>
                  <button className="btn-secondary" onClick={() => setSection("providers")}>Open</button>
                </Row>
              </Group>

              <NewChatDefaultsCard features={features} setFeatures={setFeatures} model={s.model} models={modelList.length ? modelList : [...modelCatalog, ...(features.customModels || [])].filter((m) => features.enabledModels.includes(m.id) || features.enabledModels.includes(modelRowKey(m)))}
                onModel={(id) => { set("model", id); vscode.postMessage({ type: "setDefaultModel", model: id }); }} builtinPersonas={builtinPersonas} computer={isDesktop} onOpenSection={setSection} />

              <div className="section-label">Preferences</div>
              <Group>
                {isDesktop && <Row title="Check for updates" desc="Look for a newer OpenCursor when it starts and every few hours, and show a banner with a download button. Only a small public version file is requested from GitHub; nothing about you or your work is sent.">
                  <Toggle checked={features.checkForUpdates !== false} onChange={(v) => setFeatures({ checkForUpdates: v })} />
                </Row>}
                {!isDesktop && <>
                <Row title="Editor Settings" desc="Configure font, formatting, minimap and more.">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openEditorSettings" })}>Open ↗</button>
                </Row>
                <Row title="Keyboard Shortcuts" desc="Configure keyboard shortcuts.">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openKeyboardShortcuts" })}>Open ↗</button>
                </Row>
                <Row title="VS Code Settings" desc="Open the native VS Code settings UI.">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openVsCodeSettings" })}>Open ↗</button>
                </Row>
                </>}
              </Group>

              <div className="section-label">Chat</div>
              <Group>
                <Row title="Auto-Generate Chat Titles" desc="Generate a short AI title for new conversations after the first message.">
                  <Toggle checked={features.autoGenerateTitles !== false} onChange={(v) => setFeatures({ autoGenerateTitles: v })} />
                </Row>
                <Row title="Follow-Up Suggestions" desc="After the agent finishes, make one small extra model call that may ask a two-option question about the result and suggest your next prompt.">
                  <Toggle checked={features.followUpSuggestions !== false} onChange={(v) => setFeatures({ followUpSuggestions: v })} />
                </Row>
                <Row title={isDesktop ? "Per-Conversation Drafts" : "Per-Tab Composer Drafts"} desc={isDesktop ? "Keep a separate unsent message per conversation. When off, the composer text follows you between conversations." : "Keep a separate unsent message per chat tab. When off, the composer text follows you between tabs."}>
                  <Toggle checked={features.perTabDrafts === true} onChange={(v) => setFeatures({ perTabDrafts: v })} />
                </Row>
                {/* Auto model (judge routing) hidden for now — bring back later.
                <Row title="Auto Judge Model" desc="When the chat model is set to Auto, this judge model picks the best enabled model for each task.">
                  <ModelSelect
                    models={modelList.length ? modelList : [...modelCatalog, ...(features.customModels || [])].filter((m) => features.enabledModels.includes(m.id))}
                    value={features.autoJudgeModel}
                    onChange={(id) => setFeatures({ autoJudgeModel: id })}
                    customItems={[{ value: "", label: "First enabled model", desc: "use the first model in the picker" }]}
                    style={{ maxWidth: 240 }}
                  />
                </Row>
                */}
              </Group>

              <div className="section-label">Notifications</div>
              <Group>
                <Row title="System Notifications" desc="Show a notification when the agent finishes responding while the window is unfocused.">
                  <Toggle checked={features.notifyOnComplete !== false} onChange={(v) => setFeatures({ notifyOnComplete: v })} />
                </Row>
                <Row title="Completion Sound" desc="Play a sound when the agent finishes responding.">
                  <Toggle checked={features.completionSound === true} onChange={(v) => setFeatures({ completionSound: v })} />
                </Row>
              </Group>

              <div className="section-label">Privacy</div>
              <p className="panel-hint">
                OpenCursor is fully local and open source. There is no OpenCursor backend - your code,
                keys and conversations stay on your machine and are only ever sent to the AI providers
                you configure yourself.
              </p>
              <Group>
                <Row title="Local-First" desc={hostCopy.localStorage}>
                  <span className="badge-tag always">Always on</span>
                </Row>
                <Row title="Secure Key Storage" desc={hostCopy.secretStorage}>
                  <span className="badge-tag always">Encrypted</span>
                </Row>
                <Row title="No Telemetry" desc="OpenCursor collects no analytics, usage metrics or crash reports. The only outbound requests are the AI calls you trigger to your configured providers.">
                  <span className="badge-tag always">None</span>
                </Row>
                <Row title="You Choose the Destination" desc="Every request goes to the exact provider you set up — a hosted API, your own OpenAI/Anthropic-compatible endpoint, or a fully offline model via llama.cpp / Ollama.">
                  <span className="badge-tag">Your providers</span>
                </Row>
                <Row title="Open Source" desc="The full source is public and MIT-licensed, so anyone can audit exactly what the extension does with your data.">
                  <span className="badge-tag glob">MIT</span>
                </Row>
              </Group>
            </>
          )}

          {section === "appearance" && (
            <>
              <h1 className="page-title">Appearance</h1>

              <Group>
                <Row title="Accent color" desc="One color for the whole app. Buttons, links, selection and surfaces adapt to it automatically, in light and dark.">
                  <AccentColorField value={features.accentColor} onChange={(accentColor) => setFeatures({ accentColor })} />
                </Row>
                {isDesktop && <Row title="Theme" desc="Use a light or dark theme, or follow the system setting.">
                  <Select
                    aria-label="Appearance"
                    value={features.appearance || "system"}
                    onChange={(e) => setFeatures({ appearance: e.target.value as FeatureConfig["appearance"] })}
                  >
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </Select>
                </Row>}
                <Row title="Text Size" desc="Adjust the conversation text size.">
                  <Select
                    aria-label="Text size"
                    value={features.chatTextSize || "default"}
                    onChange={(e) => setFeatures({ chatTextSize: e.target.value as FeatureConfig["chatTextSize"] })}
                  >
                    <option value="compact">Compact</option>
                    <option value="default">Default</option>
                    <option value="large">Large</option>
                  </Select>
                </Row>
                <Row title="Animations" desc="Enable animated loading indicators and transitions, follow your system preference, or reduce motion.">
                  <Select aria-label="Animations" value={features.motion} onChange={(event) => setFeatures({ motion: event.target.value as MotionPreference })}>
                    <option value="full">Enabled</option>
                    <option value="system">Follow system</option>
                    <option value="reduced">Reduced motion</option>
                  </Select>
                </Row>
                {isDesktop && <Row title="Hardware acceleration" desc="Use the GPU to draw the app. Turn it off if you see flickering or a blank window, or to keep the GPU free for other work. Takes effect after you restart OpenCursor.">
                  <Toggle checked={features.hardwareAcceleration !== false} onChange={(v) => setFeatures({ hardwareAcceleration: v })} />
                </Row>}
              </Group>
            </>
          )}

          {section === "agents" && (
            <>
              <h1 className="page-title">Agents</h1>

              <Group>
                <Row title="Submit with Ctrl + Enter" desc="When enabled, Ctrl + Enter submits chat and Enter inserts a newline.">
                  <Toggle checked={features.submitWithCtrlEnter === true} onChange={(v) => setFeatures({ submitWithCtrlEnter: v })} />
                </Row>
                {!isDesktop && <Row title="Max Tab Count" desc="Limit how many chat tabs can be open at once (0 = unlimited).">
                  <NumInput value={features.maxTabCount || null} step="1" min="0" placeholder="unlimited" onChange={(v) => setFeatures({ maxTabCount: v ?? 0 })} />
                </Row>}
              </Group>

              <div className="section-label">Run Limits</div>
              <Group>
                <Row title="Max Agent Steps" desc="Pause the agent after this many steps in a single run (0 = default 50).">
                  <NumInput value={features.maxAgentSteps || null} step="1" min="0" placeholder="50" onChange={(v) => setFeatures({ maxAgentSteps: v ?? 0 })} />
                </Row>
                <Row title="Auto Continue" desc="Automatically continue when the step limit is reached instead of pausing.">
                  <Toggle checked={features.autoContinue === true} onChange={(v) => setFeatures({ autoContinue: v })} />
                </Row>
              </Group>

              <div className="section-label">Tool Timeouts</div>
              <p className="panel-hint">Hard timeout per tool (seconds). Empty = built-in default. Prevents a hung tool from blocking the agent forever.</p>
              <Group>
                {TOOL_TIMEOUT_DEFAULTS.map(({ name, sec }) => {
                  const overrides = features.toolTimeoutsSec || {};
                  const val = overrides[name];
                  return (
                    <Row key={name} title={name} desc={`Default ${sec}s`}>
                      <NumInput
                        value={val != null && val > 0 ? val : null}
                        step="1"
                        min="1"
                        placeholder={String(sec)}
                        onChange={(v) => {
                          const next = { ...(features.toolTimeoutsSec || {}) };
                          if (v == null || v <= 0) delete next[name];
                          else next[name] = Math.floor(v);
                          setFeatures({ toolTimeoutsSec: next });
                        }}
                      />
                    </Row>
                  );
                })}
              </Group>

              <div className="section-label">Subagents</div>
              <p className="panel-hint">
                Subagents, teams and the default subagent model live in the <button className="link-btn" onClick={() => setSection("subagents")}>Subagents &amp; Teams</button> tab.
              </p>

              <div className="section-label">Context</div>
              <Group>
                <Row title="Web Search Tool" desc="Allow the agent to search the web for relevant information.">
                  <Toggle checked={features.webSearchEnabled !== false} onChange={(v) => setFeatures({ webSearchEnabled: v })} />
                </Row>
                <Row title="Web Fetch Tool" desc="Allow the agent to fetch content from URLs.">
                  <Toggle checked={features.webFetchEnabled !== false} onChange={(v) => setFeatures({ webFetchEnabled: v })} />
                </Row>
              </Group>

              <div className="section-label">Approvals &amp; Execution</div>
              <p className="panel-hint">
                Tool capabilities and approval gates live in the <button className="link-btn" onClick={() => setSection("behavior")}>Behavior</button> tab.
              </p>
            </>
          )}

          {section === "usage" && (
            <UsagePanel usage={usage} oauthStatus={oauthStatus} features={features} setFeatures={setFeatures} />
          )}

          {section === "providers" && <ProvidersPanel features={features} setFeatures={setFeatures} oauthStatus={oauthStatus} />}

          {section === "models" && (
            <ModelsPanel
              models={models}
              modelList={modelList}
              features={features}
              setFeatures={setFeatures}
              fetchModels={fetchModels}
              status={modelsStatus}
              catalog={modelCatalog}
              llamacppStatus={llamacppStatus}
              ollamaModels={ollamaModels}
              oauthStatus={oauthStatus}
            />
          )}

          {section === "llamacpp" && <LlamacppPanel features={features} status={llamacppStatus} />}

          {section === "ollama" && <OllamaPanel status={ollamaStatus} models={ollamaModels} />}

          {section === "personas" && <PersonasPanel features={features} setFeatures={setFeatures} builtinPersonas={builtinPersonas} />}

          {section === "rules" && <RulesPanel rules={rules} skills={skills} workspaceRoot={extensibility.workspaceRoot} userContentDir={extensibility.userContentDir} />}

          {section === "subagents" && <SubagentsPanel features={features} setFeatures={setFeatures} models={models} modelList={modelList} />}

          {section === "mcp" && (
            <McpPanel
              projectServers={extensibility.projectMcpServers}
              workspaceRoot={extensibility.workspaceRoot}
              features={features}
              setFeatures={setFeatures}
              status={mcpStatus}
              onSync={() => vscode.postMessage({ type: "syncMcp" })}
            />
          )}

          {section === "computer" && isDesktop && <ComputerPanel features={features} setFeatures={setFeatures} />}

          {section === "ssh" && isDesktop && <SshPanel />}

          {section === "browser" && isDesktop && <BrowserPanel />}

          {section === "remote" && isDesktop && <RemoteAccessPanel />}
          {section === "portable" && isDesktop && <PortablePanel />}

          {section === "hooks" && <HooksPanel features={features} setFeatures={setFeatures} />}

          {section === "behavior" && (
            <>
              <h1 className="page-title">Behavior</h1>
              <div className="section-label">Capabilities</div>
              <Group>
                <Row title="Workspace Context" desc="Include workspace info in the agent's context.">
                  <Toggle checked={s.enableWorkspaceContext} onChange={(v) => set("enableWorkspaceContext", v)} />
                </Row>
                <Row title="File Reading Tools" desc="Allow reading, searching and listing files.">
                  <Toggle checked={s.enableFileReading} onChange={(v) => set("enableFileReading", v)} />
                </Row>
                <Row title="Terminal Tools" desc="Allow running terminal commands.">
                  <Toggle checked={s.enableTerminalSuggestions} onChange={(v) => set("enableTerminalSuggestions", v)} />
                </Row>
              </Group>

              <div className="section-label">Approvals &amp; Execution</div>
              <p className="panel-hint">
                Per-action approval policy. <strong>Allow</strong> runs silently, <strong>Auto Review</strong> only asks
                for risky-looking actions (destructive commands, secrets, deletes), <strong>Ask</strong> prompts every
                time, <strong>Deny</strong> always blocks. Allow/deny lists override the mode per command or file pattern.
              </p>
              <ApprovalRulesEditor
                policy={{ ...DEFAULT_APPROVAL, ...(features.approvalPolicy ?? {}) }}
                onChange={(p) => setFeatures({ approvalPolicy: p })}
              />
              <div className="panel-actions">
                <button
                  className="btn-ghost sm"
                  onClick={() => setFeatures({ approvalPolicy: DEFAULT_APPROVAL })}
                >
                  <Icon name="reset" size={13} /> Reset policy to defaults
                </button>
              </div>
            </>
          )}

          {section === "indexing" && (
            <IndexingPanel status={indexStatus} models={embedModels} modelList={modelList} docs={docSources} docsStatus={docsStatus} features={features} setFeatures={setFeatures} />
          )}

          {section === "advanced" && (
            <>
              <h1 className="page-title">Advanced</h1>
              <div className="section-label">Custom Instructions</div>
              <Row title="System Prompt" desc="Prepended to the agent's system prompt for every request." stacked>
                <textarea rows={6} value={s.systemPrompt} onChange={(e) => set("systemPrompt", e.target.value)} />
              </Row>
            </>
          )}

          {section === "about" && (
            <>
              <h1 className="page-title">About</h1>
              <div style={{ display: "flex", alignItems: "center", gap: 14, margin: "6px 0 18px" }}>
                <img src={document.getElementById("root")?.dataset.icon} alt="" style={{ width: 48, height: 48, borderRadius: 10 }} />
                <div>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>{hostCopy.product}</div>
                  <div className="row-desc" style={{ margin: 0 }}>{hostCopy.tagline}</div>
                  {appVersion && <div className="row-desc" style={{ margin: "2px 0 0" }}>Version {appVersion}</div>}
                </div>
              </div>
              <Group>
                <Row title="Author" desc="Created and maintained by Pawan Osman.">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openExternal", url: "https://github.com/PawanOsman" })}>GitHub ↗</button>
                </Row>
                <Row title="Repository" desc="Source code, issues and contributions.">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openExternal", url: "https://github.com/PawanOsman/OpenCursor" })}>Open ↗</button>
                </Row>
                <Row title="Report an Issue" desc="Found a bug or have a feature request?">
                  <button className="btn-secondary" onClick={() => vscode.postMessage({ type: "openExternal", url: "https://github.com/PawanOsman/OpenCursor/issues" })}>Issues ↗</button>
                </Row>
                <Row title="License" desc="Free and open source under the MIT License.">
                  <span className="badge-tag glob">MIT</span>
                </Row>
              </Group>
              <p className="panel-hint">Copyright © 2026 Pawan Osman. Licensed under the MIT License.</p>
            </>
          )}

        </div>
        </div>
        <footer className="settings-actions" aria-label="Settings actions">
          <div className="settings-actions-inner">
            <span className="save-status" role="status" aria-live="polite">{saveState.phase === "error" ? saveState.error : ""}</span>
            <button className={"btn-save save-" + saveState.phase} onClick={save} disabled={saveState.phase === "saving" || saveState.phase === "saved"} aria-busy={saveState.phase === "saving" || undefined}>
              {saveState.phase === "saving" && <span className="llama-spinner" aria-hidden="true" />}
              {saveState.phase === "saved" && <Icon name="check" size={14} />}
              <span role="status" aria-live="polite">{saveLabel(saveState)}</span>
            </button>
          </div>
        </footer>
      </main>
    </div>
  );
}
