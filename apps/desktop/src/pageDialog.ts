/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// JavaScript dialogs raised by pages in the browser pane (alert, confirm, prompt). Chromium would show them in a native OS message
// box; the pane intercepts them over the DevTools protocol and asks in the main window instead. Electron-free so it can be tested.
import type { HostAnswer, HostQuestion } from "@opencursor/ui/shared/hostPrompt";

/** The fields of Page.javascriptDialogOpening that matter here. */
export interface PageDialogEvent { type?: unknown; message?: unknown; url?: unknown; defaultPrompt?: unknown }
export interface PageDialogReply { accept: boolean; promptText?: string }

const text = (value: unknown, max: number): string => typeof value === "string" ? value.slice(0, max) : "";
const MESSAGE_CHARS = 2000;

function originOf(url: unknown): string {
  try { const parsed = new URL(text(url, 2048)); return parsed.host || parsed.protocol; } catch { return "This page"; }
}

/** The in-window question for a page dialog, or undefined for one that is answered without asking (beforeunload). */
export function questionForPageDialog(event: PageDialogEvent): HostQuestion | undefined {
  const message = text(event.message, MESSAGE_CHARS);
  const origin = originOf(event.url);
  switch (event.type) {
    case "alert": return { kind: "confirm", level: "info", message: `${origin} says:\n${message}`, buttons: [] };
    case "confirm": return { kind: "confirm", level: "warning", message: `${origin} says:\n${message}`, buttons: ["OK"] };
    case "prompt": return { kind: "input", title: `${origin} says`, prompt: message, value: text(event.defaultPrompt, 4000) };
    default: return undefined;
  }
}

/** What to tell Chromium once the user answered (undefined = dismissed, or nobody could be asked). */
export function replyForPageDialog(event: PageDialogEvent, answer: HostAnswer): PageDialogReply {
  switch (event.type) {
    case "alert": return { accept: true };
    case "confirm": return { accept: answer === "OK" };
    case "prompt": return typeof answer === "string" ? { accept: true, promptText: answer } : { accept: false };
    // A page that asks to block leaving is not allowed to: the pane never shows "Leave site?" boxes.
    case "beforeunload": return { accept: true };
    default: return { accept: false };
  }
}
