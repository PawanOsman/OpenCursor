/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one protocol for questions the desktop host asks through vscode.window.show*: input boxes, pick lists,
// confirmations and the read-only text viewer. The desktop app never opens an OS box or an extra window for them:
// they are in-window dialogs in the main window, or inside the Settings dialog while it is open. Pure types and
// helpers (no React/Electron/Node), shared by the main process, the main window and the settings page.

export type HostQuestion =
  | { kind: "input"; title?: string; prompt?: string; value?: string; placeholder?: string; password?: boolean; error?: string }
  | { kind: "pick"; title?: string; placeholder?: string; many?: boolean; items: { label: string; description?: string; detail?: string }[] }
  | { kind: "confirm"; level: "info" | "warning" | "error"; message: string; detail?: string; buttons: string[] }
  /**
   * A read-only text viewer (a file, a diff, command output). `line`..`endLine` (0-based, inclusive) is the range to reveal and
   * highlight. A text too long to send is cut around `line` by sanitizeQuestion: `firstLine` is then the 0-based number of the first
   * line kept and `totalLines` the length of the whole text. Answered with undefined when closed.
   */
  | { kind: "view"; title: string; text: string; line?: number; endLine?: number; truncated?: boolean; firstLine?: number; totalLines?: number;
      /** Absolute path of the file shown, so the viewer can offer Open, Show in folder and Download for it. */
      path?: string;
      /** Image, video, audio or PDF content to display instead of text. */
      media?: { mime: string; dataUrl: string };
      /** A file that is not text and has no preview. `size` is its byte length. */
      binary?: boolean; size?: number };

/** The reply: typed text, chosen item indexes, the pressed button, or undefined when dismissed. */
export type HostAnswer = string | number[] | undefined;
/** What travels to the renderer: a question with the id its answer must carry. */
export type HostQuestionMessage = HostQuestion & { id: string; /** Shown before everything already waiting (the quit confirmation). */ priority?: boolean };

export const HOST_PROMPT_LIMITS = {
  text: 4000,
  /** Longest confirmation detail: it can list every command of a hook the user is asked to allow, so it is cut far later than titles. */
  detail: 40000,
  items: 500,
  buttons: 6,
  /** Largest viewer text (characters); longer text is cut and flagged as truncated. */
  viewChars: 1_000_000,
  /** Questions waiting for the main window at once; more are answered with "dismissed" (a priority question is exempt). */
  pending: 24,
  /** Text viewers waiting at once: each can hold viewChars characters. */
  views: 3,
} as const;

const clip = (value: unknown): string | undefined => typeof value === "string" ? value.slice(0, HOST_PROMPT_LIMITS.text) : undefined;

const DESTRUCTIVE = /^(delete|remove|reset|clear|discard|uninstall|stop)\b/i;
/** A button label that destroys or stops something: drawn as a danger button and never focused by default. */
export const isDestructiveLabel = (label: string): boolean => DESTRUCTIVE.test(label);
/** Dialog title for a confirmation. */
export const confirmTitle = (level: "info" | "warning" | "error"): string => level === "error" ? "Something went wrong" : level === "warning" ? "Please confirm" : "OpenCursor";
/**
 * The button that starts out focused in a confirmation: the one choice when it is harmless; otherwise Cancel (-1), so one stray
 * Enter never picks a destructive or persistent choice ("Delete", "Always allow", "Never"). With no buttons, the OK button (0).
 */
export function confirmDefaultIndex(buttons: readonly string[]): number {
  if (buttons.length === 0) return 0;
  return buttons.length === 1 && !isDestructiveLabel(buttons[0]) ? 0 : -1;
}

/** Keeps the part of a long text around a line: whole lines only, about `max` characters, with the 0-based number of the first kept line. */
export function windowText(text: string, line: number, max: number): { text: string; firstLine: number; totalLines: number } {
  const total = text.split("\n").length;
  if (text.length <= max) return { text, firstLine: 0, totalLines: total };
  let offset = 0;
  for (let index = 0; index < line; index += 1) { const next = text.indexOf("\n", offset); if (next < 0) break; offset = next + 1; }
  let start = Math.max(0, offset - Math.floor(max / 2));
  if (start > 0) { const next = text.indexOf("\n", start); start = next < 0 || next + 1 > offset ? offset : next + 1; }
  let end = Math.min(text.length, start + max);
  if (end < text.length) { const cut = text.lastIndexOf("\n", end - 1); if (cut > start) end = cut; }
  let firstLine = 0;
  for (let at = text.indexOf("\n"); at >= 0 && at < start; at = text.indexOf("\n", at + 1)) firstLine += 1;
  return { text: text.slice(start, end), firstLine, totalLines: total };
}

