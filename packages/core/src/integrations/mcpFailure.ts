/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Pure classification of MCP connection failures into something a person can act on. */

import type { McpFailure, McpFailureKind } from "./extensibilityContracts";

export interface McpFailureContext {
  config?: { transport?: string; command?: string; url?: string; headers?: Record<string, string>; oauth?: unknown };
  stderrTail?: string;
  /** Last test phase when the failure happened ("initialize", "tools", ...). */
  phase?: string;
  exitCode?: number | null;
  /** Non-JSON stdout lines seen from a stdio server (a banner breaks the protocol). */
  stdoutNoise?: string[];
  /** A token was available/sent (OAuth) when a 401 came back. */
  hadToken?: boolean;
  cancelled?: boolean;
  timeoutMs?: number;
}

const text = (value: unknown): string => {
  if (value instanceof Error) return `${value.message}${(value as { cause?: unknown }).cause ? ` ${text((value as { cause?: unknown }).cause)}` : ""}`;
  return typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
};
const codeOf = (error: unknown): string | number | undefined => {
  const direct = (error as { code?: unknown } | undefined)?.code;
  if (typeof direct === "string" || typeof direct === "number") return direct;
  const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return typeof cause === "string" || typeof cause === "number" ? cause : undefined;
};

const make = (kind: McpFailureKind, title: string, hint: string, detail?: string): McpFailure => ({ kind, title, hint, ...(detail ? { detail: detail.slice(0, 4000) } : {}) });
const lastLines = (value: string | undefined, count = 6) => (value ?? "").trim().split(/\r?\n/).filter(Boolean).slice(-count).join("\n");

export function classifyMcpFailure(error: unknown, context: McpFailureContext = {}): McpFailure {
  const message = text(error);
  const stderr = context.stderrTail ?? "";
  const haystack = `${message}\n${stderr}`;
  const code = codeOf(error);
  const name = (error as { name?: string } | undefined)?.name ?? "";
  const detail = [message, lastLines(stderr)].filter(Boolean).join("\n\n");
  const stdio = context.config?.transport === "stdio" || (!context.config?.transport && !!context.config?.command);

  if (context.cancelled || name === "AbortError" || /\bcancel(?:l)?ed\b/i.test(message)) return make("cancelled", "Cancelled", "The test was stopped before it finished.");
  if (/requires a (?:command|server URL)|requires an http|credentials are not supported|not a valid (?:name|command|URL)/i.test(message) || name === "McpConfigError") {
    return make("invalid-config", "The server definition is not valid", message || "Check the highlighted fields.", detail);
  }
  if (code === "ENOENT" || /ENOENT|is not recognized as an internal or external command|command not found|not found (?:in|on) PATH|cannot find the (?:path|file)/i.test(haystack) && stdio) {
    return make("command-not-found", `Command not found${context.config?.command ? `: ${context.config.command}` : ""}`,
      "Install it, use the full path, or on Windows try `npx.cmd`. Make sure the program is on the PATH that OpenCursor was started with.", detail);
  }
  if (code === "EACCES" || code === "EPERM" || /EACCES|EPERM|permission denied|access is denied/i.test(haystack)) {
    return make("permission-denied", "Permission denied", "The command or working directory is not accessible. Check the file permissions or choose another location.", detail);
  }
  if (/timeout|timed out|Request timed out/i.test(message) || code === -32001) {
    const seconds = context.timeoutMs ? ` after ${Math.round(context.timeoutMs / 1000)} s` : "";
    if (context.stdoutNoise?.length) {
      return make("protocol", "The server printed non-protocol text on stdout", "stdout must contain only MCP messages. Send logs to stderr (or pass a quiet flag).", `${context.stdoutNoise.slice(0, 3).join("\n")}\n\n${detail}`);
    }
    return make("timeout", `Timed out${context.phase ? ` during ${context.phase}` : ""}${seconds}`,
      "The server did not answer in time. Raise the timeout if it is slow to start (first run of npx downloads packages), or check the log for errors.", detail);
  }
  if (context.exitCode !== undefined && context.exitCode !== null || /exited \(code/i.test(message) || /MCP server closed|connection closed/i.test(message) && stdio) {
    const exit = context.exitCode ?? message.match(/code (-?\d+)/)?.[1];
    return make("process-exited", `The process exited${exit !== undefined ? ` (code ${exit})` : ""} before finishing the handshake`,
      "Read the log below: the last stderr lines usually explain why (missing dependency, bad arguments, missing environment variable).", detail);
  }
  const status = typeof code === "number" && code >= 400 && code < 600 ? code : Number(message.match(/\b(?:HTTP|status|code)\D{0,6}(40[0-9]|415|5\d\d)\b/i)?.[1] ?? NaN);
  if (name === "UnauthorizedError" || status === 401 || /\b401\b|unauthori[sz]ed|authorization required/i.test(message)) {
    const sent = !!context.hadToken || !!Object.keys(context.config?.headers ?? {}).some((header) => header.toLowerCase() === "authorization");
    return sent
      ? make("auth-failed", "Authentication failed", "The server rejected the credentials. Check the token or header value, its scope and whether it expired.", detail)
      : make("auth-required", "Authentication required", context.config?.oauth ? "Save the server, use Sign in on its card, then test again." : "Add a bearer token or the headers the server expects, or configure OAuth.", detail);
  }
  if (status === 403 || /\b403\b|forbidden/i.test(message)) return make("forbidden", "Access forbidden", "The credentials are valid but not allowed to use this server. Check the account, scopes or IP allow-list.", detail);
  if (/CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO|certificate|ERR_TLS|SSL/i.test(haystack) && !stdio) {
    return make("tls", "TLS certificate problem", "The server's certificate is not trusted. Use a valid certificate, or for local testing use plain http on localhost.", detail);
  }
  if (typeof code === "string" && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(code) || /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed|getaddrinfo/i.test(haystack) && !stdio) {
    const refused = /ECONNREFUSED/.test(haystack);
    return make("network", refused ? "Connection refused" : "Could not reach the server",
      refused ? "Nothing is listening at that address. Is the server running, and is the port right?" : "Check the URL, your network connection, proxy or VPN settings.", detail);
  }
  if (context.stdoutNoise?.length) {
    return make("protocol", "The server printed non-protocol text on stdout", "stdout must contain only MCP messages. Send logs to stderr (or pass a quiet flag).", `${context.stdoutNoise.slice(0, 3).join("\n")}\n\n${detail}`);
  }
  if (name === "SyntaxError" || /Unexpected token|not valid JSON|JSON\.parse|Unexpected end of JSON/i.test(message) || typeof code === "number" && code <= -32000 && code >= -32768
    || status === 404 || status === 405 || status === 415 || status === 406 || /not a valid MCP|invalid (?:response|content[- ]type)|unsupported (?:protocol|media)|Non-200/i.test(message)) {
    const transport = context.config?.transport;
    const swap = status === 404 || status === 405 ? (transport === "http" ? " If this is a legacy server, try the SSE transport." : transport === "sse" ? " If this is a modern server, try the Streamable HTTP transport." : "") : "";
    return make("protocol", "The server did not speak MCP", `Check that the URL or command starts an MCP server and that the transport is correct.${swap}`, detail);
  }
  return make("unknown", "The connection failed", "See the details below and the log.", detail || undefined);
}

/** One-line summary for lists and tooltips. */
export const describeMcpFailure = (failure: McpFailure): string => `${failure.title}. ${failure.hint}`;
