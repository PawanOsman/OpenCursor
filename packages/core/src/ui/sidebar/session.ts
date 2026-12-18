/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { Turn } from "../../shared/turns";
import type { ApprovalActionType } from "../../agent/approvalPolicy";
import type { Step } from "../../agent/types";
import type { ContextState } from "../../agent/contextState";

/** An in-chat approval request awaiting the user's decision. */
export interface PendingApproval {
  requestId: string;
  convId: string;
  /** Tool call this approval belongs to (renders the prompt on that tool card). */
  callId?: string;
  toolName: string;
  actionType: ApprovalActionType;
  subject: string;
  detail: string;
  /** Suggested allow/deny pattern (command prefix or path glob). */
  suggestion?: string;
  /** Computer-use consent card (not a tool approval): approve = once, approve + addPattern "allow" + pattern = always for the app, reject = deny. */
  consent?: { kind: "session" | "app" | "action"; app: string; title: string };
  input: any;
}

/** State for one independent agent run, keyed by conversation id. */
export interface RunSession {
  /** The run has ended and saved its transcript: `turns` and `history` are empty and must not be saved again. */
  released?: boolean;
  /** Resolves only after the run and its cleanup have finished. */
  done: Promise<void>;
  resolveDone: () => void;
  settled?: boolean;
  abort: AbortController;
  subagentAborts: Map<string, () => void>;
  pendingQuestions: Map<string, (answers: Record<string, string[]>) => void>;
  /** In-chat approval requests keyed by requestId. */
  pendingApprovals: Map<string, { info: PendingApproval; resolve: (ok: boolean) => void }>;
  /** Authoritative live UI turns, owned by the host so the run survives any webview churn. */
  turns: Turn[];
  /** Live model transcript and checkpoint, saved alongside the rendered turns. */
  history: Step[];
  contextState: ContextState;
  /** Events for the live run that are not user guidance (a background command exited, another conversation wrote). */
  inbox: import("../../agent/loopTypes").RunNotification[];
  /** Wake a run that is parked on background work. */
  wakers: Set<() => void>;
  /** The run has answered and is only waiting for background work: the user can keep writing. */
  parked?: boolean;
  /** Pending throttled persist timer. */
  persistTimer?: NodeJS.Timeout;
  /** Current delay between streaming saves (grows with the cost of a save). */
  persistDelay?: number;
}
