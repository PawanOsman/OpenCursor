/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// What closing the app does while agents are running. The question is asked in the main window (never an OS box).

export const QUIT_PROMPT = {
  message: "Stop active agents and close?",
  detail: "Commands already completed cannot be undone automatically.",
  buttons: ["Stop and close"],
  /** How long the window gets to prove it can still run scripts before the question is skipped. */
  responseMs: 1500,
} as const;

export interface QuitInput {
  hadActiveRuns: boolean;
  /** The chat window is mounted and answered a probe within QUIT_PROMPT.responseMs. */
  responsive: boolean;
  /** The pressed button, or undefined when Cancel/Esc/backdrop closed the question (or it could not be shown). */
  answer: string | undefined;
  /** The previous close attempt found the window unresponsive and kept the app open. */
  previouslyUnresponsive: boolean;
}
export interface QuitDecision {
  close: boolean;
  /** Carry into the next attempt. */
  rememberUnresponsive: boolean;
}

/**
 * - No running agents: close.
 * - Window responsive: close only on an explicit "Stop and close"; anything else (Cancel, Esc) keeps the app running.
 * - Window unresponsive (still loading, crashed, hung): the question cannot be shown. The first attempt keeps the app open
 *   (running agents are never stopped without the user seeing a question); asking to close again means the window is stuck,
 *   so the second attempt closes, otherwise a hung window could never be closed.
 */
export function decideQuit(input: QuitInput): QuitDecision {
  if (!input.hadActiveRuns) return { close: true, rememberUnresponsive: false };
  if (input.responsive) return { close: input.answer === QUIT_PROMPT.buttons[0], rememberUnresponsive: false };
  return input.previouslyUnresponsive ? { close: true, rememberUnresponsive: false } : { close: false, rememberUnresponsive: true };
}

export interface ConfirmQuitDeps {
  /** The window's prompt host has mounted. */
  isReady(): boolean;
  /** Resolves true when the window still runs scripts within the timeout. */
  responds(timeoutMs: number): Promise<boolean>;
  /** Asks the question in the window (as a priority question). Must resolve undefined when `signal` aborts. */
  ask(signal: AbortSignal): Promise<unknown>;
  /** Calls `onGone` if the window crashes, hangs or is destroyed while waiting; returns the unsubscribe function. */
  watch(onGone: () => void): () => void;
  previouslyUnresponsive: boolean;
}

/**
 * Asks the quit question and turns the outcome into a decision. If the window dies while the question is up (renderer crash,
 * hang, destroyed window) the question is withdrawn and counts as "unresponsive", so the app is never left waiting on an answer
 * that cannot come: the next close attempt closes it (see decideQuit).
 */
export async function confirmQuit(deps: ConfirmQuitDeps): Promise<QuitDecision> {
  const abort = new AbortController();
  let gone = false;
  const stop = deps.watch(() => { gone = true; abort.abort(); });
  try {
    const responsive = deps.isReady() && await deps.responds(QUIT_PROMPT.responseMs) && !gone;
    const answer = responsive ? await deps.ask(abort.signal) : undefined;
    return decideQuit({ hadActiveRuns: true, responsive: responsive && !gone, answer: typeof answer === "string" ? answer : undefined, previouslyUnresponsive: deps.previouslyUnresponsive });
  } finally { stop(); }
}
