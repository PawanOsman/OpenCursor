/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Frames between the web bridge (browser) and the main process. JSON text frames only.
//   browser -> app: { t: "call", id, ch, args } (request/response) | { t: "send", ch, args } (fire and forget)
//   app -> browser: { t: "result", id, ok, value | error } | { t: "event", ch, args }

/** Large enough for pasted images in a chat message; anything bigger is refused by the socket. */
export const WS_MAX_BYTES = 48 * 1024 * 1024;

export type ClientFrame =
  | { t: "call"; id: number; ch: string; args: unknown[] }
  | { t: "send"; ch: string; args: unknown[] };

export type ServerFrame =
  | { t: "result"; id: number; ok: true; value: unknown }
  | { t: "result"; id: number; ok: false; error: string }
  | { t: "event"; ch: string; args: unknown[] };

/** The renderer only ever uses the desktop:* and webview:* channels. */
const CHANNEL = /^(desktop|webview):[a-z][A-Za-z0-9:-]{0,62}$/;

export function parseClientFrame(text: string): ClientFrame | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const frame = value as { t?: unknown; id?: unknown; ch?: unknown; args?: unknown };
  if (typeof frame.ch !== "string" || !CHANNEL.test(frame.ch)) return undefined;
  if (!Array.isArray(frame.args) || frame.args.length > 8) return undefined;
  if (frame.t === "send") return { t: "send", ch: frame.ch, args: frame.args };
  if (frame.t === "call" && Number.isSafeInteger(frame.id) && (frame.id as number) >= 0) return { t: "call", id: frame.id as number, ch: frame.ch, args: frame.args };
  return undefined;
}

export function parseServerFrame(text: string): ServerFrame | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const frame = value as Record<string, unknown>;
  if (frame.t === "event" && typeof frame.ch === "string" && Array.isArray(frame.args)) return frame as ServerFrame;
  if (frame.t === "result" && typeof frame.id === "number" && typeof frame.ok === "boolean") return frame as ServerFrame;
  return undefined;
}
