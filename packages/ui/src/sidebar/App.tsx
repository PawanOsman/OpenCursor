/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { sendMessageIntent, restoreTurns, type QueuedMessage, type ConversationGoal } from "@opencursor/core/shared/chatSession";
import { setQuestionAnswers } from "@opencursor/core/shared/turns";
import { NO_FOLDER_ID, type SessionFolder } from "@opencursor/core/shared/sessionFolders";
import * as React from "react";
import { Icon, type IconName } from "../shared/icons";
import { Select } from "../shared/Select";
import { ImagePreview } from "../shared/ImagePreview";
import { MarkdownView } from "../shared/MarkdownView";
import { vscode } from "../shared/vscode";
import { activateOnKey } from "../shared/a11y";
import { Composer, KIND_SVG, applyFileIconTo, type ComposerDraft } from "./components/Composer";
import { openElementDetail } from "./desktop/elementEvents";
import { parseContextSize } from "../shared/contextSize";
import { replyNeeded } from "@opencursor/core/shared/awaitingReply";
import type { DesktopEnvironment, DesktopSessionData, DesktopUi, ThreadAttention } from "./desktop/types";
import { isDesktop } from "../shared/host";
import { LatestComputerCall, latestComputerCallId } from "./components/ComputerShots";
import { ToolCard, TaskActivityContext, isReadonlySubagent, TimeoutBadge, ToolTimeoutWatch, isToolCountdownActive, useLiveDisclosure } from "./components/Tool";
import { History } from "./components/History";
import { RenderBoundary } from "./components/RenderBoundary";
import { MessageActions } from "./components/MessageActions";
import { WorkingSection } from "./components/WorkingSection";
import { splitWork, hasLiveWork } from "./workPresentation";
import { scrollShift, type HeightChange } from "./turnWindow";
import { useTurnWindow, UNMOUNTED_ATTRIBUTE, type TurnWindowView } from "./useTurnWindow";
import { QueuedMessageRow } from "./components/QueuedMessageRow";
import { ThinkingStatus } from "../shared/ThinkingStatus";
import { StaggerReveal, TextSwap } from "../shared/TextTransitions";
import { AnimatedDisclosure } from "../shared/AnimatedDisclosure";
import { setMotionPreference, type MotionPreference } from "../shared/motionPreference";
import { getDesktopApi } from "../shared/desktopApi";
import { normalizeAppearance, ownsColorScheme, setAppearance } from "../shared/colorScheme";
import { applyAccent } from "../shared/accentColor";
import { WorkflowDialog, GoalBanner, VerificationCard } from "./components/Workflow";
import type { BackgroundJob } from "./types";
import { deriveTasks } from "./desktop/panes/tasksModel";
import { reuseTurns, sameListMap } from "./turnReuse";
import { createDraftSync } from "./draftSync";
import { RunningTasks, type BackgroundOutput } from "./components/RunningTasks";
import type { AgentEvent, ApprovalMode, ApprovalPolicy, ApprovalRequestInfo, AssistantBlock, AssistantTurn, Attachment, ConversationSummary, ErrorBlock, InMessage, MentionItem, Mode, ModelDef, ModelOption, ModelsStatus, OutMessage, PendingChangeInfo, PersonaInfo, TeamInfo, ThinkingBlock, ToolBlock, Turn, UserTurn } from "./types";
import type { SessionSettingPatch, SessionStateView } from "@opencursor/core/shared/sessionSettings";
import { applySessionPatch, overlayModelList } from "./sessionView";
import { applyEvent, applyToBlocks, closeTrailingThinking, forceSettleOpenWork, parsePartialArgs, renderMentionTokens } from "./types";

function post(msg: OutMessage) {
  vscode.postMessage(msg);
}

/** Cheap structural equality for host payloads (plain JSON data). */
function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// Catches render exceptions so a transient error (e.g. opening/closing a subagent
// tab) shows a recoverable panel instead of blanking the whole webview.
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    post({ type: "logError", message: String(error?.stack || error), info: info?.componentStack || undefined } as any);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <div className="eb-title"><Icon name="close" size={16} /> Something went wrong</div>
          <pre className="eb-msg">{String(this.state.error?.message || this.state.error)}</pre>
          <div className="eb-actions">
            <button className="eb-btn" onClick={() => this.setState({ error: null })}>Recover</button>
            <button className="eb-btn ghost" onClick={() => post({ type: "openLog" })}>View log</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function safeStringify(value: unknown): string {
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

// Present-tense labels for tool activity.
const TOOL_LABELS: Record<string, string> = {
  // Read
  read_file: "Reading file",
  Read: "Reading file",
  // LS (list directory)
  list_dir: "Listing directory",
  ListDir: "Listing directory",
  // Glob (file name search)
  glob: "Searching files",
  Glob: "Searching files",
  file_search: "Searching files",
  FileSearch: "Searching files",
  // Grep (content search)
  grep: "Grepping",
  Grep: "Grepping",
  // SemanticSearch (codebase)
  SemanticSearch: "Searching codebase",
  // SearchDocs (external docs)
  SearchDocs: "Searching docs",
  // ReadLints
  read_lints: "Reading lints",
  ReadLints: "Reading lints",
  // TodoWrite / read
  todo_read: "Reading todos",
  TodoRead: "Reading todos",
  todo_write: "Updating todos",
  TodoWrite: "Updating todos",
  // WebSearch / WebFetch
  web_search: "Searching the web",
  WebSearch: "Searching the web",
  web_fetch: "Fetching page",
  WebFetch: "Fetching page",
  // Task (subagent)
  task: "Running subagent",
  Task: "Running subagent",
  // AskQuestion
  ask_question: "Waiting for your answer",
  AskQuestion: "Waiting for your answer",
  // Edit
  edit_file: "Editing file",
  StrReplace: "Editing file",
  Write: "Writing file",
  // Delete
  delete_file: "Deleting file",
  Delete: "Deleting file",
  // EditNotebook
  EditNotebook: "Editing notebook",
  // Shell (terminal)
  run_terminal: "Running command",
  Shell: "Running command",
  AwaitShell: "Waiting for shell",
  // CreatePlan
  WritePlan: "Creating plan",
  PresentFiles: "Presenting files",
  // SwitchMode
  SwitchMode: "Switching mode",
  // MCP
  CallMcpTool: "Running MCP tool",
  FetchMcpResource: "Fetching MCP resource",
  ListMcpResources: "Listing MCP resources",
  BrowserNavigate: "Opening browser page",
  BrowserInspect: "Inspecting browser page",
  BrowserScreenshot: "Taking browser screenshot",
  BrowserInteract: "Interacting with browser page",
  BrowserClose: "Closing browser",
};
function toolLabel(name: string): string {
  if (name.startsWith("mcp__")) return "Running MCP tool";
  return TOOL_LABELS[name] || name;
}
function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Read-only "explore the codebase" tools. Consecutive runs of these are folded
// into a single collapsible "Exploring" section so the chat isn't flooded.
const EXPLORE_TOOLS = new Set([
  "read_file", "Read",
  "list_dir", "ListDir",
  "glob", "Glob",
  "file_search", "FileSearch",
  "grep", "Grep",
  "SemanticSearch",
  "SearchDocs",
  "read_lints", "ReadLints",
  "todo_read", "TodoRead",
]);
function isExploreBlock(b: AssistantBlock): b is ToolBlock {
  return b.kind === "tool" && EXPLORE_TOOLS.has(b.name);
}

type RenderItem = AssistantBlock | { kind: "explore-group"; tools: ToolBlock[] };

// Fold consecutive explore tool-calls into explore-group items. A lone explore
// call (run length 1) is left as a normal block.
function groupBlocks(blocks: AssistantBlock[]): RenderItem[] {
  const out: RenderItem[] = [];
  let run: ToolBlock[] = [];
  const flush = () => {
    if (run.length >= 1) out.push({ kind: "explore-group", tools: run });
    run = [];
  };
  for (const b of blocks) {
    if (isExploreBlock(b)) run.push(b);
    else {
      flush();
      out.push(b);
    }
  }
  flush();
  return out;
}

// Each user prompt stays pinned within its own response. Leading assistant
// turns form a separate group without a pinned prompt.
function groupTurns(turns: Turn[]): { turn: Turn; index: number }[][] {
  const groups: { turn: Turn; index: number }[][] = [];
  turns.forEach((turn, index) => {
    if (turn.role === "user" || groups.length === 0) groups.push([{ turn, index }]);
    else groups[groups.length - 1].push({ turn, index });
  });
  return groups;
}

type TurnGroup = { turn: Turn; index: number }[];
const NO_PINS: Record<string, unknown> = {};
/** Whether one of these blocks, at any depth, is a tool call named in `calls` (a pending approval shows on that call's card). */
function holdsCall(blocks: AssistantBlock[], calls: Record<string, unknown>, tasks: Record<string, unknown>): boolean {
  return blocks.some((block) => block.kind === "tool" && (block.callId in calls || block.callId in tasks
    || holdsCall(block.subBlocks ?? [], calls, tasks)
    || (!!block.workflowAgents && Object.values(block.workflowAgents).some((agent) => agent.callId in calls || holdsCall(agent.subBlocks ?? [], calls, tasks)))));
}
/** Rough size of a turn group, to decide how many of the newest groups a long conversation opens with. */
const groupWeight = (group: TurnGroup): number => group.reduce((weight, { turn }) => weight + 1 + ("blocks" in turn ? turn.blocks.length : 0), 0);

// Settled turns keep their blocks array, so joining every response's text on
// each streaming frame (O(transcript) string building) is avoided.
const responseTexts = new WeakMap<AssistantBlock[], string>();
function responseText(blocks: AssistantBlock[]): string {
  let text = responseTexts.get(blocks);
  if (text === undefined) {
    text = blocks.flatMap(block => block.kind === "text" ? [block.text] : block.kind === "error" ? [block.message] : []).join("\n\n");
    responseTexts.set(blocks, text);
  }
  return text;
}

// Summarize a finished explore group, e.g. "Explored 3 files · 2 searches".
function exploreSummary(tools: ToolBlock[]): string {
  let reads = 0;
  let searches = 0;
  let lints = 0;
  for (const t of tools) {
    if (t.name === "Read" || t.name === "read_file" || t.name === "ListDir" || t.name === "list_dir") reads++;
    else if (t.name === "ReadLints" || t.name === "read_lints" || t.name === "TodoRead" || t.name === "todo_read") lints++;
    else searches++;
  }
  const parts: string[] = [];
  if (reads) parts.push(`${reads} ${reads === 1 ? "file" : "files"}`);
  if (searches) parts.push(`${searches} ${searches === 1 ? "search" : "searches"}`);
  if (lints) parts.push(`${lints} ${lints === 1 ? "check" : "checks"}`);
  return "Explored " + (parts.join(" · ") || "codebase");
}

function ExploringSection({
  tools,
  live,
  onImplement,
  onOpenSubagent,
  approvals,
}: {
  tools: ToolBlock[];
  /** True when this is the trailing group of an in-flight run (keeps the
   *  "Exploring" header up between fast tool completions). */
  live?: boolean;
  onImplement?: (path: string) => void;
  onOpenSubagent?: (callId: string) => void;
  /** Pending approval requests keyed by tool callId (rendered on the tool card). */
  approvals?: Record<string, ApprovalRequestInfo>;
}) {
  const running = tools.some((t) => t.status === "running") || !!live;
  // Expanded while exploring, collapsed into the summary once the group settles.
  const [autoOpen, toggleOpen] = useLiveDisclosure(running);
  // A pending approval inside must be visible — force the section open.
  const hasApproval = !!approvals && tools.some((t) => t.callId && approvals[t.callId]);
  const open = autoOpen || hasApproval;
  const current = [...tools].reverse().find((t) => t.status === "running") ?? tools[tools.length - 1];
  const subtitle = running ? capitalize(toolLabel(current.name)) : exploreSummary(tools);
  // Keep kill-at-zero active even when the group is collapsed (no ToolCard mount).
  const timed = tools.filter((t) => isToolCountdownActive(t) && t.timeoutMs && t.timeoutMs > 0);
  const headTimed = timed[0] ?? (current && isToolCountdownActive(current) ? current : null);

  return (
    <div className={"explore-section" + (open ? " open" : "")}>
      {/* Always watch every timed tool so countdown-0 kills even when collapsed. */}
      {timed.map((t) => (
        <ToolTimeoutWatch key={`watch-${t.callId}`} block={t} />
      ))}
      <button type="button" className="explore-head" onClick={toggleOpen} aria-expanded={open}>
        <span className={"tchev" + (open ? " open" : "")}>
          <Icon name="chevD" size={14} />
        </span>
        <Icon name="search" size={14} className="explore-icon" />
        <span className="explore-title">{running ? "Exploring" : exploreSummary(tools)}</span>
        {headTimed ? <TimeoutBadge block={headTimed} /> : null}
        {running ? <span className="spinner" /> : <span className="explore-count">{tools.length}</span>}
      </button>
      {!open && running && <div className="explore-subtitle">{subtitle}</div>}
      {open && (
        <div className="explore-body">
          {tools.map((t, i) => (
            <div className="block-group" key={t.callId || i}>
              <ToolCard
                block={t}
                onImplement={onImplement}
                onOpenSubagent={onOpenSubagent}
                awaitingApproval={!!(t.callId && approvals?.[t.callId])}
              />
              {t.callId && approvals?.[t.callId] && <ApprovalCard request={approvals[t.callId]} inline />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Memoized: during streaming the whole turn list re-renders on every frame, but
// only the trailing block's text actually changes. Without this, every earlier
// message in the conversation re-parses its markdown on each delta. Within the
// streaming message only the changed trailing markdown block is re-rendered.
const Markdown = MarkdownView;

// Render <attached /> tags as the SAME pill as the composer editor:
// [kind icon] name — shares .mention CSS and KIND_SVG icons.
function renderMentionHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return text.replace(/<attached\s+([^>]*?)\/?>/g, (_s, attrs: string) => {
    const a: Record<string, string> = {};
    for (const m of attrs.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) a[m[1]] = unesc(m[2]);
    const kind = a.type || "file";
    const name = a.title || a.content || "";
    // data-path lets the post-render pass swap in the IDE's exact file icon.
    const pathAttr = (kind === "file" || kind === "code") && a.content ? ` data-path="${esc(a.content)}"` : kind === "element" && a.content ? ` data-element="${esc(a.content)}"` : "";
    return `<span class="mention" data-kind="${esc(kind)}"${pathAttr} title="${esc(a.content || "")}"><span class="mention-icon">${KIND_SVG[kind] || KIND_SVG.file}</span><span class="mention-label">${esc(name)}</span></span>`;
  });
}

/** Message text with mention pills; swaps generic SVGs for the IDE's exact
 *  file icons after every render (innerHTML is replaced on re-render). */
const MentionText = React.memo(function MentionText({ text }: { text: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    ref.current?.querySelectorAll<HTMLElement>(".mention[data-path] .mention-icon").forEach((icon) => {
      const path = icon.parentElement?.dataset.path;
      if (path) applyFileIconTo(icon, path);
    });
  });
  return (
    <div ref={ref} onClick={(event) => {
      // A page-element chip opens its detail viewer in the window; other pills keep their usual behavior.
      const chip = (event.target as HTMLElement).closest<HTMLElement>(".mention[data-element]");
      if (chip?.dataset.element) { event.preventDefault(); openElementDetail(chip.dataset.element); }
    }}>
      <Markdown text={renderMentionHtml(text)} />
    </div>
  );
});

/** User message bubble that flags content overflowing its clamp height. It
 *  measures when its message changes or it resizes, instead of forcing a
 *  layout read for every user message on every streaming frame. */
function ClampedBubble({ measureKey, ...props }: React.ComponentProps<"div"> & { measureKey: unknown }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => { element.classList.toggle("clamped", element.scrollHeight > element.clientHeight + 1); };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [measureKey]);
  return <div ref={ref} {...props} />;
}

/** Latest-value callback with a stable identity, so memoized children are not
 *  invalidated by inline handlers on every render. */
function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const latest = React.useRef(callback);
  latest.current = callback;
  return React.useCallback((...args: Args) => latest.current(...args), []);
}

/** Something that reached the agent without the user typing it: a background task finished, a helper or another conversation wrote. Collapsed to its source; the full text is one click away. */
function EventNote({ source, text }: { source: string; text: string }) {
  return <details className="event-note">
    <summary><Icon name="queued" size={12} /><span className="event-note-source">{source}</span><Icon name="chevR" size={11} className="event-note-chevron" /></summary>
    <div className="event-note-text">{text}</div>
  </details>;
}

/** A sent user message. Memoized with stable handlers so settled messages are
 *  not re-rendered on every streaming frame of a long conversation. */
/** Guidance the user added mid-run, shown inline in the work it changed. */
function SteeringNote({ text, action }: { text: string; action?: React.ReactNode }) {
  return <div className="steering-note" role="note" aria-label="Your update to the running task">
    <div className="steering-note-head"><span className="steering-note-label"><Icon name="steer" size={12} /> You</span>{action}</div>
    <div className="steering-note-text"><MentionText text={text} /></div>
  </div>;
}

const UserMessage = React.memo(function UserMessage({ turn, index, isRunning, onEdit, onResend, onRevert, onPreviewImage }: {
  turn: UserTurn; index: number; isRunning: boolean;
  onEdit: (index: number, turn: UserTurn) => void; onResend: (index: number, turn: UserTurn) => void;
  onRevert: (index: number, turn: UserTurn) => void; onPreviewImage: (images: Attachment[], id: string) => void;
}) {
  if (turn.notification) return <div className="msg message-shell event-turn" data-turn-index={index}><EventNote source={turn.notification} text={turn.text} /></div>;
  return (
    <div className="msg user message-shell" data-turn-index={index}>
      <ClampedBubble
        measureKey={turn}
        className="bubble"
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault(); event.currentTarget.click();
          }
        }}
        onClick={() => onEdit(index, turn)}
        aria-disabled={isRunning || undefined}
        title={isRunning ? "User message" : "Click to edit & resend"}
      >
        {turn.attachments && turn.attachments.length > 0 && (
          <div className="msg-attachments">
            {turn.attachments.map((a) =>
              a.kind === "image" ? (
                <button key={a.id} type="button" className="image-attachment-trigger"
                  aria-label={`Preview image ${a.name}`} aria-haspopup="dialog" title={a.name}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPreviewImage(turn.attachments!.filter(attachment => attachment.kind === "image"), a.id);
                  }}>
                  <img className="msg-attach-img" src={a.data} alt="" />
                </button>
              ) : (
                <span key={a.id} className="msg-attach-file">
                  <Icon name="file" /> {a.name}
                </span>
              )
            )}
          </div>
        )}
        {turn.text && <MentionText text={turn.text} />}
      </ClampedBubble>
      <MessageActions variant="user" text={turn.text} disabled={isRunning}
        onEdit={() => onEdit(index, turn)}
        onRetry={() => onResend(index, turn)}
        onRevert={() => onRevert(index, turn)} />
    </div>
  );
});

