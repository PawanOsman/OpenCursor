/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Main-process side of the main window's prompt host: questions (input, pick, confirm, text viewer) are sent to the
// chat window over desktop:prompt and answered over desktop:prompt:result. Nothing here creates a window or an OS box.
// Electron-free so it can be tested. The renderer half is packages/ui/src/sidebar/desktop/shell/HostPromptHost.tsx.

import { HOST_PROMPT_LIMITS, checkAnswer, sanitizeQuestion, type HostAnswer, type HostQuestion } from "@opencursor/ui/shared/hostPrompt";

export const PROMPT_CHANNELS = {
  /** main -> window: a question ({ id, ...question }). */
  question: "desktop:prompt",
  /** main -> window: forget one question (or all, without an id). */
  cancel: "desktop:prompt:cancel",
  /** window -> main: the answer ({ id, value }). */
  result: "desktop:prompt:result",
  /** window -> main: the prompt host mounted; resend everything still waiting. */
  ready: "desktop:prompt:ready",
} as const;

export interface PromptHostOptions {
  send(channel: string, payload: unknown): void;
  /** False once there is no window to ask (closed, destroyed). */
  available(): boolean;
}
export interface PromptOptions { priority?: boolean; signal?: AbortSignal; /** Always ask in the main window: the Settings page must not be able to answer its own security question. */ mainWindow?: boolean }
export interface PromptHost {
  /** True while a window exists that can show the question (it may still be loading: the question waits). */
  canPrompt(): boolean;
  /** True once the window's prompt host has mounted. */
  isReady(): boolean;
  /**
   * Asks the window. Resolves undefined when dismissed, refused (no window, queue full) or aborted. A `priority` question is shown
   * before everything already waiting and is exempt from the queue cap; aborting `signal` withdraws the question.
   */
  prompt(request: HostQuestion, options?: PromptOptions): Promise<HostAnswer>;
  /** The window's prompt host mounted (or remounted after a reload): it lost its queue, so resend what is pending. */
  ready(): void;
  /**
   * An answer from the window. Unknown ids and answers that do not fit the question are treated as a dismissal. `remote`: the answer came
   * from a signed-in browser, not the desktop window; a question asked with `mainWindow` (a program launch or trust decision the Settings
   * page may not answer for itself) is then dismissed instead of answered, the same rule the Settings dialog applies to its own prompts.
   */
  receive(id: unknown, value: unknown, remote?: boolean): void;
  /** Dismisses one question, or all of them. */
  cancel(id?: string): void;
  /** The window is reloading: its prompt host is gone until it announces itself again. Questions stay queued. */
  reset(): void;
  pendingCount(): number;
}

export function createPromptHost(options: PromptHostOptions): PromptHost {
  let counter = 0;
  let isReady = false;
  const pending = new Map<string, { question: HostQuestion; priority: boolean; secure: boolean; resolve(answer: HostAnswer): void }>();
  const post = (id: string, question: HostQuestion, priority: boolean) => { try { options.send(PROMPT_CHANNELS.question, { id, ...question, ...(priority ? { priority: true } : {}) }); } catch (error) { console.error("Could not send a prompt to the window", error); } };
  const api: PromptHost = {
    canPrompt: () => options.available(),
    isReady: () => isReady && options.available(),
    prompt(request, promptOptions = {}) {
      const priority = promptOptions.priority === true;
      if (!options.available() || promptOptions.signal?.aborted) return Promise.resolve(undefined);
      if (!priority && pending.size >= HOST_PROMPT_LIMITS.pending) return Promise.resolve(undefined);
      // Each viewer can hold a million characters: only a few wait at once.
      if (request.kind === "view" && [...pending.values()].filter(item => item.question.kind === "view").length >= HOST_PROMPT_LIMITS.views) return Promise.resolve(undefined);
      const id = `m${++counter}`;
      const question = sanitizeQuestion(request);
      return new Promise<HostAnswer>(resolve => {
        pending.set(id, { question, priority, secure: promptOptions.mainWindow === true, resolve });
        promptOptions.signal?.addEventListener("abort", () => api.cancel(id), { once: true });
        if (isReady) post(id, question, priority);
      });
    },
    ready() {
      isReady = true;
      for (const [id, item] of pending) post(id, item.question, item.priority);
    },
    receive(id, value, remote = false) {
      const waiting = typeof id === "string" ? pending.get(id) : undefined;
      if (!waiting || typeof id !== "string") return;
      pending.delete(id);
      if (remote && waiting.secure) { console.warn("Dismissed a security prompt answered from a remote browser"); waiting.resolve(undefined); return; }
      waiting.resolve(checkAnswer(waiting.question, value));
    },
    cancel(id) {
      const ids = id === undefined ? [...pending.keys()] : [id];
      for (const key of ids) {
        const waiting = pending.get(key);
        if (!waiting) continue;
        pending.delete(key);
        waiting.resolve(undefined);
        try { options.send(PROMPT_CHANNELS.cancel, { id: key }); } catch { /* the window is gone */ }
      }
    },
    reset() { isReady = false; },
    pendingCount: () => pending.size,
  };
  return api;
}

/**
 * Where a question goes: the viewer always opens in the main window, and so does anything the Settings page did not cause (a
 * question raised by the chat or an agent while Settings is open is shown above it, not hidden inside it). A question the Settings
 * page caused goes to the Settings dialog while it is open. There is no native fallback: without a window the answer is "dismissed".
 */
export function routePrompts(settings: { canPrompt(): boolean; prompt(request: never): Promise<HostAnswer>; causedBySettings?(): boolean }, main: PromptHost): { canPrompt(): boolean; prompt(request: HostQuestion, options?: PromptOptions): Promise<HostAnswer> } {
  const inSettings = (request: HostQuestion, forced?: boolean) => !forced && request.kind !== "view" && settings.canPrompt() && (settings.causedBySettings ? settings.causedBySettings() : true);
  return {
    canPrompt: () => main.canPrompt() || settings.canPrompt(),
    prompt: (request, promptOptions) => inSettings(request, promptOptions?.mainWindow) ? settings.prompt(request as never) : main.canPrompt() ? main.prompt(request, promptOptions) : Promise.resolve(undefined),
  };
}
