/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Export formats of a conversation: the raw JSON (default) and a readable Markdown transcript.
import type { Conversation } from "../stores/conversationStore";

export type ExportFormat = "json" | "markdown";

export const parseExportFormat = (value: unknown): ExportFormat => value === "markdown" ? "markdown" : "json";

export const exportExtension = (format: ExportFormat) => format === "markdown" ? "md" : "json";

const fence = (text: string) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const marks = "`".repeat(longest + 1);
  return `${marks}\n${text}\n${marks}`;
};
const clip = (text: string, max = 4000) => text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} more characters)` : text;

/** A readable transcript: user messages as quotes, assistant text inline, tool calls as short fenced results. */
export function conversationToMarkdown(conv: Pick<Conversation, "title" | "createdAt" | "turns">): string {
  const lines: string[] = [`# ${(conv.title || "Conversation").replace(/s+/g, " ").trim()}`, ""];
  if (conv.createdAt) lines.push(`_Started ${new Date(conv.createdAt).toISOString()}_`, "");
  for (const turn of conv.turns ?? []) {
    if (turn.role === "user") {
      lines.push("## User", "", turn.text.trim(), "");
      continue;
    }
    lines.push("## Assistant", "");
    for (const block of turn.blocks) {
      if (block.kind === "text") lines.push(block.text.trim(), "");
      else if (block.kind === "thinking") lines.push("<details><summary>Thinking</summary>", "", block.text.trim(), "", "</details>", "");
      else if (block.kind === "tool") {
        lines.push(`**Tool: ${block.name}** (${block.status})`, "");
        let input = "";
        try { input = JSON.stringify(block.input, null, 2) ?? ""; } catch { input = String(block.input); }
        if (input && input !== "{}") lines.push(fence(clip(input, 1500)), "");
        if (block.result) lines.push(fence(clip(block.result)), "");
      } else if (block.kind === "error") lines.push(`> Error: ${block.message}`, "");
      else lines.push(`[${String((block as { kind?: string }).kind ?? "content")} omitted]`, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** File contents for the chosen format. */
export function serializeConversation(conv: Conversation, format: ExportFormat): string {
  return format === "markdown" ? conversationToMarkdown(conv) : JSON.stringify(conv, null, 2);
}