/** An assistant response with its actions; memoized like {@link UserMessage}. */
const AssistantMessage = React.memo(function AssistantMessage({ turn, index, isRunning, running, phase, onImplement, onOpenSubagent, approvals, taskApprovals, onRetry, onFork, holdOpen }: {
  turn: AssistantTurn; index: number; isRunning: boolean; running: boolean; phase?: string;
  /** Finished, but background work started by this reply is still going. */
  holdOpen?: boolean; onFork?: (index: number) => void;
  onImplement?: (path: string) => void; onOpenSubagent?: (callId: string) => void;
  approvals: Record<string, ApprovalRequestInfo>; taskApprovals: Record<string, ApprovalRequestInfo[]>;
  onRetry?: (index: number) => void;
}) {
  return (
    <div className="msg assistant message-shell" data-turn-index={index}>
      <div className="role">
        <Icon name="bot" /> Agent
      </div>
      <div className="bubble">
        <AssistantContent turn={turn} turnIndex={index} running={running} phase={phase}
          onImplement={onImplement} onOpenSubagent={onOpenSubagent} approvals={approvals} taskApprovals={taskApprovals} holdOpen={holdOpen} />
      </div>
      <MessageActions variant="assistant" text={responseText(turn.blocks)} disabled={isRunning}
        onRetry={onRetry ? () => onRetry(index) : undefined} onFork={onFork ? () => onFork(index) : undefined} />
    </div>
  );
});

/** The bottom composer only re-renders when its own inputs change, not on every streaming frame. */
const MemoComposer = React.memo(Composer);

/** Run paused at the step limit: Continue button with an "always auto continue" dropdown. */
function MaxStepsCard({ block, running }: { block: import("./types").AssistantBlock & { kind: "max-steps" }; running: boolean }) {
  const [menu, setMenu] = React.useState(false);
  const [resumed, setResumed] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);
  const go = (always?: boolean) => { setMenu(false); setResumed(true); post({ type: "continueRun", always }); };
  return (
    <div className="approval-card inline">
      <div className="ap-head">
        <Icon name="clock" size={14} />
        <span className="ap-title">Paused after {block.steps} steps</span>
      </div>
      {!resumed && !running && (
        <div className="ap-actions">
          <div className="ap-approve-group" ref={menuRef}>
            <button className="ap-btn allow" onClick={() => go()}>Continue</button>
            <button className="ap-btn allow ap-arrow" title="Continue options" onClick={() => setMenu((v) => !v)}>
              <Icon name="chevD" size={11} />
            </button>
            {menu && (
              <div className="ap-menu">
                <button
                  className="ap-menu-item"
                  title="Continue and always auto continue from now on (updates General settings)"
                  onClick={() => go(true)}
                >
                  Always auto continue
                </button>
                <button className="ap-menu-item" onClick={() => post({ type: "openSettings", section: "general" })}>
                  <Icon name="settings" size={12} /> General settings…
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** In-chat marker: earlier conversation auto-compacted to free context. */
function CompactionCard({ block }: { block: import("./types").AssistantBlock & { kind: "compaction" } }) {
  const [open, setOpen] = React.useState(false);
  if (block.status === "running") {
    return (
      <div className="compaction-card running">
        <span className="spinner" /> {block.manual ? "Compacting the conversation…" : "Compacting the conversation to free context…"}
      </div>
    );
  }
  if (block.status === "failed") {
    return <div className="compaction-card failed">{block.manual ? "Context compaction failed. The conversation is unchanged." : "Context compaction failed — older messages were trimmed instead."}</div>;
  }
  return (
    <div className={"compaction-card done" + (open ? " open" : "")}>
      <div className="compaction-head" onClick={() => setOpen((o) => !o)} role="button" tabIndex={0} aria-expanded={open}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setOpen((o) => !o); }
        }}>
        <span className={"tchev" + (open ? " open" : "")}><Icon name="chevD" size={12} /></span>
        {block.manual && block.tokensBefore !== undefined && block.tokensAfter !== undefined
          ? <span>Context compacted: <span className="compaction-tokens">{block.tokensBefore.toLocaleString()} → {block.tokensAfter.toLocaleString()} tokens</span></span>
          : <span>Earlier conversation compacted to free context</span>}
      </div>
      {open && block.summary && <div className="compaction-body"><Markdown text={block.summary} /></div>}
    </div>
  );
}

function ThinkingCard({ block, action }: { block: ThinkingBlock; action?: React.ReactNode }) {
  const live = !block.endedAt;
  const [open, toggleOpen] = useLiveDisclosure(live);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const followLatest = React.useRef(true);
  React.useLayoutEffect(() => {
    if (!open || !live) return;
    followLatest.current = true;
    const body = bodyRef.current;
    if (!body) return;
    const follow = () => { if (followLatest.current) body.scrollTop = body.scrollHeight; };
    follow();
    // Wrapped text and loaded content can change height without a new delta.
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(follow) : undefined;
    observer?.observe(body);
    if (body.firstElementChild) observer?.observe(body.firstElementChild);
    return () => observer?.disconnect();
  }, [open, live]);
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (open && live && followLatest.current && body) body.scrollTop = body.scrollHeight;
  }, [block.text, open, live]);
  const secs = block.endedAt && block.startedAt ? Math.max(1, Math.round((block.endedAt - block.startedAt) / 1000)) : 0;
  const hours = Math.floor(secs / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const duration = [hours ? `${hours}h` : "", hours || minutes ? `${minutes}m` : "", `${secs % 60}s`].filter(Boolean).join(" ");
  const title = live ? "Thinking" : secs ? `Thought for ${duration}` : "Thought";
  return (
    <div className={"thinking-card" + (open ? " open" : "") + (live ? " live" : "")}>
      <div className="thinking-head" onClick={toggleOpen} role="button" tabIndex={0} aria-expanded={open}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggleOpen(); }
        }}>
        <span className={"tchev thinking-chev" + (open ? " open" : "")}><Icon name="chevD" size={12} /></span>
        <Icon name="brain" size={13} className="thinking-spark" />
        <span className="thinking-title">{title}</span>
        {action}
      </div>
      {open && <div className="thinking-body" ref={bodyRef} onScroll={event => {
        const body = event.currentTarget;
        followLatest.current = body.scrollHeight - body.scrollTop - body.clientHeight <= 24;
      }}><Markdown text={block.text} /></div>}
    </div>
  );
}

function ErrorCard({ block }: { block: ErrorBlock }) {
  if (block.retrying) {
    return (
      <div className="error-card retrying">
        <Icon name="brain" size={12} className="error-spark" />
        <span>Request failed, retrying ({block.retrying.attempt}/{block.retrying.max})… </span>
        <span className="error-detail">{block.message}</span>
      </div>
    );
  }
  return (
    <div className="error-card">
      <div className="error-card-head">Request failed</div>
      <div className="error-card-body">{block.message}</div>
    </div>
  );
}

function PersonaSelect({
  personas,
  personaId,
  onSelect,
}: {
  personas: PersonaInfo[];
  personaId: string;
  onSelect: (id: string) => void;
}) {
  if (!personas.length) return null;
  return (
    <div className="persona-select">
      <div className="persona-select-label">Persona{(() => { const icon = personas.find(persona => persona.id === personaId)?.icon; return icon ? <> <Icon name={icon as IconName} size={13} /></> : null; })()}</div>
      <Select aria-label="Persona" value={personaId} onChange={event => onSelect(event.target.value)}>
        {personas.map(persona => <option key={persona.id} value={persona.id} title={persona.description}>{persona.name}</option>)}
      </Select>
      <div className="persona-description">{personas.find(persona => persona.id === personaId)?.description}</div>
    </div>
  );
}

/** Approvals whose callId belongs to a tool inside this Task block. */
function approvalsForSubagent(block: ToolBlock, approvals?: Record<string, ApprovalRequestInfo>): ApprovalRequestInfo[] {
  if (!approvals) return [];
  const ids = new Set(
    (block.subBlocks ?? []).filter((b): b is ToolBlock => b.kind === "tool").map((b) => b.callId),
  );
  return Object.values(approvals).filter((r) => r.callId && ids.has(r.callId));
}

/** Map nested tool callId → parent Task callId. */
function parentTaskCallId(turns: Turn[], nestedCallId: string): string | undefined {
  for (const t of turns) {
    if (t.role !== "assistant") continue;
    for (const b of t.blocks) {
      if (b.kind === "tool" && b.workflowAgents) {
        for (const agent of Object.values(b.workflowAgents)) for (const sb of agent.subBlocks ?? []) if (sb.kind === "tool" && sb.callId === nestedCallId) return b.callId;
      }
      if (b.kind !== "tool" || (b.name !== "Task" && b.name !== "task")) continue;
      for (const sb of b.subBlocks ?? []) {
        if (sb.kind === "tool" && sb.callId === nestedCallId) return b.callId;
      }
    }
  }
  return undefined;
}

/** Card to show the approval of a tool call that belongs to no visible block: the newest Workflow that still runs. */
function workflowCardFor(turns: Turn[], callId: string): string | undefined {
  let newest: string | undefined;
  for (const t of turns) {
    if (t.role !== "assistant") continue;
    for (const b of t.blocks) {
      if (b.kind !== "tool") continue;
      if (b.callId === callId) return undefined;
      if (b.name === "Workflow" && b.status !== "error" && !/\"outcome\"/.test((b.result ?? "").split("\n")[0])) newest = b.callId;
    }
  }
  return newest;
}

/** Per-conversation "Allow editing model output" state for the visible chat. */
const ModelOutputEditContext = React.createContext<{ enabled: boolean; disabled: boolean;
  save: (turnIndex: number, blockIndex: number, kind: EditableKind, previousText: string, text: string) => void } | null>(null);
type EditableKind = "text" | "thinking" | "steering";

/**
 * Index of a rendered block in the stored turn (presentation may re-split the final text).
 * One lookup table per render of a turn, built on first use, instead of a scan of the turn for every block.
 */
function sourceIndexOf(turn: AssistantTurn): (block: AssistantBlock) => number {
  let positions: Map<AssistantBlock, number> | undefined;
  let lastText: number | undefined;
  return (block) => {
    if (!positions) {
      positions = new Map();
      // First position wins, as indexOf would answer.
      turn.blocks.forEach((item, index) => { if (!positions!.has(item)) positions!.set(item, index); });
    }
    const exact = positions.get(block) ?? -1;
    if (exact >= 0 || block.kind !== "text") return exact;
    if (lastText === undefined) {
      lastText = -1;
      for (let i = turn.blocks.length - 1; i >= 0; i--) if (turn.blocks[i].kind === "text") { lastText = i; break; }
    }
    return lastText;
  };
}

export function OutputEditor({ initialText, label, onSave, onCancel }: { initialText: string; label: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = React.useState(initialText);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  React.useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text]);
  React.useEffect(() => { ref.current?.focus(); }, []);
  return <div className="output-editor">
    <textarea ref={ref} className="output-editor-input" aria-label={label} value={text} onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); onCancel(); }
        else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave(text); }
      }} />
    <div className="output-editor-actions">
      <span className="output-editor-hint">Esc to cancel · Ctrl+Enter to save</span>
      <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
      <button type="button" className="btn-primary" disabled={text === initialText} onClick={() => onSave(text)}>Save</button>
    </div>
  </div>;
}

const EDIT_LABEL: Record<EditableKind, string> = { text: "Edit response text", thinking: "Edit thinking", steering: "Edit your update" };

/**
 * Edit affordance for one stored block. Cards with a header (thinking, steering)
 * place the button in their own header row via `render(action)`; response text
 * reserves a right-hand gutter for it, so the button never covers content.
 */
function EditableOutput({ turn, turnIndex, blockIndex, kind, render }: {
  turn: AssistantTurn; turnIndex?: number; blockIndex: number; kind: EditableKind;
  render: (action?: React.ReactNode) => React.ReactNode;
}) {
  const edit = React.useContext(ModelOutputEditContext);
  const [editing, setEditing] = React.useState(false);
  // `turn` is the stored turn at `turnIndex`, so editors start from the exact
  // saved block text. Passing it directly (rather than a context holding the
  // whole transcript) keeps settled messages from re-rendering on every
  // streaming frame.
  const source = turnIndex === undefined ? undefined : turn.blocks[blockIndex];
  const original = source && source.kind === kind ? source.text : undefined;
  // The user's own steering updates are always editable; model output only with the opt-in.
  const enabled = !!edit && (kind === "steering" || edit.enabled);
  React.useEffect(() => { if (edit?.disabled || !enabled) setEditing(false); }, [edit?.disabled, enabled]);
  if (!edit || !enabled || turnIndex === undefined || original === undefined) return <>{render()}</>;
  const label = EDIT_LABEL[kind];
  if (editing && !edit.disabled) return <OutputEditor initialText={original} label={label} onCancel={() => setEditing(false)}
    onSave={(text) => { setEditing(false); if (text !== original) edit.save(turnIndex, blockIndex, kind, original, text); }} />;
  const action = <button type="button" className="message-action output-edit-action" aria-label={label}
    title={edit.disabled ? "Wait for the run to finish to edit" : label} disabled={edit.disabled}
    onClick={(event) => { event.stopPropagation(); setEditing(true); }}><Icon name="edit" size={14} /></button>;
  if (kind !== "text") return <div className={`editable-output editable-${kind}`}>{render(action)}</div>;
  return <div className="editable-output editable-text">{render()}{action}</div>;
}

const AssistantContent = React.memo(function AssistantContent({ turn, turnIndex, running, phase, onImplement, onOpenSubagent, approvals, taskApprovals, holdOpen }: {
  turn: AssistantTurn; turnIndex?: number; running: boolean; phase?: string; holdOpen?: boolean;
  onImplement?: (path: string) => void; onOpenSubagent?: (callId: string) => void;
  approvals: Record<string, ApprovalRequestInfo>; taskApprovals: Record<string, ApprovalRequestInfo[]>;
}) {
  const { activity, conclusion } = splitWork(turn, running);
  const forceOpen = turn.blocks.some(block => block.kind === "tool" && (
    !!approvals[block.callId] || !!taskApprovals[block.callId]?.length ||
    block.status === "running" && (block.name === "AskQuestion" || block.name === "ask_question")
  ));
  const sourceIndex = sourceIndexOf(turn);
  const render = (blocks: AssistantBlock[], live: boolean) => {
    const items = groupBlocks(blocks);
    return items.map((block, index) => {
      if (block.kind === "explore-group") return <ExploringSection key={index} tools={block.tools}
        live={live && index === items.length - 1} onImplement={onImplement} onOpenSubagent={onOpenSubagent} approvals={approvals} />;
      if (block.kind === "text") return <div className="block-group" key={index}>
        <EditableOutput turn={turn} turnIndex={turnIndex} blockIndex={sourceIndex(block)} kind="text" render={() => <RenderBoundary scope="block" resetKey={block.text} raw={() => block.text}><Markdown text={block.text} /></RenderBoundary>} />
      </div>;
      if (block.kind === "thinking") return <EditableOutput key={index} turn={turn} turnIndex={turnIndex} blockIndex={sourceIndex(block)} kind="thinking"
        render={(action) => <ThinkingCard block={block} action={action} />} />;
      if (block.kind === "error") return <div className="block-group" key={index}><ErrorCard block={block} /></div>;
      if (block.kind === "compaction") return <div className="block-group" key={index}><CompactionCard block={block} /></div>;
      if (block.kind === "max-steps") return <div className="block-group" key={index}><MaxStepsCard block={block} running={running} /></div>;
      if (block.kind === "verification") return <VerificationCard key={index} summary={block.summary} />;
      if (block.kind === "steering" && block.source) return <EventNote key={index} source={block.source} text={block.text} />;
      if (block.kind === "steering") return <EditableOutput key={index} turn={turn} turnIndex={turnIndex} blockIndex={sourceIndex(block)} kind="steering"
        render={(action) => <SteeringNote text={block.text} action={action} />} />;
      return <div className="block-group" key={index}>
        <RenderBoundary scope="block" resetKey={block} raw={() => safeStringify(block)}>
          <ToolCard block={block} onImplement={onImplement} onOpenSubagent={onOpenSubagent} awaitingApproval={!!taskApprovals[block.callId]?.length} />
        </RenderBoundary>
        {approvals[block.callId] && <ApprovalCard request={approvals[block.callId]} inline />}
        {taskApprovals[block.callId]?.map(request => <ApprovalCard key={request.requestId} request={request} />)}
      </div>;
    });
  };
  return <WorkingSection running={running} startedAt={turn.startedAt} endedAt={turn.endedAt} durationMs={turn.durationMs}
    hasActivity={activity.length > 0} forceOpen={forceOpen} holdOpen={holdOpen} activity={render(activity, running)}
    conclusion={conclusion.length ? render(conclusion, false) : undefined}
    status={phase ? <div className="phase-row"><ThinkingStatus text={phase} /></div> : undefined} />;
});

