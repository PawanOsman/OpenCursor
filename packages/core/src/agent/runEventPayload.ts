/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/**
 * Run events are evidence (what was asked, approved, finished and how big it was). The data itself lives in the conversation
 * history, so an event carries identifiers, status and sizes, never the payload: a tool result's output, diff and images used to
 * be copied into the run journal and the saved transcript for every call.
 */

const FIELD_CHARS = 200;

function brief(value: unknown, depth: number): unknown {
  if (typeof value === "string") return value.length > FIELD_CHARS ? `${value.slice(0, FIELD_CHARS)}… (${value.length} chars)` : value;
  if (value === null || typeof value !== "object") return value;
  if (depth <= 0) return Array.isArray(value) ? `[${value.length} items]` : "{…}";
  if (Array.isArray(value)) return value.length > 8 ? [...value.slice(0, 8).map((item) => brief(item, depth - 1)), `… (${value.length} items)`] : value.map((item) => brief(item, depth - 1));
  const entries = Object.entries(value as Record<string, unknown>);
  return Object.fromEntries(entries.slice(0, 16).map(([key, item]) => [key, brief(item, depth - 1)]));
}

/** Tool arguments for the journal: short fields stay readable (paths, commands, queries), large ones show only their size. */
export function briefToolInput(input: unknown): unknown {
  return brief(input, 3);
}

export interface ToolResultLike {
  status: string;
  output?: string;
  diff?: string;
  startLine?: number;
  endLine?: number;
  outcome?: { status?: string } | null;
  image?: { base64?: string } | null;
  shots?: readonly unknown[] | null;
}

/** The data of a tool-result run event: no output, diff, image or screenshot bytes. */
export function toolResultEventData(callId: string, name: string, result: ToolResultLike | undefined): Record<string, unknown> {
  return {
    callId, name,
    status: result?.status,
    ...(result?.outcome?.status ? { outcome: result.outcome.status } : {}),
    outputChars: result?.output?.length ?? 0,
    ...(result?.diff ? { diffChars: result.diff.length } : {}),
    ...(result?.startLine !== undefined ? { startLine: result.startLine } : {}),
    ...(result?.endLine !== undefined ? { endLine: result.endLine } : {}),
    ...(result?.image ? { imageChars: result.image.base64?.length ?? 0 } : {}),
    ...(result?.shots?.length ? { shots: result.shots.length } : {}),
  };
}
