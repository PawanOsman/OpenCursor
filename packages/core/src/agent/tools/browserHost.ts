/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The `Browser` tool: a thin adapter from a tool call to the BrowserHost registered by the desktop app.
import { defineTool, type ToolContext, type ToolResult } from "./types";
import { getBrowserHost } from "../browser/registry";
import { BROWSER_ACTIONS } from "../browser/types";
import { getWorkspaceRoot } from "../../context/workspaceUtils";

const MAX_OUTPUT = 60_000;
const fail = (message: string): ToolResult => ({ output: message.startsWith("error:") ? message : `error: ${message}`, outcome: { status: "failed" } });

export async function runBrowserTool(input: unknown, signal: AbortSignal | undefined, ctx: ToolContext | undefined): Promise<ToolResult> {
  const host = getBrowserHost();
  if (!host) return fail("The Browser tool is only available in the OpenCursor desktop app.");
  if (!host.enabled()) return fail("The agent browser is turned off in Settings > Browser > Agent access.");
  const args = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (typeof args.action !== "string" || !(BROWSER_ACTIONS as readonly string[]).includes(args.action)) {
    return fail(`action must be one of: ${BROWSER_ACTIONS.join(", ")}`);
  }
  // Stamped here, never taken from the model: lets the host confine file output (pdf) to the workspace or downloads folder.
  const root = getWorkspaceRoot();
  const { workspace_root: _ignored, ...rest } = args;
  const result = await host.run(ctx?.shellSessionKey ?? "default", { ...rest, ...(root ? { workspace_root: root } : {}) }, signal);
  const output = result.output.length > MAX_OUTPUT ? `${result.output.slice(0, MAX_OUTPUT)}\n[... output truncated at ${MAX_OUTPUT} characters]` : result.output;
  return {
    output,
    ...(result.failed ? { outcome: { status: "failed" as const } } : {}),
    ...(result.image ? { image: result.image } : {}),
  };
}

export const browserHostTool = defineTool("Browser", true, (input, signal, _callId, ctx) => runBrowserTool(input, signal, ctx));