function SubagentChat({
  block,
  approvals,
  convId,
}: {
  block: import("./types").ToolBlock;
  approvals?: Record<string, ApprovalRequestInfo>;
  convId?: string;
}) {
  const parentRunning = React.useContext(TaskActivityContext);
  const subDone = block.subStatus === "finished" || block.subStatus === "cancelled" || block.subStatus === "error" || block.subStatus === "interrupted";
  const running = !subDone && (block.status === "running" || !!block.subStatus || (block.subBlocks?.length ?? 0) > 0);
  const sub = block.subBlocks ?? [];
  const taskPrompt = String(block.input?.prompt || "").trim();
  const subType = String(block.input?.subagent_type || "").trim();
  const subName = subType && subType !== "generalPurpose" ? subType : "";
  const [promptOpen, setPromptOpen] = React.useState(false);
  const pinnedApprovals = React.useMemo(() => approvalsForSubagent(block, approvals), [block, approvals]);

  return (
    <div className="subagent-view" data-running={running}>
      <TaskActivityContext.Provider value={parentRunning && running}>
      <div className="msg user subagent-task-msg message-shell">
        <div className="role">
          <Icon name="task" /> Task
          {subName ? <span className="sub-chip sub-type" title={`Subagent: ${subName}`}>{subName}</span> : null}
        </div>
        {taskPrompt ? (
          <div
            className={"subagent-prompt" + (promptOpen ? " open" : " clamp")}
            onClick={() => setPromptOpen((o) => !o)}
            role="button"
            tabIndex={0}
            aria-expanded={promptOpen}
            onKeyDown={activateOnKey(() => setPromptOpen((o) => !o))}
            title={promptOpen ? "Click to collapse" : "Click to expand"}
          >
            <Markdown text={taskPrompt} />
          </div>
        ) : (
          <span className="subagent-prompt-empty">(no task prompt)</span>
        )}
        <MessageActions variant="user" text={taskPrompt} />
      </div>
      <div className="msg assistant message-shell">
        <div className="role"><Icon name="bot" /> Subagent</div>
        <div className="bubble">
          {sub.length === 0 ? (
            <div className="sub-empty">{running ? "Starting…" : "No activity"}</div>
          ) : (
            groupBlocks(sub).map((b, bi) =>
              b.kind === "explore-group" ? (
                <ExploringSection key={bi} tools={b.tools} />
              ) : b.kind === "text" ? (
                <div className="block-group" key={bi}><Markdown text={b.text} /></div>
              ) : b.kind === "thinking" ? (
                <ThinkingCard key={bi} block={b} />
              ) : b.kind === "error" ? (
                <div className="block-group" key={bi}><ErrorCard block={b} /></div>
              ) : b.kind === "compaction" ? (
                <div className="block-group" key={bi}><CompactionCard block={b} /></div>
              ) : b.kind === "max-steps" ? (
                <div className="block-group" key={bi}><MaxStepsCard block={b} running={false} /></div>
              ) : b.kind === "verification" ? (
                <VerificationCard key={bi} summary={b.summary} />
              ) : b.kind === "steering" && b.source ? (
                <EventNote key={bi} source={b.source} text={b.text} />
              ) : b.kind === "steering" ? (
                <SteeringNote key={bi} text={b.text} />
              ) : (
                <div className="block-group" key={bi}><ToolCard block={b} /></div>
              )
            )
          )}
          {running && (
            <div className="phase-row"><ThinkingStatus text="Working" /></div>
          )}
          {pinnedApprovals.length > 0 && (
            <div className="subagent-approvals">
              {pinnedApprovals.map((r) => (
                <ApprovalCard key={r.requestId} request={r} />
              ))}
            </div>
          )}
          {!running && block.result && (
            <div className="sub-summary">
              <div className="sub-summary-label">Summary</div>
              <Markdown text={block.result} />
            </div>
          )}
        </div>
        <MessageActions variant="assistant" text={[responseText(sub), !running ? block.result : ""].filter(Boolean).join("\n\n")} />
      </div>
      {block.subStatus === "interrupted" && (
        <div className="sub-interrupted" role="status">
          <span>Interrupted (app restarted). Its work so far is kept above.</span>
          <button type="button" className="sub-resume" onClick={() => post({ type: "resumeSubagent", convId, callId: block.callId, ...(block.input?.resume ? { agentId: String(block.input.resume) } : {}) })}>Resume</button>
        </div>
      )}
      </TaskActivityContext.Provider>
    </div>
  );
}

interface ChatSession {
  turns: Turn[];
  running: boolean;
  status: { text: string; error?: boolean };
  /** Tokens used in the last request (context consumption). */
  usedTokens?: number;
}
/** The agent has asked a question and is waiting for the answer. */
function hasOpenQuestion(turns: Turn[]): boolean {
  const last = turns[turns.length - 1];
  return !!last && "blocks" in last && last.blocks.some((block) => block.kind === "tool" && block.status === "running" && (block.name === "AskQuestion" || block.name === "ask_question"));
}
const NO_APPROVALS: ApprovalRequestInfo[] = [];
const NO_TASK_APPROVALS: Record<string, ApprovalRequestInfo[]> = {};
const NO_BACKGROUND: BackgroundJob[] = [];
const ACTION_LABEL: Record<ApprovalRequestInfo["actionType"], string> = {
  shell: "Terminal command",
  edits: "File edit",
  delete: "File delete",
  outside: "Outside-workspace access",
  mcp: "MCP tool",
  web: "Web access",
  computer: "Computer control",
  conversation: "Message another conversation",
};

/** In-chat approval prompt rendered on the tool/action card. Approve has a
 *  dropdown mirroring the Behavior settings for this action type (options
 *  update the global policy too). The agent stays blocked until resolved. */
function ApprovalCard({ request, inline }: { request: ApprovalRequestInfo; inline?: boolean }) {
  const [menu, setMenu] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);
  const resolve = (msg: Omit<Extract<OutMessage, { type: "resolveApproval" }>, "type" | "requestId">) =>
    post({ type: "resolveApproval", requestId: request.requestId, ...msg });
  const label = ACTION_LABEL[request.actionType].toLowerCase();
  const consent = request.consent;
  if (consent) {
    const app = consent.app || "this app";
    return (
      <div className={"approval-card" + (inline ? " inline" : "")} role="group" aria-label="Computer use consent" onClick={(e) => e.stopPropagation()}>
        <div className="ap-head">
          <Icon name="laptop" size={14} />
          <span className="ap-title">{consent.kind === "app" ? `Allow control of ${app}?` : consent.kind === "action" ? `Allow ${/"([a-z_]+)"/.exec(request.detail)?.[1]?.replace(/_/g, " ") ?? "this action"}?` : "Allow screen access for this chat?"}</span>
          <span className="ap-tool">Computer</span>
        </div>
        <div className="ap-detail">{consent.kind === "action" && <div>{request.detail}</div>}{(consent.kind !== "action" || consent.app) && <code>{consent.title ? `${app} - ${consent.title}` : consent.kind === "action" ? app : request.detail || app}</code>}</div>
        <div className="ap-actions">
          <button className="ap-btn allow" onClick={() => resolve({ approve: true })}>{consent.kind === "action" ? "Allow once" : "Allow for this chat"}</button>
          {consent.kind === "app" && (
            <button className="ap-btn allow-always" title={`Allow ${app} now and add it to the allowed apps in Computer use settings`}
              onClick={() => resolve({ approve: true, pattern: consent.app, addPattern: "allow" })}>
              Always allow <code>{app}</code>
            </button>
          )}
          <button className="ap-btn deny" onClick={() => resolve({ approve: false })}>Deny</button>
        </div>
      </div>
    );
  }
  const isComputer = request.actionType === "computer";
  return (
    <div className={"approval-card" + (inline ? " inline" : "")} role="group" aria-label="Approval request" onClick={(e) => e.stopPropagation()}>
      <div className="ap-head">
        <Icon name="tools" size={14} />
        <span className="ap-title">{ACTION_LABEL[request.actionType]} needs approval</span>
        <span className="ap-tool">{request.toolName}</span>
      </div>
      {!inline && <div className="ap-detail"><code>{request.detail}</code></div>}
      <div className="ap-actions">
        <div className="ap-approve-group" ref={menuRef}>
          <button className="ap-btn allow" onClick={() => resolve({ approve: true })}>Approve</button>
          <button className="ap-btn allow ap-arrow" title="Approve options (these also update Behavior settings)" onClick={() => setMenu((v) => !v)}>
            <Icon name="chevD" size={11} />
          </button>
          {menu && (
            <div className="ap-menu">
              {isComputer ? (<>
                <button className="ap-menu-item" title="Approve, and only ask when the agent first acts on an app that is not in the allowed list"
                  onClick={() => resolve({ approve: true, setComputerApproval: "new-apps" })}>
                  Only ask for new apps
                </button>
                <button className="ap-menu-item" onClick={() => post({ type: "openSettings", section: "computer" })}>
                  <Icon name="settings" size={12} /> Computer use settings…
                </button>
              </>) : (<>
              {request.suggestion && (
                <button
                  className="ap-menu-item"
                  title={`Approve and add "${request.suggestion}" to the ${label} allow list`}
                  onClick={() => resolve({ approve: true, pattern: request.suggestion, addPattern: "allow" })}
                >
                  Always allow <code>{request.suggestion}</code>
                </button>
              )}
              <button
                className="ap-menu-item"
                title={`Approve and only ask for risky-looking ${label}s from now on`}
                onClick={() => resolve({ approve: true, setMode: "review" })}
              >
                Auto review {label}s
              </button>
              <button
                className="ap-menu-item"
                title={`Approve and run every ${label} without asking from now on`}
                onClick={() => resolve({ approve: true, setMode: "allow" })}
              >
                Run everything ({label}s)
              </button>
              {request.suggestion && (
                <button
                  className="ap-menu-item danger"
                  title={`Reject and add "${request.suggestion}" to the deny list`}
                  onClick={() => resolve({ approve: false, pattern: request.suggestion, addPattern: "deny" })}
                >
                  Always deny <code>{request.suggestion}</code>
                </button>
              )}
              <button className="ap-menu-item" onClick={() => post({ type: "openSettings", section: "behavior" })}>
                <Icon name="settings" size={12} /> Behavior settings…
              </button>
              </>)}
            </div>
          )}
        </div>
        <button className="ap-btn deny" onClick={() => resolve({ approve: false })}>Reject</button>
      </div>
    </div>
  );
}

/** Short two-tone chime via WebAudio (no asset files needed). */
function playCompletionSound() {
  try {
    const ctx = new AudioContext();
    const play = (freq: number, at: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.3);
    };
    play(660, 0);
    play(880, 0.12);
    setTimeout(() => ctx.close(), 800);
  } catch { /* audio unavailable */ }
}

/** Desktop shell hooks; absent in the VS Code extension. */
export interface DesktopAppProps {
  environment: DesktopEnvironment;
  /** Opens the folder picker, or switches to a recent folder when given its path. */
  onChooseFolder: (path?: string) => void;
  /** Returns to chatting without a folder. */
  onCloseFolder?: () => void;
  /** A notice shown right below the window chrome, such as an available update. */
  banner?: React.ReactNode;
  /** Window frame and new-chat pills, injected so the VS Code bundle never includes them. */
  ui: DesktopUi;
}

