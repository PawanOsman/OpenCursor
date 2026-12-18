/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Conversation data shared with the panes. <DesktopLayout> provides it; panes
// read it with useDesktopSession().
import * as React from "react";
import type { MentionItem } from "../types";
import type { DesktopSessionData } from "./types";

const noop = () => {};
export const DesktopSessionContext = React.createContext<DesktopSessionData>({
  conversationId: undefined, root: undefined, running: false, turns: [], pendingChanges: [], usedTokens: 0, contextTotal: 0,
  actions: { reviewChange: noop, keepChange: noop, undoChange: noop, keepAll: noop, undoAll: noop, stopTask: noop, openSubagent: noop },
});

export function useDesktopSession(): DesktopSessionData {
  return React.useContext(DesktopSessionContext);
}

/**
 * The parts of the session that do not change while a reply streams (everything but the transcript and the token
 * counts). A pane that reads only these does not render again on every streamed frame.
 */
export type DesktopSessionSettled = Omit<DesktopSessionData, "turns" | "usedTokens" | "contextTotal">;

/** Provided by <DesktopLayout> next to DesktopSessionContext; null where only the full context is provided (tests, embedders). */
export const DesktopSessionSettledContext = React.createContext<DesktopSessionSettled | null>(null);
const NoSession = React.createContext<DesktopSessionData>(undefined as unknown as DesktopSessionData);

/** The same object until one of its fields changes. */
export function useSettledSession(session: DesktopSessionData): DesktopSessionSettled {
  const { conversationId, root, running, pendingChanges, background, liveJobs, actions } = session;
  return React.useMemo(() => ({ conversationId, root, running, pendingChanges, background, liveJobs, actions }),
    [conversationId, root, running, pendingChanges, background, liveJobs, actions]);
}

/** For panes that need neither the transcript nor the token counts. Falls back to the full session where no settled one is provided. */
export function useDesktopSessionSettled(): DesktopSessionSettled {
  const settled = React.useContext(DesktopSessionSettledContext);
  // Subscribing to the full context would bring back the per-frame renders, so it is only read when it is the only source.
  const full = React.useContext(settled ? NoSession : DesktopSessionContext);
  return settled ?? full;
}

/**
 * Inserts an @-mention pill (file, folder, link) at the composer caret. The
 * composer listens for the same window message the host sends, so no new
 * channel is involved.
 */
export function insertComposerMention(mention: MentionItem): void {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "insertMention", mention } }));
}

/** Inserts plain text (a selected page element, terminal output...) at the composer caret. */
export function insertComposerText(text: string): void {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "insertText", text } }));
}

/** Adds image attachments to the composer (the browser annotate tools hand over the annotated screenshot). */
export function insertComposerAttachments(attachments: { id: string; name: string; mime: string; data: string; kind: "image" | "text" }[]): void {
  window.dispatchEvent(new MessageEvent("message", { data: { type: "attachmentsPicked", attachments } }));
}
