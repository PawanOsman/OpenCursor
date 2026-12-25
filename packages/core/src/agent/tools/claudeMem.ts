/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import {
  ClaudeMemClient,
  ClaudeMemValidationError,
  type ClaudeMemClientOptions,
} from "../../integrations/claudeMem";
import { defineTool, type Tool } from "./types";

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeClient(input: unknown, defaults?: ClaudeMemClientOptions): ClaudeMemClient {
  const rec = input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  const workerUrl = typeof rec.worker_url === "string" && rec.worker_url.trim()
    ? rec.worker_url.trim()
    : defaults?.workerUrl;
  return new ClaudeMemClient({
    ...defaults,
    workerUrl,
  });
}

export function createClaudeMemTools(defaults?: ClaudeMemClientOptions): {
  claudeMemTool: Tool;
  claudeMemSaveTool: Tool;
} {
  const claudeMemTool = defineTool("ClaudeMem", false, async (input, signal) => {
    const action = typeof input?.action === "string" ? input.action.trim() : "";
    let client: ClaudeMemClient;
    try {
      client = makeClient(input, defaults);
    } catch (error) {
      return { output: `error: ${formatError(error)}` };
    }

    try {
      if (action === "health") {
        const health = await client.health(signal);
        return { output: JSON.stringify(health, null, 2) };
      }
      if (action === "search") {
        const res = await client.search(
          {
            project: input?.project,
            query: typeof input?.query === "string" ? input.query : "",
            type: typeof input?.type === "string" ? input.type : undefined,
            limit: typeof input?.limit === "number" ? input.limit : undefined,
          },
          signal
        );
        return { output: JSON.stringify(res, null, 2) };
      }
      if (action === "semantic") {
        const res = await client.semanticSearch(
          {
            project: input?.project,
            query: typeof input?.query === "string" ? input.query : "",
            limit: typeof input?.limit === "number" ? input.limit : undefined,
          },
          signal
        );
        return { output: JSON.stringify(res, null, 2) };
      }
      if (action === "timeline") {
        const res = await client.timeline(
          {
            project: input?.project,
            anchor: typeof input?.anchor === "number" ? input.anchor : undefined,
            query: typeof input?.query === "string" ? input.query : undefined,
            depthBefore: typeof input?.depth_before === "number" ? input.depth_before : undefined,
            depthAfter: typeof input?.depth_after === "number" ? input.depth_after : undefined,
          },
          signal
        );
        return { output: JSON.stringify(res, null, 2) };
      }
      if (action === "observations") {
        const res = await client.getObservationsBatch(
          {
            project: input?.project,
            ids: input?.ids,
            limit: typeof input?.limit === "number" ? input.limit : undefined,
          },
          signal
        );
        return { output: JSON.stringify(res, null, 2) };
      }
      if (action === "recall") {
        const res = await client.recall(
          {
            project: input?.project,
            query: typeof input?.query === "string" ? input.query : "",
            type: typeof input?.type === "string" ? input.type : undefined,
            limit: typeof input?.limit === "number" ? input.limit : undefined,
            includeTimeline: input?.include_timeline === true,
            depthBefore: typeof input?.depth_before === "number" ? input.depth_before : undefined,
            depthAfter: typeof input?.depth_after === "number" ? input.depth_after : undefined,
          },
          signal
        );
        return { output: JSON.stringify(res, null, 2) };
      }
      return {
        output: `error: Unsupported ClaudeMem action "${action}". Expected one of: health, search, semantic, timeline, observations, recall.`,
      };
    } catch (error) {
      if (error instanceof ClaudeMemValidationError) {
        return { output: `error: ${error.message}` };
      }
      return { output: `error: ${formatError(error)}` };
    }
  });

  const claudeMemSaveTool = defineTool("ClaudeMemSave", true, async (input, signal) => {
    let client: ClaudeMemClient;
    try {
      client = makeClient(input, defaults);
    } catch (error) {
      return { output: `error: ${formatError(error)}` };
    }

    try {
      const res = await client.save(
        {
          project: input?.project,
          text: input?.text,
          title: typeof input?.title === "string" ? input.title : undefined,
          metadata:
            input?.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
              ? (input.metadata as Record<string, unknown>)
              : undefined,
          cwd: typeof input?.cwd === "string" ? input.cwd : undefined,
        },
        signal
      );
      return { output: JSON.stringify(res, null, 2) };
    } catch (error) {
      if (error instanceof ClaudeMemValidationError) {
        return { output: `error: ${error.message}` };
      }
      return { output: `error: ${formatError(error)}` };
    }
  });

  return { claudeMemTool, claudeMemSaveTool };
}

export const { claudeMemTool, claudeMemSaveTool } = createClaudeMemTools();