/** Bounds every string and list of a question. Never throws on odd input. */
export function sanitizeQuestion(request: HostQuestion): HostQuestion {
  if (request.kind === "input") return { ...request, title: clip(request.title), prompt: clip(request.prompt), value: clip(request.value), placeholder: clip(request.placeholder), error: clip(request.error), password: !!request.password };
  if (request.kind === "confirm") {
    // Duplicate labels would make the answer ambiguous.
    const buttons = [...new Set(request.buttons.map(button => clip(button) ?? ""))].slice(0, HOST_PROMPT_LIMITS.buttons);
    return { ...request, message: clip(request.message) ?? "", detail: typeof request.detail === "string" ? request.detail.slice(0, HOST_PROMPT_LIMITS.detail) : undefined, buttons };
  }
  if (request.kind === "view") {
    const text = typeof request.text === "string" ? request.text : "";
    const cut = text.length > HOST_PROMPT_LIMITS.viewChars;
    const line = Number.isFinite(request.line) ? Math.max(0, Math.floor(request.line as number)) : undefined;
    const endLine = line !== undefined && Number.isFinite(request.endLine) ? Math.max(line, Math.floor(request.endLine as number)) : undefined;
    // A long text is cut around the requested line (not at its start), so the line the caller asked for is the one shown.
    const kept = cut ? windowText(text, line ?? 0, HOST_PROMPT_LIMITS.viewChars) : undefined;
    const media = request.media && typeof request.media.mime === "string" && typeof request.media.dataUrl === "string" && request.media.dataUrl.startsWith("data:" + request.media.mime + ";base64,")
      ? { mime: request.media.mime.slice(0, 100), dataUrl: request.media.dataUrl } : undefined;
    return { kind: "view", title: clip(request.title) ?? "", text: kept ? kept.text : text, truncated: cut || !!request.truncated, line, endLine,
      ...(typeof request.path === "string" && request.path ? { path: request.path.slice(0, 4096) } : {}),
      ...(media ? { media } : {}),
      ...(request.binary ? { binary: true } : {}),
      ...(Number.isFinite(request.size) ? { size: Math.max(0, Math.floor(request.size as number)) } : {}),
      ...(kept ? { firstLine: kept.firstLine, totalLines: kept.totalLines } : {}) };
  }
  return { ...request, many: !!request.many, title: clip(request.title), placeholder: clip(request.placeholder),
    items: request.items.slice(0, HOST_PROMPT_LIMITS.items).map(item => ({ label: clip(item.label) ?? "", description: clip(item.description), detail: clip(item.detail) })) };
}

/** Keeps a reply only if it is a valid answer to the question that was asked. */
export function checkAnswer(request: HostQuestion, value: unknown): HostAnswer {
  if (request.kind === "view") return undefined;
  if (request.kind === "input") return typeof value === "string" ? value.slice(0, HOST_PROMPT_LIMITS.text) : undefined;
  if (request.kind === "confirm") return typeof value === "string" && request.buttons.includes(value) ? value : undefined;
  if (!Array.isArray(value)) return undefined;
  const picked = value.filter((index): index is number => Number.isInteger(index) && index >= 0 && index < request.items.length);
  return picked.length && (request.many || picked.length === 1) ? [...new Set(picked)] : undefined;
}

/** A message from main that really is a question (the renderer re-checks it: the channel is trusted, the shape is not). */
export function parseQuestionMessage(value: unknown): HostQuestionMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as { id?: unknown; kind?: unknown };
  if (typeof message.id !== "string" || message.id.length > 64) return undefined;
  if (message.kind !== "input" && message.kind !== "pick" && message.kind !== "confirm" && message.kind !== "view") return undefined;
  const question = value as HostQuestionMessage;
  if (question.kind === "pick" && !Array.isArray(question.items)) return undefined;
  if (question.kind === "confirm" && (!Array.isArray(question.buttons) || typeof question.message !== "string")) return undefined;
  if (question.kind === "view" && typeof question.text !== "string") return undefined;
  return question;
}