export function App({ desktop }: { desktop?: DesktopAppProps } = {}) {
  const [mode, setMode] = React.useState<Mode>("agent");
  const desktopLayout = isDesktop && !!desktop;
  // A code block's Run button: the desktop layout opens its Terminal pane; in VS Code the host opens an editor terminal.
  React.useEffect(() => {
    if (isDesktop) return;
    const onRun = (event: Event) => {
      const { command, cwd } = (event as CustomEvent<{ command?: string; cwd?: string }>).detail ?? {};
      if (command) post({ type: "runInTerminal", command, ...(cwd ? { cwd } : {}) });
    };
    window.addEventListener("dk-run-in-terminal", onRun);
    return () => window.removeEventListener("dk-run-in-terminal", onRun);
  }, []);
  const [models, setModels] = React.useState<string[]>([]);
  const [modelList, setModelList] = React.useState<ModelDef[]>([]);
  const [modelsStatus, setModelsStatus] = React.useState<ModelsStatus>();
  const [selectedModel, setSelectedModel] = React.useState("");
  const [conversations, setConversations] = React.useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = React.useState<string | undefined>(undefined);
  const [workspaceRoot, setWorkspaceRoot] = React.useState<string>();
  const [approvalPolicy, setApprovalPolicy] = React.useState<ApprovalPolicy>();
  const [openTabs, setOpenTabs] = React.useState<string[]>([]); // IDs of tabs visible in tab bar
  const workspaceReady = React.useRef(false);
  const [goals, setGoals] = React.useState<Record<string, ConversationGoal>>({});
  const [parkedIds, setParkedIds] = React.useState<string[]>([]);
  const [backgroundJobs, setBackgroundJobs] = React.useState<Record<string, BackgroundJob[]>>({});
  // Ids of commands whose process is alive, per conversation; null until the host reports them (an older host never does).
  const [liveShells, setLiveShells] = React.useState<Record<string, string[]> | null>(null);
  const [workflowDialog, setWorkflowDialog] = React.useState<"goal" | "review" | "steer" | null>(null);
  const [historyResults, setHistoryResults] = React.useState<{ requestId: number; list: ConversationSummary[]; partial?: boolean; truncated?: { searched: number; total: number } }>();
  // Desktop: every folder that owns sessions, the one the app is bound to, and the state of a live folder switch.
  const [folders, setFolders] = React.useState<SessionFolder[]>();
  /** The user's manual folder-group order from the host, and the "rename the open session" request of the application menu. */
  const [groupOrder, setGroupOrder] = React.useState<string[]>();
  const [renameTick, setRenameTick] = React.useState(0);
  const [currentFolderId, setCurrentFolderId] = React.useState<string>();
  const [folderSwitching, setFolderSwitching] = React.useState(false);
  const [folderNotice, setFolderNotice] = React.useState<{ text: string; error?: boolean }>();
  const folderStateRef = React.useRef<{ folders?: SessionFolder[]; conversations: ConversationSummary[]; running: string[] }>({ conversations: [], running: [] });
  // Per-tab composer drafts. Key "" = brand-new chat (no backend id yet).
  const draftsRef = React.useRef<Map<string, ComposerDraft>>(new Map());
  const [, setDraftTick] = React.useReducer((n: number) => n + 1, 0);
  const hasDraft = (id: string) => {
    const d = draftsRef.current.get(id);
    return !!(d && (d.text.trim() || d.attachments.length));
  };
  // Shared-draft key: one composer draft follows the user across tabs unless
  // the Per-Tab Composer Drafts setting is on.
  const SHARED_DRAFT = "\u0000shared";
  // Saving the drafts sends all of them, attachments included: it waits for a pause in typing (see draftSync.ts) and is
  // flushed when the user leaves the composer or the conversation, so the host never misses the last keystrokes.
  const draftSync = React.useMemo(() => createDraftSync(() => post({ type: "updateChatWorkspace", state: { drafts: Object.fromEntries(draftsRef.current) } })), []);
  React.useEffect(() => {
    const flush = () => draftSync.flush();
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    // Focus leaving any field (the composer included), the window losing focus, the page being hidden or closed.
    document.addEventListener("focusout", flush, true);
    window.addEventListener("blur", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("focusout", flush, true);
      window.removeEventListener("blur", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [draftSync]);
  const setTabDraft = React.useCallback((id: string, d: ComposerDraft) => {
    const empty = !d.text.trim() && d.attachments.length === 0;
    if (empty) draftsRef.current.delete(id);
    else draftsRef.current.set(id, d);
    if (workspaceReady.current) draftSync.schedule();
    // Keep a New Chat tab pinned while its composer has content.
    if (id === "") {
      setOpenTabs((t) => {
        if (!empty && !t.includes("")) return [...t, ""];
        if (empty && t.includes("") && activeIdRef.current) return t.filter((x) => x !== "");
        return t;
      });
      setDraftTick();
    }
  }, [draftSync]);
  React.useEffect(() => {
    if (workspaceReady.current) post({ type: "updateChatWorkspace", state: { openTabs } });
  }, [openTabs]);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const moreRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [moreOpen]);
  const [personas, setPersonas] = React.useState<PersonaInfo[]>([]);
  const [personaId, setPersonaId] = React.useState("default");
  const [hasProviders, setHasProviders] = React.useState(true);
  // False until the host sends the first state: before that the window knows neither the open conversation nor its messages.
  const [booted, setBooted] = React.useState(false);
  const [teams, setTeams] = React.useState<TeamInfo[]>([]);
  const [activeTeamIds, setActiveTeamIds] = React.useState<string[]>([]);
  const [uiPrefs, setUiPrefs] = React.useState<{ chatTextSize: string; submitWithCtrlEnter: boolean; maxTabCount: number; completionSound: boolean; perTabDrafts: boolean; motion?: MotionPreference; appearance?: "system" | "light" | "dark"; hardwareAcceleration?: boolean; checkForUpdates?: boolean; accentColor?: string }>({ chatTextSize: "default", submitWithCtrlEnter: false, maxTabCount: 0, completionSound: false, perTabDrafts: false, motion: "full" });
  React.useEffect(() => { setMotionPreference(uiPrefs.motion); }, [uiPrefs.motion]);
  // Until the host reports it (undefined), keep what the page was painted with.
  React.useEffect(() => { if (uiPrefs.accentColor !== undefined) applyAccent(uiPrefs.accentColor); }, [uiPrefs.accentColor]);
  React.useEffect(() => {
    if (!ownsColorScheme()) return;
    const value = normalizeAppearance(uiPrefs.appearance);
    setAppearance(value);
    void getDesktopApi()?.system.setAppearance?.(value)?.catch(() => {});
  }, [uiPrefs.appearance]);
  // Saved for the next start: Electron reads the choice before the app is ready.
  React.useEffect(() => {
    if (uiPrefs.hardwareAcceleration !== undefined) void getDesktopApi()?.system.setHardwareAcceleration?.(uiPrefs.hardwareAcceleration)?.catch(() => {});
  }, [uiPrefs.hardwareAcceleration]);
  React.useEffect(() => {
    if (uiPrefs.checkForUpdates !== undefined) void getDesktopApi()?.system.setUpdateChecks?.(uiPrefs.checkForUpdates)?.catch(() => {});
  }, [uiPrefs.checkForUpdates]);
  const uiPrefsRef = React.useRef(uiPrefs);
  React.useEffect(() => { uiPrefsRef.current = uiPrefs; }, [uiPrefs]);
  const draftKey = uiPrefs.perTabDrafts ? (activeId ?? "") : SHARED_DRAFT;
  // Switching conversation or tab: what was typed in the one being left is saved first.
  React.useEffect(() => () => draftSync.flush(), [activeId, draftKey, draftSync]);
  const [pendingChanges, setPendingChanges] = React.useState<PendingChangeInfo[]>([]);
  // Pending in-chat approval requests, keyed by conversation id.
  const [approvals, setApprovals] = React.useState<Record<string, ApprovalRequestInfo[]>>({});
  // Conversations whose run ended while another one was open and that have not been opened since (the list flags them).
  const [unread, setUnread] = React.useState<Record<string, "done" | "error">>({});
  // Conversations whose last message waits for the user (the agent marked it, or it ends in a question) until the user writes again.
  const [awaitingReply, setAwaitingReply] = React.useState<Record<string, true>>({});
  // Conversations with a question form open, as the host reports it (a conversation that is not on screen has no live transcript here).
  // What the last finished run of a conversation offers next: a two-option question and/or a prompt for the composer.
  const [followUps, setFollowUps] = React.useState<Record<string, { question: { text: string; options: [{ label: string; message: string }, { label: string; message: string }] } | null; suggestedPrompt: string | null }>>({});
  const [hostQuestion, setHostQuestion] = React.useState<Record<string, true>>({});
  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [backgroundOutput, setBackgroundOutput] = React.useState<BackgroundOutput | null>(null);
  const reviewDetailsId = React.useId();
  const changeTotals = pendingChanges.reduce((total, change) => ({
    added: total.added + (change.added ?? 0), removed: total.removed + (change.removed ?? 0),
  }), { added: 0, removed: 0 });
  // Editing an earlier user message: index of that turn. The edit composer
  // shares the global model/mode selection (one selection for all composers).
  const [editingIndex, setEditingIndex] = React.useState<number | null>(null);
  const [imagePreview, setImagePreview] = React.useState<{ images: Attachment[]; activeId: string } | null>(null);
  React.useEffect(() => { setImagePreview(null); }, [activeId]);
  // Pending edit awaiting the revert-confirm dialog. `restore` = return the
  // message to the bottom composer instead of resending it.
  const [revertPrompt, setRevertPrompt] = React.useState<{ index: number; text: string; attachments: Attachment[]; restore?: boolean } | null>(null);
  // Message restored into the bottom composer (as if not yet sent).
  const [draft, setDraft] = React.useState<{ text: string; attachments?: Attachment[] } | null>(null);
  // callId of the subagent currently opened as its own tab (null = parent chat).
  const [subTab, setSubTab] = React.useState<string | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  // Single source of truth: one independent session per conversation id. The
  // visible chat just renders the active session. Avoids any snapshot races.
  const sessionsRef = React.useRef<Map<string, ChatSession>>(new Map());
  /** Background conversations whose question was already flagged, so a repaint happens only when that changes. */
  const questionOpenRef = React.useRef<Set<string>>(new Set());
  const [, force] = React.useReducer((n) => n + 1, 0);
  // Mirror of activeId readable inside the stable message handler.
  const activeIdRef = React.useRef<string | undefined>(undefined);
  React.useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  // Composer state of the session on screen (model, mode, approvals, Computer use), restored from the host on every switch.
  // Cached per tab ("" = the new chat) so a tab switch paints instantly; the next sessionState reconciles.
  const [sessionView, setSessionView] = React.useState<SessionStateView>();
  const sessionViewRef = React.useRef<SessionStateView | undefined>(undefined);
  const sessionCacheRef = React.useRef<Map<string, SessionStateView>>(new Map());
  const applyView = (view: SessionStateView) => {
    sessionViewRef.current = view;
    setSessionView(view);
    setMode(view.mode);
    setSelectedModel(view.model || "");
    setActiveTeamIds(view.teamIds);
    setApprovalPolicy(view.approvalPolicy);
    if (view.personaId) setPersonaId(view.personaId);
  };
  const displayModelList = React.useMemo(() => overlayModelList(modelList, sessionView?.modelOptions), [modelList, sessionView?.modelOptions]);
  // Enforce Max Tab Count (0 = unlimited): drop oldest non-active tabs when over.
  React.useEffect(() => {
    const max = uiPrefs.maxTabCount;
    if (!max || max < 1 || openTabs.length <= max) return;
    setOpenTabs((tabs) => {
      const keep = [...tabs];
      while (keep.length > max) {
        // Prefer dropping real chats over a New Chat tab that still has typed text.
        const idx = keep.findIndex((id) => id !== activeIdRef.current && !(id === "" && hasDraft("")));
        if (idx === -1) break;
        keep.splice(idx, 1);
      }
      return keep;
    });
  }, [openTabs, uiPrefs.maxTabCount]);

  // Scroll the active tab into view when it changes (new/opened from history).
  const tabBarRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    tabBarRef.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, openTabs]);

  // Brand-new (id-less) chats use the "" key until the backend assigns an id.
  const sessionFor = (id: string | undefined): ChatSession => {
    const key = id ?? "";
    let s = sessionsRef.current.get(key);
    if (!s) { s = { turns: [], running: false, status: { text: "" } }; sessionsRef.current.set(key, s); }
    return s;
  };
  const active = sessionFor(activeId);
  const turns = active.turns;
  const latestComputerCall = React.useMemo(() => latestComputerCallId(turns), [turns]);
  const isRunning = active.running;
  const status = active.status;
  const allowOutputEdits = !!activeId && conversations.some((c) => c.id === activeId && c.allowModelOutputEdits);
  const setOutputEditing = (enabled: boolean) => {
    if (!activeId) return;
    setConversations((list) => list.map((c) => c.id === activeId ? { ...c, allowModelOutputEdits: enabled } : c));
    post({ type: "setModelOutputEditing", convId: activeId, enabled });
  };
  const saveOutputEdit = React.useCallback((turnIndex: number, blockIndex: number, kind: EditableKind, previousText: string, text: string) => {
    const convId = activeIdRef.current;
    const s = convId ? sessionsRef.current.get(convId) : undefined;
    if (!convId || !s || s.running) return;
    const turn = s.turns[turnIndex];
    if (turn?.role === "assistant" && turn.blocks[blockIndex]?.kind === kind) {
      // Optimistic; the host replies with its authoritative transcript.
      s.turns = s.turns.map((t, i) => i !== turnIndex || t.role !== "assistant" ? t : { ...t, blocks: t.blocks.map((b, bi) => bi === blockIndex ? { ...b, text } as AssistantBlock : b) });
      force();
    }
    post({ type: "editModelOutput", convId, turnIndex, blockIndex, kind, previousText, text });
  }, []);
  const outputEdit = React.useMemo(() => ({ enabled: allowOutputEdits, disabled: isRunning, save: saveOutputEdit }), [allowOutputEdits, isRunning, saveOutputEdit]);
  // The host supplies a fresh transcript whenever a conversation is selected.
  // Keep only the visible chat and live background runs instead of retaining
  // every transcript (including attachments and tool output) ever opened.
  // The conversation the host just named (activeIdRef, set as its message arrives) is kept too: a render that commits before the
  // activeId state catches up would otherwise delete the transcript that was just received, leaving the selected chat empty.
  React.useEffect(() => {
    for (const [id, session] of sessionsRef.current) {
      if (id !== (activeId ?? "") && id !== (activeIdRef.current ?? "") && !session.running) sessionsRef.current.delete(id);
    }
  });
  // Whether the view is pinned to the bottom. Starts true; flips off ONLY on an
  // explicit user gesture scrolling up (wheel/touch/scrollbar drag), back on
  // when the user returns to the bottom (gesture or the jump button). Mirrored
  // in state so the "scroll to bottom" button can render.
  const stickRef = React.useRef(true);
  // Set further down, once the turn window exists: records a group's real height as the resize watcher below sees it.
  const groupMeasuredRef = React.useRef<TurnWindowView["measured"] | undefined>(undefined);
  const [following, setFollowing] = React.useState(true);
  const setStick = React.useCallback((v: boolean) => {
    stickRef.current = v;
    setFollowing(v);
  }, []);
  // When the user sends a message, pin that new user bubble to the top of the
  // viewport (fresh-chat feel) instead of the default stick-to-bottom.
  const pinTopRef = React.useRef(false);
  // True while we're performing a programmatic scroll, so onScroll ignores the
  // resulting events (otherwise stick-state flip-flops → back-and-forth jank).
  const selfScrollRef = React.useRef(false);
  // Detects conversation switches so we can reset to the bottom on switch.
  const prevActiveIdRef = React.useRef<string | undefined>(activeId);
  // Host-owned durable queue. UI snapshots never trigger execution.
  const queueRef = React.useRef<Map<string, (QueuedMessage & { steering?: boolean; optimisticSteering?: boolean })[]>>(new Map());
  const pendingSteeringRef = React.useRef(new Map<string, Map<string, QueuedMessage>>());
  // The last group gets a min-height = viewport so it can be pinned to the top
  // without any real spacer element (purely visual "virtual" space that grows no
  // extra scrollable height beyond one viewport). Set imperatively so it tracks
  // the scroll area size. Never applied to the first group (already at top).
  const lastGroupRef = React.useRef<HTMLDivElement>(null);
  // The group currently carrying that virtual space (tracked so clearing it
  // never has to query every group in the transcript on each frame).
  const spacedGroupRef = React.useRef<HTMLElement | null>(null);

  // Give the last group a min-height of one viewport so its user message can be
  // scrolled to the top ("virtual space") without adding real extra scroll beyond
  // one screen. Not applied to a lone first group (it already sits at the top).
  const sizeSpacer = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Clear stale virtual space from groups that are no longer last.
    const spaced = spacedGroupRef.current;
    if (spaced && spaced !== lastGroupRef.current) {
      spaced.style.minHeight = "";
      spacedGroupRef.current = null;
    }
    const group = lastGroupRef.current;
    if (!group) return;
    // Grow the last group so the max scroll position lands exactly with the
    // group's top at the viewport top — no more (no overscroll under the sticky
    // header) and no less. `trailing` = space after the group (container bottom
    // padding) and is invariant to the group's own height, so this is stable.
    const gTop = group.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    const trailing = el.scrollHeight - gTop - group.offsetHeight;
    const minH = Math.max(0, Math.round(el.clientHeight - trailing));
    const target = `${minH}px`;
    if (group.style.minHeight !== target) group.style.minHeight = target;
    spacedGroupRef.current = group;
  }, []);

  React.useEffect(() => {
    window.addEventListener("resize", sizeSpacer);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sizeSpacer);
    if (scrollRef.current) observer?.observe(scrollRef.current);
    return () => { window.removeEventListener("resize", sizeSpacer); observer?.disconnect(); };
  }, [sizeSpacer]);

  // Turns that are off-screen render lazily at an estimated height. When one above the viewport settles at its real height (scrolling up,
  // a block expanding or loading), shift the scroll by the same amount so the line being read stays where it is.
  // Two cases move the reader: a turn entirely above the viewport changing height, and a turn that starts above the viewport switching
  // between its estimate and its real height (it grows from its top, so everything below it, including what is on screen, is pushed).
  // A turn that only grows where the user is looking (an expanded block) is left alone.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const heights = new WeakMap<Element, number>();
    const skipped = new WeakMap<Element, boolean>();
    // Whether this turn stands at an estimated height: it is not mounted (long conversations mount old turns as they come near), or the browser
    // is skipping its contents (content-visibility: auto), asked through a child because the check covers ancestors.
    const isSkipped = (group: Element) => {
      if (group.hasAttribute(UNMOUNTED_ATTRIBUTE)) return true;
      const child = group.firstElementChild;
      return !!child && typeof child.checkVisibility === "function" && !child.checkVisibility({ contentVisibilityAuto: true });
    };
    const observer = new ResizeObserver((entries) => {
      const top = el.getBoundingClientRect().top;
      const width = el.offsetWidth;
      const changes: HeightChange[] = [];
      for (const entry of entries) {
        const group = entry.target;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        const before = heights.get(group);
        const wasSkipped = skipped.get(group);
        const nowSkipped = isSkipped(group);
        heights.set(group, height);
        skipped.set(group, nowSkipped);
        if (!nowSkipped) groupMeasuredRef.current?.(group, height, width);
        if (before === undefined || before === height) continue;
        const rect = group.getBoundingClientRect();
        changes.push({ before, after: height, top: rect.top, bottom: rect.bottom, estimateChanged: wasSkipped !== nowSkipped });
      }
      const shift = scrollShift(changes, top);
      if (shift) el.scrollTop += shift;
    });
    // A turn can change state without changing height; keep the remembered state current so a later resize is not mistaken for that change.
    const sync = (event: Event) => {
      const group = event.target as Element;
      requestAnimationFrame(() => requestAnimationFrame(() => skipped.set(group, isSkipped(group))));
    };
    // Turn groups are direct children of the list. Each is registered once, when it is added: watching the whole subtree
    // would run on every streamed frame and walk every group of the transcript each time.
    const watched = new Set<Element>();
    const isGroup = (node: Node): node is Element => node.nodeType === 1 && (node as Element).classList.contains("chat-turn-group");
    const watch = (group: Element) => {
      if (watched.has(group)) return;
      watched.add(group);
      observer.observe(group);
      group.addEventListener("contentvisibilityautostatechange", sync);
    };
    const unwatch = (group: Element) => {
      if (!watched.delete(group)) return;
      observer.unobserve(group);
      group.removeEventListener("contentvisibilityautostatechange", sync);
    };
    for (const child of Array.from(el.children)) if (isGroup(child)) watch(child);
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        record.removedNodes.forEach((node) => { if (isGroup(node) && node.parentNode !== el) unwatch(node); });
        record.addedNodes.forEach((node) => { if (isGroup(node) && node.parentNode === el) watch(node); });
      }
    });
    mutations.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      for (const group of watched) group.removeEventListener("contentvisibilityautostatechange", sync);
      watched.clear();
    };
  }, []);

  // Stick-to-bottom may ONLY be re-armed by an explicit user gesture that lands
  // at the bottom (wheel down / touch / scrollbar drag). Scroll *events* alone
  // are never trusted: after a send the pinned-to-top position IS the scroll
  // bottom (the spacer sizes it that way), and layout shifts (tool cards
  // collapsing, scrollTop clamping when content shrinks, trailing smooth-scroll
  // frames) fire bottom-position scroll events that used to flip follow mode
  // back on and drag the pinned message up as the run streamed.
  const draggingRef = React.useRef(false);
  // Whether the user scrolled at all since the last send (any gesture). Gates
  // the end-of-run "reveal": we only auto-scroll to the tail if they never moved.
  const userScrolledRef = React.useRef(false);
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    // Evaluate after the browser applies the gesture's scroll (next frame).
    const evalStick = () => requestAnimationFrame(() => { setStick(atBottom()); });
    const onWheel = (e: WheelEvent) => {
      userScrolledRef.current = true;
      if (e.deltaY < 0) setStick(false); // scrolling up always unsticks
      else evalStick(); // scrolling down re-arms only if it lands at the bottom
    };
    const onDown = () => { draggingRef.current = true; }; // possible scrollbar drag
    const onUp = () => { draggingRef.current = false; };
    const onTouch = () => { userScrolledRef.current = true; evalStick(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target.closest('input, textarea, select, [contenteditable="true"], [role="combobox"]')) return;
      if (event.key === " " && event.target.closest('button, [role="button"], summary')) return;
      if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
      userScrolledRef.current = true;
      if (["ArrowUp", "PageUp", "Home"].includes(event.key) || event.key === " " && event.shiftKey) setStick(false);
      else evalStick();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchmove", onTouch, { passive: true });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("keydown", onKey);
    window.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchmove", onTouch);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerup", onUp);
    };
  }, [setStick]);

  const onScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Ignore scroll events we triggered ourselves (prevents feedback loops that
    // make the stick-to-bottom state flip-flop → visible back-and-forth jank).
    if (selfScrollRef.current) return;
    // Scroll events alone never change follow state — layout shifts during
    // streaming (cards collapsing, clamping) fire them constantly. Only a
    // scrollbar drag (pointer held) is treated as user-driven here; wheel and
    // touch are handled by their own listeners above.
    if (!draggingRef.current) return;
    userScrolledRef.current = true;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 8);
  }, [setStick]);

  // Jump-to-bottom button: scroll to the end and re-arm follow mode.
  const scrollToBottom = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setStick(true);
    selfScrollRef.current = true;
    el.scrollTo({ top: el.scrollHeight - el.clientHeight, behavior: "smooth" });
    window.setTimeout(() => { selfScrollRef.current = false; }, 450);
  }, [setStick]);

  // Returning to the main chat (close subagent tab / Back button): snap to bottom.
  // The chat list is remounted, so wait for layout (rAF) before measuring height.
  const prevSubTabRef = React.useRef<string | null>(subTab);
  React.useEffect(() => {
    const wasOpen = prevSubTabRef.current;
    prevSubTabRef.current = subTab;
    if (subTab || !wasOpen) return; // only fire on close (had a subTab, now null)
    setStick(true);
    userScrolledRef.current = false;
    pinTopRef.current = false;
    const snap = () => {
      const el = scrollRef.current;
      if (!el) return;
      selfScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      window.setTimeout(() => { selfScrollRef.current = false; }, 60);
    };
    // Two frames: after remount paints and after spacer sizing settles.
    requestAnimationFrame(() => { snap(); requestAnimationFrame(snap); });
  }, [subTab, setStick]);

  // Keep the view anchored as content changes: pin a freshly sent message to the
  // top once, otherwise follow the bottom only while the user is already there.
  // Runs after every render (streaming deltas); all scrolls are instant/idempotent
  // so re-running is cheap and never fights itself.
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Switching conversations: cancel any pending pin and land at the bottom.
    if (prevActiveIdRef.current !== activeId) {
      prevActiveIdRef.current = activeId;
      pinTopRef.current = false;
      userScrolledRef.current = false;
      setStick(true);
      // Synchronous snap in the layout effect = the first painted frame is
      // already at the end (no visible travel from the top).
      selfScrollRef.current = true;
      sizeSpacer();
      el.scrollTop = el.scrollHeight;
      selfScrollRef.current = false;
      // A long transcript keeps growing after this pass (markdown, code blocks,
      // tool cards laying out), so re-snap for a few frames until it settles.
      // ponytail: frame-count heuristic; swap for a ResizeObserver if it drifts.
      let n = 12;
      const snap = () => {
        const c = scrollRef.current;
        if (!c || !stickRef.current) return;
        selfScrollRef.current = true;
        c.scrollTop = c.scrollHeight;
        selfScrollRef.current = false;
        if (n-- > 0) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    }
    sizeSpacer();
    if (pinTopRef.current) {
      pinTopRef.current = false;
      // Autoscroll stays ON by default after a send: the pinned-to-top position
      // IS the scroll bottom (the spacer sizes it that way), so follow mode and
      // the pin agree. Only a manual scroll-up turns follow off.
      setStick(true);
      userScrolledRef.current = false;
      const last = el.querySelector<HTMLElement>(".chat-turn-group:last-child");
      if (last) {
        const top = el.scrollTop + (last.getBoundingClientRect().top - el.getBoundingClientRect().top);
        selfScrollRef.current = true;
        el.scrollTo({ top, behavior: "smooth" });
        // Release the self-scroll guard after the smooth animation settles.
        window.setTimeout(() => { selfScrollRef.current = false; }, 450);
      }
      return;
    }
    if (stickRef.current) {
      selfScrollRef.current = true;
      el.scrollTop = el.scrollHeight; // instant; no-op when already at the bottom
      requestAnimationFrame(() => { selfScrollRef.current = false; });
    }
  });


  // The host owns and persists every transcript (live and settled). The
  // webview never sends turn snapshots back: after a reload its copy may be
  // partial, and a late snapshot would overwrite a background run's result.

  // Reconcile each session's `running` flag with the host's authoritative set of
  // in-flight runs (after a webview reload the agent may still be working).
  const markRunning = (ids?: string[]) => {
    if (!ids) return;
    const set = new Set(ids);
    for (const [id, s] of sessionsRef.current) {
      if (!id) continue;
      const live = set.has(id);
      if (live && !s.running) {
        s.running = true;
        s.turns = applyEvent(s.turns, { type: "run-status", status: "running" });
        if (!s.status.text) s.status = { text: "Thinking" };
      } else if (!live && s.running) {
        // Host no longer has this run (stop, crash, IDE reopen) — clear Working.
        s.running = false;
        s.status = { text: "" };
        s.turns = forceSettleOpenWork(closeTrailingThinking(s.turns), "cancelled");
      }
    }
  };

  // Seed a session's turns from persisted data without clobbering a live run.
  const seedSession = (id: string | undefined, persisted: Turn[], usedTokens?: number, running = false) => {
    if (!id) return;
    // Stale "running" tools left on disk after IDE close → settle them.
    const restored = restoreTurns(persisted, running);
    const clean = running ? applyEvent(restored, { type: "run-status", status: "running" }) : restored;
    const s = sessionsRef.current.get(id);
    if (!s) {
      sessionsRef.current.set(id, { turns: clean, running, status: { text: running ? "Working" : "" }, usedTokens });
    } else {
      // The host owns live snapshots as well as persisted history.
      s.running = running;
      s.turns = clean;
      if (usedTokens !== undefined) s.usedTokens = usedTokens;
    }
  };

  React.useEffect(() => {
    // rAF-batch stream-driven re-renders so tool/args/text deltas don't thrash React.
    let raf = 0;
    const scheduleForce = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        force();
      });
    };
    const handler = (event: MessageEvent<InMessage>) => {
      const msg = event.data;
      switch (msg.type) {
        case "initialState":
          setBooted(true);
          setWorkspaceRoot(msg.workspaceRoot);
          if (msg.folders) setFolders(msg.folders);
          if (msg.folderId !== undefined) setCurrentFolderId(msg.folderId);
          setApprovalPolicy(msg.approvalPolicy);
          setMode(msg.mode);
          setSelectedModel(msg.selectedModel || "");
          seedSession(msg.activeId, msg.turns || [], msg.usedTokens, msg.runningConvIds?.includes(msg.activeId ?? "") ?? false);
          markRunning(msg.runningConvIds);
          activeIdRef.current = msg.activeId;
          setActiveId(msg.activeId);
          { const cached = sessionCacheRef.current.get(msg.activeId ?? ""); if (cached) applyView(cached); }
          setPersonas(msg.personas || []);
          setPersonaId(msg.activePersonaId || "default");
          setHasProviders(!!msg.hasProviders);
          if (msg.teams) setTeams(msg.teams);
          if (msg.activeTeamIds) setActiveTeamIds(msg.activeTeamIds);
          if (msg.uiPrefs) setUiPrefs(msg.uiPrefs);
          if (msg.workspaceState) {
            draftsRef.current = new Map(Object.entries(msg.workspaceState.drafts));
            setOpenTabs([...new Set([...msg.workspaceState.openTabs, ...msg.activeId ? [msg.activeId] : []])]);
            setDraftTick();
          } else if (msg.activeId) setOpenTabs((t) => t.includes(msg.activeId!) ? t : [...t, msg.activeId!]);
          workspaceReady.current = true;
          force();
          break;
        case "workflowState": {
          const next = new Map<string, (QueuedMessage & { steering?: boolean; optimisticSteering?: boolean })[]>();
          const ids = new Set([...Object.keys(msg.queues), ...Object.keys(msg.steeringQueues ?? {}), ...pendingSteeringRef.current.keys()]);
          for (const id of ids) {
            const rows = [...msg.queues[id] ?? []] as (QueuedMessage & { steering?: boolean; optimisticSteering?: boolean })[];
            const previous = queueRef.current.get(id) ?? [];
            const mailbox = msg.steeringQueues?.[id] ?? [];
            const waiting = new Map((pendingSteeringRef.current.get(id) ?? new Map()).entries());
            for (const item of mailbox) waiting.set(item.id, item);
            for (const item of waiting.values()) {
              if (rows.some(row => row.id === item.id)) continue;
              const index = previous.findIndex(row => row.id === item.id);
              rows.splice(index < 0 ? rows.length : Math.min(index, rows.length), 0, {
                ...item, steering: mailbox.some(entry => entry.id === item.id),
                optimisticSteering: !mailbox.some(entry => entry.id === item.id),
              });
            }
            next.set(id, rows);
          }
          queueRef.current = next;
          setGoals(msg.goals);
          setBackgroundJobs(msg.background ?? {});
          setLiveShells(msg.liveShells ?? null);
          setParkedIds(msg.parked ?? []);
          force();
          break;
        }
        case "queueSteeringResult":
          pendingSteeringRef.current.get(msg.convId)?.delete(msg.requestId);
          if (!msg.accepted) queueRef.current.set(msg.convId, (queueRef.current.get(msg.convId) ?? [])
            .filter(item => item.id !== msg.requestId || !item.optimisticSteering));
          force();
          break;
        case "conversationSearchResults":
          setHistoryResults({ requestId: msg.requestId, list: msg.list, partial: msg.partial, truncated: msg.truncated });
          break;
        case "requestAccepted":
          if (msg.created) {
            const pending = sessionsRef.current.get("");
            if (pending) { sessionsRef.current.set(msg.convId, pending); sessionsRef.current.delete(""); }
            { const view = sessionCacheRef.current.get(""); if (view) sessionCacheRef.current.set(msg.convId, { ...view, convId: msg.convId, started: true }); }
            activeIdRef.current = msg.convId;
            setActiveId(msg.convId);
            setOpenTabs((tabs) => [...new Set([...tabs.filter((id) => id !== ""), msg.convId])]);
          }
          break;
        case "steeringAccepted":
          sessionFor(msg.convId).status = { text: "Update will apply at the next agent step" };
          force();
          break;
        case "queueDraft": {
          const key = uiPrefsRef.current.perTabDrafts ? msg.convId : SHARED_DRAFT;
          draftsRef.current.set(key, msg.draft);
          if (activeIdRef.current === msg.convId) setDraft(msg.draft);
          setDraftTick();
          break;
        }
        case "modelSelected":
          // The per-session view (sessionState) owns the shown model; this mirror of the global default must not overwrite it.
          if (!sessionViewRef.current) setSelectedModel(msg.model || ""); // auto hidden for now
          break;
        case "sessionState": {
          const key = msg.convId ?? "";
          sessionCacheRef.current.set(key, msg.state);
          if (key === (activeIdRef.current ?? "")) applyView(msg.state);
          break;
        }
        case "configState":
          if (msg.approvalPolicy) setApprovalPolicy(msg.approvalPolicy);
          setPersonas(msg.personas || []);
          setHasProviders(!!msg.hasProviders);
          if (msg.teams) setTeams(msg.teams);
          if (msg.activeTeamIds) setActiveTeamIds(msg.activeTeamIds);
          if (msg.uiPrefs) setUiPrefs(msg.uiPrefs);
          // Only follow the global default persona for brand-new (empty) chats.
          if (sessionFor(activeIdRef.current).turns.length === 0) setPersonaId(msg.activePersonaId || "default");
          break;
        case "modelsFetched": {
          // Repeated pushes (cache, then refresh) often carry the same list: keep the old arrays so the picker does not re-render.
          const nextModels = msg.models || [];
          setModels((prev) => sameJson(prev, nextModels) ? prev : nextModels);
          if (msg.modelList) { const nextList = msg.modelList; setModelList((prev) => sameJson(prev, nextList) ? prev : nextList); }
          setModelsStatus((prev) => sameJson(prev, msg.status) ? prev : msg.status);
          break;
        }
        case "pendingChanges":
          setPendingChanges(msg.changes || []);
          break;
        case "folderSwitch":
          if (msg.phase === "start") setFolderSwitching(true);
          else {
            setFolderSwitching(false);
            if (msg.phase === "error") setFolderNotice({ text: msg.message || "Could not switch folders.", error: true });
            else {
              const state = folderStateRef.current;
              const target = state.folders?.find(f => f.id === msg.folderId);
              const elsewhere = state.running.filter(id => { const folderId = state.conversations.find(c => c.id === id)?.folderId; return !!folderId && folderId !== msg.folderId; }).length;
              if (target) setFolderNotice({ text: `Switched to ${target.name}` + (elsewhere ? `. ${elsewhere} session${elsewhere > 1 ? "s" : ""} still running in other folders.` : "") });
            }
          }
          break;
        case "conversations":
          // One row per conversation: a list that names an id twice would draw it twice (and React would keep the stale copy).
          setConversations([...new Map((msg.list || []).map((c) => [c.id, c] as const)).values()]);
          if (msg.folders) setFolders(msg.folders);
          if (msg.currentFolderId !== undefined) setCurrentFolderId(msg.currentFolderId);
          if (msg.groupOrder) setGroupOrder(msg.groupOrder);
          folderStateRef.current = { folders: msg.folders ?? folderStateRef.current.folders, conversations: msg.list || [], running: msg.runningConvIds ?? [] };
          { const ids = new Set((msg.list || []).map((c: ConversationSummary) => c.id));
            // The open conversation stays even when a list leaves it out: lists arrive in parts while the other folders load at
            // startup, and dropping its messages here left the selected conversation showing an empty new chat.
            const open = activeIdRef.current;
            setOpenTabs((t) => t.filter((id) => id === "" || id === open || ids.has(id)));
            // Keep the "" pending session (brand-new chat awaiting its id).
            for (const k of [...sessionsRef.current.keys()]) if (k !== "" && k !== open && !ids.has(k)) sessionsRef.current.delete(k);
          }
          if (msg.activeId) setOpenTabs((t) => t.includes(msg.activeId!) ? t : [...t, msg.activeId!]);
          markRunning(msg.runningConvIds);
          break;
        case "modelOutputEdited": {
          const s = sessionsRef.current.get(msg.convId);
          if (s && !s.running) s.turns = reuseTurns(s.turns, msg.turns);
          if (msg.convId === activeIdRef.current) force();
          break;
        }
        case "loadConversation":
          setWorkspaceRoot(msg.workspaceRoot);
          if (msg.folders) setFolders(msg.folders);
          if (msg.folderId !== undefined) setCurrentFolderId(msg.folderId);
          if (!msg.activeId) sessionsRef.current.set("", { turns: [], running: false, status: { text: "" } });
          else seedSession(msg.activeId, msg.turns || [], msg.usedTokens, msg.running === true);
          activeIdRef.current = msg.activeId;
          setActiveId(msg.activeId);
          { const cached = sessionCacheRef.current.get(msg.activeId ?? ""); if (cached) applyView(cached); }
          setHistoryOpen(false);
          if (msg.personaId) setPersonaId(msg.personaId);
          setOpenTabs((t) => {
            let next = t;
            if (msg.activeId && !next.includes(msg.activeId)) next = [...next, msg.activeId];
            // Brand-new chat (no id yet): show a New Chat tab.
            if (!msg.activeId && !next.includes("")) next = [...next, ""];
            // Drop empty New Chat tab when leaving it for a real conversation (draft keeps it).
            if (msg.activeId && next.includes("") && !hasDraft("")) next = next.filter((id) => id !== "");
            return next;
          });
          force();
          break;
        case "runStarted": {
          // First message in a brand-new chat: migrate the pending (id-less) session.
          if (msg.created) {
            const pending = sessionsRef.current.get("") ;
            if (pending) { sessionsRef.current.set(msg.convId, pending); sessionsRef.current.delete(""); }
            const queued = queueRef.current.get("");
            if (queued) { queueRef.current.set(msg.convId, queued); queueRef.current.delete(""); }
            const d = draftsRef.current.get("");
            if (d) { draftsRef.current.set(msg.convId, d); draftsRef.current.delete(""); }
            if (!activeIdRef.current) {
              activeIdRef.current = msg.convId;
              setActiveId(msg.convId);
            }
            setOpenTabs((t) => {
              const next = t.filter((id) => id !== "");
              return next.includes(msg.convId) ? next : [...next, msg.convId];
            });
          }
          const s = sessionFor(msg.convId);
          // The host sends the whole transcript; keep the turn objects already on screen where they say the same (see turnReuse.ts).
          if (msg.turns) s.turns = reuseTurns(s.turns, msg.turns);
          s.running = true;
          setAwaitingReply((a) => { if (!a[msg.convId]) return a; const { [msg.convId]: _answered, ...rest } = a; return rest; });
          setUnread((u) => { if (!u[msg.convId]) return u; const { [msg.convId]: _seen, ...rest } = u; return rest; });
          s.turns = applyEvent(s.turns, { type: "run-status", status: "running" });
          s.status = { text: "Thinking" };
          force();
          break;
        }
        case "error": {
          const s = sessionFor(msg.convId ?? activeIdRef.current);
          const failedId = msg.convId ?? activeIdRef.current;
          if (failedId && failedId !== activeIdRef.current) setUnread((u) => u[failedId] === "error" ? u : { ...u, [failedId]: "error" });
          s.running = false;
          s.turns = applyEvent(s.turns, { type: "run-status", status: "error" });
          s.status = { text: "Error: " + msg.message, error: true };
          force();
          break;
        }
        case "questionAnswered": {
          const s = sessionFor(msg.convId);
          s.turns = setQuestionAnswers(s.turns, msg.callId, msg.answers);
          force();
          break;
        }
        case "backgroundOutput":
          setBackgroundOutput({ convId: msg.convId, id: msg.id, text: msg.text, done: msg.done });
          break;
        case "followUps": {
          const id = msg.convId;
          setFollowUps((all) => {
            if (!msg.question && !msg.suggestedPrompt) { if (!all[id]) return all; const { [id]: _gone, ...rest } = all; return rest; }
            return { ...all, [id]: { question: msg.question, suggestedPrompt: msg.suggestedPrompt } };
          });
          break;
        }
        case "threadAttention": {
          const id = msg.convId;
          if (msg.state === "reply") setAwaitingReply((a) => a[id] ? a : { ...a, [id]: true });
          else setHostQuestion((q) => {
            if (!!q[id] === (msg.state === "question")) return q;
            if (msg.state === "question") return { ...q, [id]: true };
            const { [id]: _closed, ...rest } = q;
            return rest;
          });
          break;
        }
        case "approvalRequest":
          setApprovals((a) => {
            const list = a[msg.convId] || [];
            if (list.some((r) => r.requestId === msg.request.requestId)) return a;
            return { ...a, [msg.convId]: [...list, msg.request] };
          });
          break;
        case "approvalResolved":
          setApprovals((a) => ({ ...a, [msg.convId]: (a[msg.convId] || []).filter((r) => r.requestId !== msg.requestId) }));
          break;
        case "agentEvent": {
          const ev = msg.event;
          const s = sessionFor(msg.convId);
          const settled = ev.type === "run-status" && (ev.status === "finished" || ev.status === "cancelled" || ev.status === "error");
          if (ev.type === "run-status") {
            s.turns = applyEvent(s.turns, ev);
            if (ev.status === "running" && msg.convId) setAwaitingReply((w) => { if (!w[msg.convId]) return w; const { [msg.convId]: _answered, ...rest } = w; return rest; });
            s.status = { text: ev.status === "running" ? "Planning next moves" : ev.status === "finished" ? "" : ev.status === "background" ? "Waiting for background tasks" : ev.status };
            // The agent has answered and only waits for background work: that is its reply finishing, as far as the user is concerned.
            if (ev.status === "background" && s.running && uiPrefsRef.current.completionSound) playCompletionSound();
            if (settled) {
              const wasRunning = s.running;
              if (wasRunning && msg.convId && msg.convId !== activeIdRef.current && ev.status !== "cancelled") {
                const kind = ev.status === "error" ? "error" : "done";
                setUnread((u) => u[msg.convId] === kind ? u : { ...u, [msg.convId]: kind });
              }
              if (wasRunning && ev.status === "finished" && msg.convId) {
                const lastTurn = s.turns[s.turns.length - 1];
                const lastText = lastTurn && "blocks" in lastTurn ? [...lastTurn.blocks].reverse().find((b) => b.kind === "text" && b.text.trim()) : undefined;
                if (lastText && lastText.kind === "text" && replyNeeded(lastText.text)) setAwaitingReply((a) => a[msg.convId] ? a : { ...a, [msg.convId]: true });
              }
              s.running = false;
              if (wasRunning && ev.status === "finished" && uiPrefsRef.current.completionSound) playCompletionSound();
              // Close open thinking + cancel any still-spinning tools/subagents.
              s.turns = forceSettleOpenWork(
                closeTrailingThinking(s.turns),
                ev.status === "error" ? "error" : "cancelled",
              );
            }
          } else {
            s.turns = applyEvent(s.turns, ev);
            if (ev.type === "user-steering" && ev.requestId) {
              pendingSteeringRef.current.get(msg.convId)?.delete(ev.requestId);
              queueRef.current.set(msg.convId, (queueRef.current.get(msg.convId) ?? []).filter(item => item.id !== ev.requestId));
            }
            if (ev.type === "thinking-delta") s.status = { text: "Thinking" };
            else if (ev.type === "text-delta") s.status = { text: "Generating" };
            else if (ev.type === "tool-call-started") s.status = { text: capitalize(toolLabel(ev.name)) };
            else if (ev.type === "tool-call-args") {/* keep current tool label while args stream */}
            else if (ev.type === "tool-call-completed") s.status = { text: "Planning next moves" };
            else if (ev.type === "retry") s.status = { text: `Retrying (${ev.attempt}/${ev.max})…` };
            else if (ev.type === "usage" && (!ev.source || ev.source === "parent")) s.usedTokens = ev.totalTokens;
            else if (ev.type === "compaction") {
              s.status = { text: ev.status === "running" ? "Compacting conversation" : "Planning next moves" };
              // The meter follows the compacted context at once, not the old size until the next reply.
              if (ev.status === "done" && ev.tokensAfter !== undefined) s.usedTokens = ev.tokensAfter;
            }
            else if (ev.type === "shell-notify") s.status = { text: ev.message };
            else if (ev.type === "error") {
              // The host records the error block in its own transcript.
              s.status = { text: "Error: " + ev.message, error: true };
            }             else if (ev.type === "mode-changed") {
              setMode(ev.mode);
              // With per-session state the host owns the session mode (it records this event itself); without it keep the legacy sync.
              if (!sessionViewRef.current) post({ type: "setMode", mode: ev.mode });
            }
          }
          // Background runs update their session without rerendering the visible
          // transcript on every token. Settling still updates the tab indicator.
          // A question opening in a background conversation changes its row (it now waits for the user), so that one repaint is worth it.
          // Checked on every event, whichever one opens or closes it (start, args, completion, settle).
          if (msg.convId !== activeIdRef.current) {
            const open = hasOpenQuestion(s.turns);
            if (open !== questionOpenRef.current.has(msg.convId)) {
              if (open) questionOpenRef.current.add(msg.convId); else questionOpenRef.current.delete(msg.convId);
              force();
            }
          }
          if (msg.convId !== activeIdRef.current && !settled) break;
          // Immediate paint on settle / tool complete; coalesce stream deltas.
          if (
            settled ||
            ev.type === "tool-call-completed" ||
            ev.type === "tool-call-started" ||
            ev.type === "user-steering" ||
            ev.type === "error" ||
            ev.type === "run-result"
          ) {
            force();
          } else {
            scheduleForce();
          }
          break;
        }
      }
    };
    window.addEventListener("message", handler);
    post({ type: "ready" });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("message", handler);
    };
  }, []);

  const sendNow = React.useCallback((convId: string | undefined, text: string, attachments?: Attachment[], model?: string, mode2?: Mode) => {
    const s = sessionFor(convId);
    // A new message answers or replaces whatever the last result offered.
    setFollowUps((all) => { if (!convId || !all[convId]) return all; const { [convId]: _used, ...rest } = all; return rest; });
    if (!s.running && !(queueRef.current.get(convId ?? "") ?? []).some(item => item.status !== "running")) {
      s.turns = [...s.turns, { role: "user", text, attachments, model, mode: mode2 }];
      s.running = true;
      s.turns = applyEvent(s.turns, { type: "run-status", status: "running" });
    }
    pinTopRef.current = true;
    force();
    post({ ...sendMessageIntent(convId, text, attachments, model, mode2), requestId: crypto.randomUUID() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSubmit = (text: string, attachments: Attachment[]) => {
    sendNow(activeIdRef.current, text, attachments.length ? attachments : undefined, selectedModel, mode);
  };

  const background = backgroundJobs[activeId ?? ""] ?? NO_BACKGROUND;
  // Subagents, checks and commands still going, beyond the background commands that already have their own rows.
  // A returned call only holds a snapshot of its process, so the host's list of living processes decides whether it is still going.
  const liveJobs = React.useMemo(() => liveShells ? new Set(liveShells[activeId ?? ""] ?? []) : undefined, [liveShells, activeId]);
  const runningTasks = React.useMemo(() => {
    const listed = new Set(background.map((job) => job.id));
    return deriveTasks(turns, isRunning, liveJobs).filter((task) => task.status === "running" && task.depth === 0 && !(task.jobId && listed.has(task.jobId)));
  }, [turns, isRunning, background, liveJobs]);
  // Queue item actions.
  const queued = (queueRef.current.get(activeId ?? "") ?? []).filter((item) => item.status !== "running");
  const isQueuedSteering = (item: typeof queued[number]) => !!item.steering || !!pendingSteeringRef.current.get(activeId ?? "")?.has(item.id);
  const removeQueued = (i: number) => {
    const item = queued[i];
    if (activeId && item && !isQueuedSteering(item)) post({ type: "queueAction", convId: activeId, id: item.id, action: "remove" });
  };
  const editQueued = (i: number) => {
    const item = queued[i];
    if (activeId && item && !isQueuedSteering(item)) post({ type: "queueAction", convId: activeId, id: item.id, action: "edit" });
  };
  const runQueuedNow = (i: number) => {
    const item = queued[i];
    if (activeId && item && !isQueuedSteering(item)) post({ type: "queueAction", convId: activeId, id: item.id, action: "run" });
  };
  const steerQueued = (item: QueuedMessage) => {
    if (activeId && isRunning && item.status === "queued" && item.text.trim() && !item.attachments?.length) {
      const pending = pendingSteeringRef.current.get(activeId) ?? new Map<string, QueuedMessage>();
      if (pending.has(item.id) || queueRef.current.get(activeId)?.find(row => row.id === item.id)?.steering) return;
      pending.set(item.id, item);
      pendingSteeringRef.current.set(activeId, pending);
      force();
      post({ type: "queueAction", convId: activeId, id: item.id, action: "steer" });
    }
  };

  // Clicking outside the inline edit composer cancels the edit.
  React.useEffect(() => {
    if (editingIndex === null) return;
    const h = (e: MouseEvent) => {
      // Portaled dropdowns (model picker / mode menu) live in document.body.
      if (!(e.target as HTMLElement).closest(".msg.user.editing, .modal-overlay, .model-picker, .mode-dropdown")) setEditingIndex(null);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [editingIndex]);

  const startEdit = (index: number, _turn: UserTurn) => {
    if (isRunning) return;
    setEditingIndex(index);
  };

  // Resend an edited earlier message. If there are file changes below it, ask the
  // user whether to revert them first; otherwise resend straight away.
  const requestEditSubmit = (index: number, text: string, attachments: Attachment[]) => {
    if (isRunning) return;
    if (pendingChanges.length > 0) {
      setRevertPrompt({ index, text, attachments });
    } else {
      commitEdit(index, text, attachments, false);
    }
  };

  // Revert to a message: drop it + everything after, put its text back into the
  // bottom composer as an unsent draft.
  const requestRevert = (index: number, turn: UserTurn) => {
    if (isRunning) return;
    if (pendingChanges.length > 0) {
      setRevertPrompt({ index, text: turn.text, attachments: turn.attachments ?? [], restore: true });
    } else {
      restoreMessage(index, turn.text, turn.attachments ?? [], false);
    }
  };

  const restoreMessage = (index: number, text: string, attachments: Attachment[], revertFiles: boolean) => {
    const s = sessionFor(activeIdRef.current);
    if (s.running) return;
    s.turns = s.turns.slice(0, index);
    setDraft({ text, attachments: attachments.length ? attachments : undefined });
    setRevertPrompt(null);
    setEditingIndex(null);
    force();
    post({ type: "revertToMessage", index, revertFiles });
  };

  const commitEdit = (index: number, text: string, attachments: Attachment[], revertFiles: boolean) => {
    const s = sessionFor(activeIdRef.current);
    if (s.running) return;
    // Drop this turn and everything after it, then append the edited message.
    s.turns = [...s.turns.slice(0, index), { role: "user", text, attachments: attachments.length ? attachments : undefined, model: selectedModel, mode }];
    s.running = true;
    s.turns = applyEvent(s.turns, { type: "run-status", status: "running" });
    s.status = { text: "Starting" };
    setEditingIndex(null);
    setRevertPrompt(null);
    pinTopRef.current = true;
    force();
    post({ type: "sendMessage", convId: activeIdRef.current ?? null, text, attachments: attachments.length ? attachments : undefined, fromIndex: index, model: selectedModel, mode, revertFiles });
  };

  const retryResponse = (index: number) => {
    for (let preceding = index - 1; preceding >= 0; preceding--) {
      const turn = turns[preceding];
      if (turn.role === "user") {
        requestEditSubmit(preceding, turn.text, turn.attachments ?? []);
        return;
      }
    }
  };

  // Switch to agent mode and kick off implementation of a written plan.
  // Stable identity so memoized tool cards aren't invalidated every frame.
  const onImplement = React.useCallback((planPath: string) => {
    setMode("agent");
    editSession({ mode: "agent" }, { type: "setMode", mode: "agent" });
    const text = planPath
      ? `Implement the plan in \`${planPath}\`. Read it first, then execute every step. Keep going until it is fully done.`
      : "Implement the plan you just wrote. Execute every step until it is fully done.";
    const s = sessionFor(activeIdRef.current);
    s.turns = [...s.turns, { role: "user", text }];
    pinTopRef.current = true;
    force();
    post(sendMessageIntent(activeIdRef.current, text, undefined, undefined, "agent"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onOpenSubagent = React.useCallback((id: string) => setSubTab(id), []);

  // Locate the subagent (task) ToolBlock for the open sub-tab.
  const findSub = (callId: string): import("./types").ToolBlock | undefined => {
    for (const t of turns) {
      if (t.role !== "assistant") continue;
      for (const b of t.blocks) {
        if (b.kind === "tool" && b.callId === callId) return b;
        if (b.kind === "tool" && b.workflowAgents?.[callId]) return b.workflowAgents[callId];
      }
    }
    return undefined;
  };
  const subBlock = subTab ? findSub(subTab) : undefined;
  // Pending approvals for the active conversation, keyed by tool callId so
  // the prompt renders directly on its tool card. Requests without a callId
  // (e.g. beforeSubmit) fall back to the bottom stack.
  const activeApprovals = approvals[activeId ?? ""] || NO_APPROVALS;
  const approvalsByCall = React.useMemo(() => {
    const m: Record<string, ApprovalRequestInfo> = {};
    for (const r of activeApprovals) if (r.callId) m[r.callId] = r;
    return m;
  }, [activeApprovals]);
  // Nested tool approvals → parent Task callId (shown on the subagent card).
  const taskApprovalsRef = React.useRef(NO_TASK_APPROVALS);
  const approvalsByTask = React.useMemo(() => {
    if (!activeApprovals.length) return taskApprovalsRef.current = NO_TASK_APPROVALS;
    const m: Record<string, ApprovalRequestInfo[]> = {};
    for (const r of activeApprovals) {
      if (!r.callId) continue;
      // A workflow's agents have no card: their approvals show on the newest running Workflow card.
      const parent = parentTaskCallId(turns, r.callId) ?? workflowCardFor(turns, r.callId);
      if (!parent) continue;
      (m[parent] ??= []).push(r);
    }
    // The transcript changes on every streamed frame while the mapping rarely does: hand back the same object so memoised messages stay memoised.
    const previous = taskApprovalsRef.current;
    if (sameListMap(previous, m)) return previous;
    taskApprovalsRef.current = m;
    return m;
  }, [activeApprovals, turns]);
  const orphanApprovals = activeApprovals.filter((r) => !r.callId);
  // Keep each user message and its assistant response in one scroll group.
  const turnGroups = React.useMemo(() => groupTurns(turns), [turns]);
  // A long conversation opens with its newest groups mounted; older ones mount as they come near the viewport (see turnWindow.ts).
  // Always mounted, wherever they are: a group with running work (which covers an open question), with a pending approval, or with the message being edited.
  const pinCalls = activeApprovals.length ? approvalsByCall : NO_PINS;
  const pinTasks = activeApprovals.length ? approvalsByTask : NO_PINS;
  const turnWindow = useTurnWindow(scrollRef, `${activeId ?? ""}|${subBlock ? "sub" : "chat"}`, activeId ?? "", turnGroups.length,
    (gi) => groupWeight(turnGroups[gi]),
    (gi) => turnGroups[gi].some(({ turn, index }) => index === editingIndex
      || ("blocks" in turn && (hasLiveWork(turn.blocks) || (activeApprovals.length > 0 && holdsCall(turn.blocks, pinCalls, pinTasks))))));
  groupMeasuredRef.current = turnWindow.measured;
  // If the sub-tab's block vanished (new conversation loaded), drop back to parent.
  React.useEffect(() => {
    if (subTab && !subBlock) setSubTab(null);
  }, [subTab, subBlock]);

  const closeTab = (id: string) => {
    if (uiPrefsRef.current.perTabDrafts) draftsRef.current.delete(id);
    setOpenTabs((tabs) => {
      const next = tabs.filter((t) => t !== id);
      // If we closed the active tab, switch to another or start fresh
      const wasActive = id === activeId || (id === "" && !activeId);
      if (wasActive) {
        const idx = tabs.indexOf(id);
        const fallback = next[Math.min(idx, next.length - 1)];
        if (fallback !== undefined) {
          if (fallback === "") post({ type: "newConversation" });
          else post({ type: "selectConversation", id: fallback });
        } else {
          // No tabs left → new conversation
          post({ type: "newConversation" });
        }
      }
      return next;
    });
  };

  // Stable handlers for memoized transcript messages (always the latest closure).
  const onUserEdit = useStableCallback((index: number, turn: UserTurn) => startEdit(index, turn));
  const onUserResend = useStableCallback((index: number, turn: UserTurn) => requestEditSubmit(index, turn.text, turn.attachments ?? []));
  const onUserRevert = useStableCallback((index: number, turn: UserTurn) => requestRevert(index, turn));
  const onRetryResponse = useStableCallback((index: number) => retryResponse(index));
  const onForkFromTurn = useStableCallback((index: number) => { if (activeIdRef.current) post({ type: "forkConversation", id: activeIdRef.current, turnIndex: index }); });
  const onPreviewImage = React.useCallback((images: Attachment[], id: string) => setImagePreview({ images, activeId: id }), []);

  // A user edit in the composer: optimistic locally, authoritative in the host (it decides whether the edit becomes a
  // new-session default or stays in this session). Without session state (older host) the legacy message is used.
  const editSession = (patch: SessionSettingPatch, legacy?: OutMessage) => {
    const view = sessionViewRef.current;
    if (!view) { if (legacy) post(legacy); return; }
    const convId = activeIdRef.current ?? null;
    post({ type: "setSessionSetting", convId, patch });
    const next = applySessionPatch(view, patch);
    sessionCacheRef.current.set(convId ?? "", next);
    applyView(next);
  };

  // Stable handlers for the memoized bottom composer (always the latest closure).
  const composerOnMode = useStableCallback((m: Mode) => {
    setMode(m);
    editSession({ mode: m }, { type: "setMode", mode: m });
  });
  const composerOnTeams = useStableCallback((ids: string[]) => {
    setActiveTeamIds(ids);
    editSession({ teamIds: ids }, { type: "setActiveTeams", teamIds: ids });
  });
  const composerOnSelectModel = useStableCallback((m: string) => {
    setSelectedModel(m);
    editSession({ model: m }, { type: "selectModel", model: m });
  });
  const composerOnSaveModelOptions = useStableCallback((modelId: string, options: ModelOption[]) => {
    if (sessionViewRef.current) {
      editSession({ modelOptions: { modelId, values: Object.fromEntries(options.map((option) => [option.key, option.value])) } });
      return;
    }
    setModelList((prev) => prev.map((m) => (m.id === modelId ? { ...m, options } : m)));
    post({ type: "saveModelOptions", modelId, options });
  });
  const composerOnResetModelOptions = useStableCallback((modelId: string) => {
    const view = sessionViewRef.current;
    if (view?.modelOptions?.[modelId]) {
      const { [modelId]: _removed, ...rest } = view.modelOptions;
      const next = { ...view, modelOptions: Object.keys(rest).length ? rest : undefined };
      sessionCacheRef.current.set(activeIdRef.current ?? "", next);
      applyView(next);
    }
    post({ type: "resetModelOptions", modelId, convId: activeIdRef.current ?? null });
  });
  const composerOnSessionSetting = useStableCallback((patch: SessionSettingPatch) => editSession(patch));
  const composerOnRunNextQueued = useStableCallback(() => runQueuedNow(queued.findIndex(item => !isQueuedSteering(item))));
  const composerOnTabDraft = useStableCallback((d: ComposerDraft) => setTabDraft(draftKey, d));
  const composerOnSubmit = useStableCallback((text: string, attachments: Attachment[]) => {
    if (folderSwitching) return; // the composer is locked while the app rebinds to another folder
    setDraft(null);
    draftsRef.current.delete(draftKey);
    draftSync.cancel(); // sent right here
    post({ type: "updateChatWorkspace", state: { drafts: Object.fromEntries(draftsRef.current) } });
    onSubmit(text, attachments);
  });
  const composerOnCancel = useStableCallback(() => post({ type: "cancelRun", convId: activeId }));
  React.useEffect(() => {
    if (!folderNotice) return;
    const timer = setTimeout(() => setFolderNotice(undefined), folderNotice.error ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [folderNotice]);

  const goalActive = !!activeId && !!goals[activeId] && goals[activeId].status !== "complete";
  const noOpenTabs = openTabs.length === 0;
  // Memoised: the desktop title row takes this element as a prop and must not render again on every streamed frame.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the handlers only read what is listed (and stable setters)
  const moreMenu = React.useMemo(() => (
          <div className="more-menu-wrap" ref={moreRef}>
            <button className={desktopLayout ? "dk-icon-btn" : "hicon"} title="More" aria-label={desktopLayout ? "More" : undefined} onClick={() => setMoreOpen((v) => !v)}>
              <Icon name={desktopLayout ? "chevD" : "more"} size={14} />
            </button>
            {moreOpen && (
              <div className="more-menu">
                <button title="Create an isolated checkout from committed HEAD. Uncommitted changes stay in this checkout." onClick={() => { setMoreOpen(false); post({ type: "createWorktreeConversation" }); }}><Icon name="gitBranch" size={13} /> New worktree chat</button>
                <button onClick={() => { setMoreOpen(false); setWorkflowDialog("review"); }}><Icon name="code" size={13} /> Review code</button>
                <button disabled={goalActive} onClick={() => { setMoreOpen(false); setWorkflowDialog("goal"); }}><Icon name="list" size={13} /> Start a goal</button>
                <button disabled={!isRunning || !activeId} onClick={() => { setMoreOpen(false); setWorkflowDialog("steer"); }}><Icon name="edit" size={13} /> Update active task</button>
                <button disabled={!activeId || isRunning} onClick={() => { setMoreOpen(false); if (activeId) post({ type: "forkConversation", id: activeId }); }}><Icon name="plus" size={13} /> Fork conversation</button>
                <button disabled={!activeId || isRunning} onClick={() => { setMoreOpen(false); if (activeId) post({ type: "archiveConversation", id: activeId, archived: true }); }}><Icon name="history" size={13} /> Archive conversation</button>
                <button role="menuitemcheckbox" aria-checked={allowOutputEdits} disabled={!activeId}
                  title="Show an edit button on this conversation's assistant text and thinking. Edits change what the model sees next."
                  onClick={() => { setMoreOpen(false); setOutputEditing(!allowOutputEdits); }}>
                  <Icon name={allowOutputEdits ? "check" : "edit"} size={13} /> Allow editing model output
                </button>
                <button onClick={() => { setMoreOpen(false); post({ type: "openBrowserTab" }); }}>
                  <Icon name="globe" size={13} /> Open Browser Tab
                </button>
                <button
                  disabled={!activeId}
                  onClick={() => { setMoreOpen(false); post({ type: "exportConversation", convId: activeId }); }}
                >
                  <Icon name="download" size={13} /> Export Conversation
                </button>
                {!desktopLayout && <button
                  disabled={noOpenTabs}
                  onClick={() => { setMoreOpen(false); draftsRef.current.clear(); draftSync.cancel(); post({ type: "updateChatWorkspace", state: { drafts: {} } }); setOpenTabs([]); post({ type: "newConversation" }); }}
                >
                  <Icon name="close" size={13} /> Close All Tabs
                </button>}
              </div>
            )}
          </div>
  ), [desktopLayout, moreOpen, activeId, goalActive, isRunning, allowOutputEdits, noOpenTabs]);
  const activeTitle = (activeId && conversations.find((c) => c.id === activeId)?.title) || "New chat";
  // A new Set per render would regroup the whole conversation list on every streamed chunk; key it by content.
  const runningKey = JSON.stringify([...sessionsRef.current.entries()].filter(([, s]) => s.running).map(([id]) => id).sort());
  const runningIds = React.useMemo(() => new Set<string>(JSON.parse(runningKey) as string[]), [runningKey]);
  // What each conversation needs from the user: an open question or approval first, then an unseen end. Keyed by content like runningKey.
  const attentionKey = JSON.stringify([
    ...Object.entries(approvals).filter(([, list]) => list.length).map(([id]) => [id, "input"]),
    ...[...sessionsRef.current.entries()].filter(([, s]) => s.running && hasOpenQuestion(s.turns)).map(([id]) => [id, "input"]),
    ...Object.keys(hostQuestion).map((id) => [id, "input"]),
    ...Object.keys(awaitingReply).map((id) => [id, "input"]),
    ...Object.entries(unread),
  ]);
  const attention = React.useMemo(() => {
    const map = new Map<string, ThreadAttention>();
    for (const [id, state] of JSON.parse(attentionKey) as [string, ThreadAttention][]) if (!map.has(id)) map.set(id, state);
    return map;
  }, [attentionKey]);
  // Opening a conversation reads it.
  React.useEffect(() => { if (activeId) setUnread((u) => u[activeId] ? Object.fromEntries(Object.entries(u).filter(([id]) => id !== activeId)) as Record<string, "done" | "error"> : u); }, [activeId]);
  const contextTotal = parseContextSize(displayModelList.find((m) => m.id === selectedModel)?.options.find((o) => o.key === "max_context")?.value) || 128_000;
  const onNewWorktree = React.useCallback(() => post({ type: "createWorktreeConversation" }), []);
  // What the desktop panes (changes, tasks) need from the conversation; stable so they do not re-render on unrelated updates.
  const desktopActions = React.useMemo<DesktopSessionData["actions"]>(() => ({
    reviewChange: (path) => post({ type: "diffChange", path }),
    keepChange: (path) => post({ type: "acceptChange", path }),
    undoChange: (path) => post({ type: "rejectChange", path }),
    keepAll: () => post({ type: "acceptAllChanges" }),
    undoAll: () => post({ type: "rejectAllChanges" }),
    stopTask: (callId) => post({ type: "cancelSubagent", callId, reason: "user" }),
    openSubagent: onOpenSubagent,
    stopBackground: (id) => post({ type: "stopBackground", convId: activeId, id }),
    resumeSubagent: (callId, agentId) => post({ type: "resumeSubagent", convId: activeId, callId, ...(agentId ? { agentId } : {}) }),
  }), [onOpenSubagent, activeId]);
  const desktopWorkspace = desktop?.environment.workspace;
  // Desktop with no folder open: file tools are withheld, so the first screen offers general prompts instead of code ones.
  // A session of another folder (or a chat without one) is judged by its own folder, not the one the app is bound to.
  // A new chat in an SSH workspace has no session yet: the folder the app shows is still that remote one (the host stays bound to its last local folder).
  const activeFolder = folders && (activeId ? folders.find(f => f.id === conversations.find(c => c.id === activeId)?.folderId) : folders.find(f => f.kind === "remote" && f.id === currentFolderId));
  const chatOnly = !!desktop && !workspaceRoot && (activeFolder ? activeFolder.id === NO_FOLDER_ID : !desktopWorkspace);
  const desktopSession = React.useMemo<DesktopSessionData>(() => ({
    conversationId: activeId,
    root: workspaceRoot ?? (activeFolder ? activeFolder.path : desktopWorkspace),
    running: isRunning,
    turns,
    pendingChanges,
    usedTokens: active.usedTokens ?? 0,
    contextTotal,
    background,
    liveJobs,
    actions: desktopActions,
  }), [background, liveJobs, activeId, workspaceRoot, desktopWorkspace, activeFolder?.id, activeFolder?.path, isRunning, turns, pendingChanges, active.usedTokens, contextTotal, desktopActions]);

  // Active-conversation actions for the desktop application menu and the title "More" menu.
  const activePinned = !!activeId && conversations.some((c) => c.id === activeId && !!c.pinnedAt);
  // Memoised for the same reason as the More menu: it is a prop of the memoised desktop chrome.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the handlers only read what is listed (and stable setters)
  const sessionMenu = React.useMemo(() => desktopLayout ? {
    canAct: !!activeId,
    running: isRunning,
    pinned: activePinned,
    onRename: () => setRenameTick((tick) => tick + 1),
    onPin: () => { if (activeId) post({ type: "pinConversation", id: activeId, pinned: !activePinned }); },
    onFork: () => { if (activeId) post({ type: "forkConversation", id: activeId }); },
    onArchive: () => { if (activeId) post({ type: "archiveConversation", id: activeId, archived: true }); },
    onDelete: () => { if (activeId) post({ type: "deleteConversation", id: activeId }); },
    onExport: (format: "json" | "markdown") => { if (activeId) post({ type: "exportConversation", convId: activeId, format }); },
    onNewWorktree,
    onReview: () => setWorkflowDialog("review"),
    onGoal: () => setWorkflowDialog("goal"),
    onSteer: () => setWorkflowDialog("steer"),
    allowOutputEdits,
    onToggleOutputEdits: () => setOutputEditing(!allowOutputEdits),
    onOpenBrowser: () => post({ type: "openBrowserTab" }),
  } : undefined, [desktopLayout, activeId, isRunning, activePinned, allowOutputEdits, onNewWorktree]);

  // Handlers of the desktop window frame. Stable, so its memoised parts (sidebar, chrome, title row) stay still while a reply streams.
  const layoutOnNew = useStableCallback(() => { setSubTab(null); post({ type: "newConversation" }); });
  const layoutOnSelect = useStableCallback((id: string) => { setSubTab(null); if (id !== activeId) post({ type: "selectConversation", id }); });
  const layoutOnSearch = useStableCallback(() => setHistoryOpen(true));
  const layoutOnSettings = useStableCallback(() => post({ type: "openSettings" }));
  const layoutOnCustomize = useStableCallback(() => post({ type: "openSettings", section: "personas" }));
  const layoutOnFork = useStableCallback((id: string) => post({ type: "forkConversation", id }));
  const layoutOnPin = useStableCallback((id: string, pinned: boolean) => post({ type: "pinConversation", id, pinned }));
  const layoutOnRename = useStableCallback((id: string, title: string) => post({ type: "renameConversation", id, title }));
  const layoutOnReorderPinned = useStableCallback((ids: string[]) => post({ type: "reorderPinned", ids }));
  const layoutOnSetGroupOrder = useStableCallback((order: string[]) => post({ type: "setGroupOrder", order }));
  const layoutOnArchive = useStableCallback((id: string) => post({ type: "archiveConversation", id, archived: true }));
  const layoutOnDelete = useStableCallback((id: string) => post({ type: "deleteConversation", id }));
  const layoutOnExport = useStableCallback((id: string, format?: "json" | "markdown") => post({ type: "exportConversation", convId: id, ...(format ? { format } : {}) }));
  const layoutOnNewInFolder = useStableCallback((folderId: string) => { setSubTab(null); post({ type: "newConversation", folderId }); });
  const layoutOnFolderAction = useStableCallback((folderId: string, action: "open" | "locate") => post({ type: "folderAction", folderId, action }));
  const subagentTitle = subBlock ? String(subBlock.input?.description || "Subagent") : undefined;
  const layoutSubagent = React.useMemo(() => subagentTitle === undefined ? undefined : { title: subagentTitle, onBack: () => setSubTab(null) }, [subagentTitle]);

  const chat = (
    <div className={"app" + (uiPrefs.chatTextSize !== "default" ? ` text-${uiPrefs.chatTextSize}` : "") + (desktopLayout ? " dk-chat" : "")} data-switching={folderSwitching || undefined}>
      {folderNotice && <div className={"dk-toast" + (folderNotice.error ? " error" : "")} role={folderNotice.error ? "alert" : "status"}>{folderNotice.text}</div>}
      {!desktopLayout && (
      <div className="chat-header">
        <div
          className="tab-bar"
          ref={tabBarRef}
          onWheel={(e) => {
            if (e.deltaY === 0) return;
            e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {openTabs.map((tabId) => {
            const openTab = (id: string) => {
              if (subTab) setSubTab(null);
              if (id === "") {
                if (activeId) post({ type: "newConversation" });
              } else if (id !== activeId) {
                post({ type: "selectConversation", id });
              }
            };
            const c = tabId ? conversations.find((x) => x.id === tabId) : undefined;
            const title = c ? c.title : "New Chat";
            const isActive = tabId === "" ? !activeId && !subTab : tabId === activeId && !subTab;
            return (
              <div
                key={tabId || "new"}
                className={"tab" + (isActive ? " active" : "")}
                role="button"
                tabIndex={0}
                aria-current={isActive ? "true" : undefined}
                onKeyDown={activateOnKey(() => openTab(tabId))}
                onClick={() => openTab(tabId)}
                onMouseDown={(e) => {
                  // middle-click closes tab (not delete)
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTab(tabId);
                  }
                }}
              >
                {tabId !== activeId && sessionsRef.current.get(tabId)?.running && <span className="status-spinner tab-spin" />}
                <span className="tab-title">{title}</span>
                <span
                  className="tab-close"
                  role="button"
                  tabIndex={0}
                  aria-label={`Close ${title}`}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); closeTab(tabId); } }}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tabId);
                  }}
                >
                  <Icon name="close" size={12} />
                </span>
              </div>
            );
          })}
          {/* Fallback New Chat tab when nothing is open and no draft tab exists */}
          {openTabs.length === 0 && !activeId && (
            <div className={"tab" + (!subTab ? " active" : "")}>
              <span className="tab-title">New Chat</span>
            </div>
          )}
          {/* Virtual tab for an opened subagent run. */}
          {subBlock && (
            <div className="tab subagent-tab active" title="Subagent">
              <span className="tab-icon"><Icon name="task" size={12} /></span>
              <span className="tab-title">{subBlock.input?.description || "Subagent"}</span>
              <span className="tab-close" role="button" tabIndex={0} aria-label="Close subagent"
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setSubTab(null); } }}
                onClick={(e) => { e.stopPropagation(); setSubTab(null); }}>
                <Icon name="close" size={12} />
              </span>
            </div>
          )}
        </div>
        <div className="actions">
          <button className="hicon" title="New Chat" onClick={() => post({ type: "newConversation" })}>
            <Icon name="plus" size={14} />
          </button>
          <button className="hicon" title="History" onClick={() => setHistoryOpen(true)}>
            <Icon name="history" size={14} />
          </button>
          <button className="hicon" title="Settings" onClick={() => post({ type: "openSettings" })}>
            <Icon name="settings" size={14} />
          </button>
          {moreMenu}
        </div>
      </div>
      )}

      {historyOpen && (
        <History
          list={conversations}
          folders={folders}
          activeId={activeId}
          onSelect={(id) => post({ type: "selectConversation", id })}
          onDelete={(id) => post({ type: "deleteConversation", id })}
          onArchive={(id, archived) => post({ type: "archiveConversation", id, archived })}
          onFork={(id) => post({ type: "forkConversation", id })}
          onSearch={(query, archived, requestId) => post({ type: "searchConversations", query, archived, requestId })}
          results={historyResults}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {activeId && goals[activeId] && <GoalBanner goal={goals[activeId]} onStatus={(status) => post({ type: "setGoalStatus", convId: activeId, status })} />}
      {workspaceRoot && <div className="worktree-banner" title={workspaceRoot}><Icon name="gitBranch" size={12} /><span>Isolated worktree · {workspaceRoot.split(/[\\/]/).pop()}</span><button className="btn-ghost" onClick={() => post({ type: "openMention", kind: "folder", path: workspaceRoot })}>Show folder</button></div>}
      {workflowDialog && <WorkflowDialog kind={workflowDialog} onClose={() => setWorkflowDialog(null)}
        onGoal={(objective, tokenBudget) => post({ type: "setGoal", convId: activeId, objective, tokenBudget })}
        onReview={(target) => post({ type: "startReview", target })}
        onSteer={(text) => { if (activeId) post({ type: "steerMessage", convId: activeId, text }); }} />}

      <div className={"chat-messages" + (booted && !subBlock && hasProviders && turns.length === 0 ? " is-empty" : "")} data-running={isRunning} ref={scrollRef} onScroll={onScroll} tabIndex={0} role="region" aria-label="Conversation">
        <TaskActivityContext.Provider value={isRunning}>
        <LatestComputerCall.Provider value={latestComputerCall}>
        <ModelOutputEditContext.Provider value={outputEdit}>
        {!booted ? (
          <div className="boot-loading" role="status" aria-live="polite"><span className="boot-spinner" aria-hidden="true" />Loading your conversation…</div>
        ) : subBlock ? (
          <SubagentChat block={subBlock} approvals={approvalsByCall} convId={activeId} />
        ) : !hasProviders ? (
          <div className="setup-screen">
            <img className="app-logo" src={document.getElementById("root")?.dataset.icon} alt="OpenCursor" />
            <StaggerReveal>
              <h1 className="setup-title t-stagger-line">Build with OpenCursor</h1>
              <div className="setup-desc t-stagger-line t-stagger-line--2">Connect your account, add an API key, or run a local model to start building.</div>
            </StaggerReveal>
            <button className="setup-btn" onClick={() => post({ type: "openSettings", section: "providers" })}>
              Get started <Icon name="chevR" size={14} />
            </button>
          </div>
        ) : turns.length === 0 ? (
          <div className="chat-empty">
            <div className="empty-hero">
              <img className="app-logo" src={document.getElementById("root")?.dataset.icon} alt="OpenCursor" />
              <StaggerReveal>
                <h1 className="empty-title t-stagger-line">Let’s build something</h1>
                <div className="empty-hint t-stagger-line t-stagger-line--2">{chatOnly ? "Ask anything." : "Turn an idea into code."}</div>
              </StaggerReveal>
            </div>
            <div className="empty-actions">
              {(chatOnly ? [
                { icon: "code", label: "Explain a concept", text: "Explain a concept to me. First, ask me which one." },
                { icon: "tools", label: "Debug a snippet", text: "Help me debug a code snippet. I will paste it next." },
                { icon: "list", label: "Draft a plan", text: "Help me plan a project. First, ask me what I want to build." },
              ] as const : [
                { icon: "code", label: "Explore code", text: "Give me an overview of this codebase and explain how the main parts fit together." },
                { icon: "tools", label: "Find a bug", text: "Look through this codebase for a bug and explain how to fix it." },
                { icon: "list", label: "Make a plan", text: "Help me plan a change to this project. First, ask me what I want to build." },
              ] as const).map((suggestion) => (
                <button className="empty-action" key={suggestion.label} onClick={() => setDraft({ text: suggestion.text })}>
                  <Icon name={suggestion.icon} size={14} /> {suggestion.label}
                </button>
              ))}
            </div>
            <PersonaSelect
              personas={personas}
              personaId={personaId}
              onSelect={(p) => {
                setPersonaId(p);
                editSession({ personaId: p }, { type: "setPersona", personaId: p });
              }}
            />
          </div>
        ) : (
          turnGroups.map((group, gi, all) => !turnWindow.isMounted(gi) ? (
            // Not mounted yet: the same element at the height it last had (or an estimate), filled in when it comes near the viewport.
            <div className="chat-turn-group" key={gi} data-group-index={gi} data-unmounted="" style={{ height: turnWindow.heightOf(gi), boxSizing: "border-box" }} />
          ) : (
            // Pin-to-top space only on the last group when it isn't the first one.
            <div className="chat-turn-group" key={gi} data-group-index={turnWindow.windowed ? gi : undefined} ref={gi === all.length - 1 && all.length > 1 ? lastGroupRef : undefined}>
              {group.map(({ turn, index }) =>
                turn.role === "user" ? (
                  editingIndex === index ? (
                    <div className="msg user editing" key={index}>
                      <Composer
                        editing
                        initialText={turn.text}
                        initialAttachments={turn.attachments}
                        focusKey={`edit-${index}`}
                        mode={mode}
                        onMode={composerOnMode}
                        teams={teams}
                        activeTeamIds={activeTeamIds}
                        onTeams={composerOnTeams}
                        models={models}
                        modelList={displayModelList}
                        modelsStatus={modelsStatus}
                        selectedModel={selectedModel}
                        onSelectModel={composerOnSelectModel}
                        onSaveModelOptions={composerOnSaveModelOptions}
                        onResetModelOptions={composerOnResetModelOptions}
                        isRunning={isRunning}
                        onSubmit={(text, attachments) => requestEditSubmit(index, text, attachments)}
                        onCancel={() => setEditingIndex(null)}
                        onCancelEdit={() => setEditingIndex(null)}
                        submitWithCtrlEnter={uiPrefs.submitWithCtrlEnter}
                      />
                    </div>
                  ) : (
                    <RenderBoundary key={index} resetKey={turn} raw={() => turn.text}>
                      <UserMessage turn={turn} index={index} isRunning={isRunning}
                        onEdit={onUserEdit} onResend={onUserResend} onRevert={onUserRevert} onPreviewImage={onPreviewImage} />
                    </RenderBoundary>
                  )
                ) : (
                  <RenderBoundary key={index} resetKey={turn} raw={() => responseText(turn.blocks)}>
                    <AssistantMessage turn={turn} index={index} isRunning={isRunning}
                      running={isRunning && (turn === turns[turns.length - 1] || hasLiveWork(turn.blocks))}
                      phase={isRunning && turn === turns[turns.length - 1] && !status.error ? status.text : undefined}
                      onImplement={onImplement} onOpenSubagent={onOpenSubagent} approvals={approvalsByCall} taskApprovals={approvalsByTask}
                      holdOpen={turn === turns[turns.length - 1] && (background.length > 0 || runningTasks.length > 0)}
                      onFork={onForkFromTurn}
                      onRetry={group[0].turn.role === "user" ? onRetryResponse : undefined} />
                  </RenderBoundary>
                )
              )}
              {gi === all.length - 1 && !isRunning && activeId && followUps[activeId]?.question && (() => {
                const offer = followUps[activeId].question!;
                // Part of the conversation, right after the reply it follows: the question with its two answers inline.
                return (
                  <div className="follow-up-inline" role="group" aria-label="Suggested follow-up">
                    <div className="follow-up-text">{offer.text}</div>
                    <div className="follow-up-buttons">
                      {offer.options.map((option, optionIndex) => (
                        <button key={optionIndex} type="button" className={"follow-up-btn" + (optionIndex === 0 ? " primary" : "")} title={option.message}
                          onClick={() => sendNow(activeIdRef.current, option.message, undefined, selectedModel, mode)}>
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          ))
        )}
        </ModelOutputEditContext.Provider>
        </LatestComputerCall.Provider>
        </TaskActivityContext.Provider>
      </div>

      <div className="bottom-stack" style={hasProviders && !subBlock ? undefined : { display: "none" }} {...(booted ? {} : { inert: true, "aria-busy": true })} data-booting={booted ? undefined : "true"}>
        {!following && turns.length > 0 && (
          <button className="scroll-bottom-btn" title="Scroll to bottom" onClick={scrollToBottom}>
            <Icon name="chevD" size={14} />
          </button>
        )}
        {orphanApprovals.map((r) => (
          <ApprovalCard key={r.requestId} request={r} />
        ))}
        {status.error && (
          <div className="status" style={{ padding: "0 14px" }}>
            <span className="error">{status.text}</span>
          </div>
        )}
        {(pendingChanges.length > 0 || queued.length > 0 || background.length > 0 || runningTasks.length > 0) && <div className="composer-tray">
        {pendingChanges.length > 0 && (
          <div className="review-bar">
            <div className="review-head" onClick={() => setReviewOpen((open) => !open)}>
              <div className="review-title" role="button" tabIndex={0} aria-label="Changed files"
                aria-expanded={reviewOpen} aria-controls={reviewDetailsId} onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setReviewOpen((open) => !open);
                  }
                }}>
                <TextSwap text={`${pendingChanges.length} file${pendingChanges.length === 1 ? "" : "s"} changed`} />
                <span className="rv-stats">
                  {changeTotals.added > 0 && <span className="rv-add" aria-label={`${changeTotals.added} lines added`}><TextSwap text={`+${changeTotals.added}`} /></span>}
                  {changeTotals.removed > 0 && <span className="rv-del" aria-label={`${changeTotals.removed} lines removed`}><TextSwap text={`-${changeTotals.removed}`} /></span>}
                </span>
              </div>
              <div className="review-actions">
                <button className="rv-link" onClick={(event) => { event.stopPropagation(); post({ type: "rejectAllChanges" }); }}>Undo All</button>
                <button className="rv-link" onClick={(event) => { event.stopPropagation(); post({ type: "acceptAllChanges" }); }}>Keep All</button>
              </div>
            </div>
            <AnimatedDisclosure open={reviewOpen}>
            <div className="review-details" id={reviewDetailsId}>
            <div className="review-list">
              {pendingChanges.map((c) => {
                const name = c.path.split(/[\\/]/).pop() || c.path;
                return (
                  <div className="review-item" key={c.path}>
                    <button className="rv-file" title={c.path} aria-label={`Review changes to ${c.path}`} onClick={() => post({ type: "diffChange", path: c.path })}>
                      <Icon name="file" size={13} />
                      <span className="rv-name">{name}</span>
                      {!c.existedBefore && <span className="rv-tag">new</span>}
                      <span className="rv-stats">
                        {(c.added ?? 0) > 0 && <span className="rv-add">+{c.added}</span>}
                        {(c.removed ?? 0) > 0 && <span className="rv-del">-{c.removed}</span>}
                      </span>
                    </button>
                    <span className="rv-item-actions">
                      <button className="rv-icon reject" title="Undo" onClick={() => post({ type: "rejectChange", path: c.path })}>
                        <Icon name="close" size={13} />
                      </button>
                      <button className="rv-icon accept" title="Keep" onClick={() => post({ type: "acceptChange", path: c.path })}>
                        <Icon name="check" size={13} />
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
            </div>
            </AnimatedDisclosure>
          </div>
        )}
        <RunningTasks convId={activeId} jobs={background} tasks={runningTasks} output={backgroundOutput} post={post} onOpenSubagent={onOpenSubagent} />
        {queued.length > 0 && (
          <div className="queue-bar">
            {queued.map((q, i) => (
              <QueuedMessageRow key={q.id} item={q} running={isRunning} canMoveUp={queued.slice(0, i).some(item => !isQueuedSteering(item))}
                steering={isQueuedSteering(q)}
                onSteer={() => steerQueued(q)} onRun={() => runQueuedNow(i)}
                onEdit={() => editQueued(i)} onRemove={() => removeQueued(i)}
                onMoveUp={() => activeId && post({ type: "queueAction", convId: activeId, id: q.id, action: "up" })} />
            ))}
          </div>
        )}
        </div>}
        {desktopLayout && desktop && turns.length === 0 && !subBlock && hasProviders && (
          <desktop.ui.EnvPills environment={desktop.environment} onChooseFolder={desktop.onChooseFolder} onCloseFolder={desktop.onCloseFolder} onNewWorktree={onNewWorktree} />
        )}
        <MemoComposer
          focusKey={activeId ?? "new"}
          approvalPolicy={approvalPolicy}
          sessionState={sessionView}
          modelsStatus={modelsStatus}
          modelUnavailable={sessionView?.modelUnavailable}
          onSessionSetting={composerOnSessionSetting}
          persona={turns.length ? personas.find(persona => persona.id === personaId) : undefined}
          mode={mode}
          onMode={composerOnMode}
          teams={teams}
          activeTeamIds={activeTeamIds}
          onTeams={composerOnTeams}
          models={models}
          modelList={displayModelList}
          selectedModel={selectedModel}
          onSelectModel={composerOnSelectModel}
          onSaveModelOptions={composerOnSaveModelOptions}
          onResetModelOptions={composerOnResetModelOptions}
          // A run that only waits for background work is idle as far as the composer goes: Send, not Stop; a message reaches it at once.
          isRunning={isRunning && !(activeId && parkedIds.includes(activeId))}
          isFirst={turns.length === 0}
          suggestedPrompt={!isRunning && activeId ? followUps[activeId]?.suggestedPrompt ?? undefined : undefined}
          usedTokens={active.usedTokens}
          queuedCount={queued.filter(item => !isQueuedSteering(item)).length}
          onRunNextQueued={composerOnRunNextQueued}
          draft={draft}
          tabDraft={draftsRef.current.get(draftKey) ?? null}
          onTabDraft={composerOnTabDraft}
          onSubmit={composerOnSubmit}
          onCancel={composerOnCancel}
          submitWithCtrlEnter={uiPrefs.submitWithCtrlEnter}
        />
      </div>

      <ImagePreview images={imagePreview?.images ?? []} activeId={imagePreview?.activeId ?? null} onClose={() => setImagePreview(null)} />
      {revertPrompt && (
        <div className="modal-overlay" role="presentation" onClick={() => setRevertPrompt(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">Revert file changes?</div>
            <div className="modal-body">
              Resending from an earlier message will remove the messages after it. You have {pendingChanges.length} pending file change{pendingChanges.length > 1 ? "s" : ""} — revert them too?
            </div>
            <div className="modal-actions">
              <button className="btn-ghost" onClick={() => setRevertPrompt(null)}>Cancel</button>
              <button className="btn-ghost" disabled={isRunning} onClick={() => (revertPrompt.restore ? restoreMessage : commitEdit)(revertPrompt.index, revertPrompt.text, revertPrompt.attachments, false)}>Don't revert</button>
              <button className="btn-primary" disabled={isRunning} onClick={() => (revertPrompt.restore ? restoreMessage : commitEdit)(revertPrompt.index, revertPrompt.text, revertPrompt.attachments, true)}>Revert</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (!desktopLayout || !desktop) return chat;
  return (
    <desktop.ui.Layout
      environment={desktop.environment}
      conversations={conversations}
      activeId={activeId}
      runningIds={runningIds}
      attention={attention}
      folders={folders}
      currentFolderId={currentFolderId}
      folderSwitching={folderSwitching}
      title={subagentTitle ?? activeTitle}
      subagent={layoutSubagent}
      titleMenu={moreMenu}
      session={desktopSession}
      onNew={layoutOnNew}
      onSelect={layoutOnSelect}
      onSearch={layoutOnSearch}
      onSettings={layoutOnSettings}
      onCustomize={layoutOnCustomize}
      onFork={layoutOnFork}
      onPin={layoutOnPin}
      onRename={layoutOnRename}
      renameTick={renameTick}
      groupOrder={groupOrder}
      onReorderPinned={layoutOnReorderPinned}
      onSetGroupOrder={layoutOnSetGroupOrder}
      onArchive={layoutOnArchive}
      onDelete={layoutOnDelete}
      onExport={layoutOnExport}
      sessionMenu={sessionMenu}
      onChooseFolder={desktop.onChooseFolder}
      onCloseFolder={desktop.onCloseFolder}
      banner={desktop.banner}
      onNewInFolder={layoutOnNewInFolder}
      onFolderAction={layoutOnFolderAction}
      onNewWorktree={onNewWorktree}
      chat={chat}
    />
  );
}
