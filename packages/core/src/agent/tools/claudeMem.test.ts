/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { OPTIONAL_BUILTIN_TOOLS } from "../deferredTools";
import { validateToolInput } from "../toolValidation";
import { createClaudeMemTools } from "./claudeMem";
import { MULTITASK_TOOLS, TOOLS, TOOL_SPECS, toolsForMode } from "./index";

const servers: http.Server[] = [];

async function startWorker(
  handler: (req: http.IncomingMessage, body: unknown, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = undefined;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      handler(req, body, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe("ClaudeMem and ClaudeMemSave OpenCursor agent tools", () => {
  it("registers opt-in schemas and respects mode permissions", () => {
    expect(TOOLS.ClaudeMem).toBeDefined();
    expect(TOOLS.ClaudeMemSave).toBeDefined();
    expect(TOOL_SPECS.ClaudeMem).toBeDefined();
    expect(TOOL_SPECS.ClaudeMemSave).toBeDefined();

    // Opt-in via deferred built-ins so zero baseline prompt tokens are added unless activated.
    expect(OPTIONAL_BUILTIN_TOOLS.has("ClaudeMem")).toBe(true);
    expect(OPTIONAL_BUILTIN_TOOLS.has("ClaudeMemSave")).toBe(true);

    // Ajv validation compiles cleanly for both schemas.
    expect(validateToolInput(TOOLS.ClaudeMem.schema, { action: "health" })).toBeUndefined();
    expect(validateToolInput(TOOLS.ClaudeMemSave.schema, { project: "oc", text: "note" })).toBeUndefined();

    // Read-only modes allow ClaudeMem but never ClaudeMemSave; agent/debug allow both.
    expect(toolsForMode("ask")).toContain(TOOLS.ClaudeMem);
    expect(toolsForMode("ask")).not.toContain(TOOLS.ClaudeMemSave);
    expect(toolsForMode("plan")).not.toContain(TOOLS.ClaudeMemSave);
    expect(MULTITASK_TOOLS.has("ClaudeMemSave")).toBe(false);
    expect(toolsForMode("agent")).toContain(TOOLS.ClaudeMem);
    expect(toolsForMode("agent")).toContain(TOOLS.ClaudeMemSave);
    expect(toolsForMode("debug")).toContain(TOOLS.ClaudeMemSave);
  });

  it("executes health, recall, timeline, observations, and save against a loopback worker", async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    const worker = await startWorker((req, body, res) => {
      seen.push({ url: req.url ?? "", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/api/health") {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url?.startsWith("/api/search")) {
        res.end(JSON.stringify({ observations: [{ id: 12, project: "oc", title: "Decision" }], sessions: [], prompts: [] }));
        return;
      }
      if (req.url?.startsWith("/api/timeline")) {
        res.end(JSON.stringify({ content: [{ type: "text", text: "Around #12" }] }));
        return;
      }
      if (req.url === "/api/observations/batch") {
        res.end(JSON.stringify({ observations: [{ id: 12, project: "oc", text: "Use Vitest loopback" }] }));
        return;
      }
      if (req.url === "/api/memory/save") {
        res.end(JSON.stringify({ id: 44 }));
        return;
      }
      res.end("{}");
    });

    const { claudeMemTool, claudeMemSaveTool } = createClaudeMemTools({ workerUrl: worker.url });

    const health = JSON.parse((await claudeMemTool.execute({ action: "health" })).output);
    expect(health.available).toBe(true);

    const recall = JSON.parse(
      (await claudeMemTool.execute({ action: "recall", project: "oc", query: "Vitest", include_timeline: true })).output
    );
    expect(recall.available).toBe(true);
    expect(recall.observations).toHaveLength(1);
    expect(recall.timelineText).toBe("Around #12");

    const batchReq = seen.find((item) => item.url === "/api/observations/batch");
    expect(batchReq?.body).toEqual({ ids: [12], project: "oc", countAccess: false, limit: 5 });

    const saveOut = JSON.parse(
      (
        await claudeMemSaveTool.execute({
          project: "oc",
          text: "Saved decision <private>secret</private>",
          title: "Architecture",
        })
      ).output
    );
    expect(saveOut.saved).toBe(true);
    const saveReq = seen.find((item) => item.url === "/api/memory/save");
    expect(saveReq?.body).toEqual({
      text: "Saved decision",
      project: "oc",
      title: "Architecture",
    });
  });

  it("fails closed on invalid arguments and degrades gracefully when worker is offline", async () => {
    const missingProj = await TOOLS.ClaudeMem.execute({ action: "search", query: "abc" });
    expect(missingProj.output).toContain("error:");
    expect(missingProj.output).toContain("project");

    const badTimeline = await TOOLS.ClaudeMem.execute({ action: "timeline", project: "oc", anchor: 1, query: "both" });
    expect(badTimeline.output).toContain("error:");

    const nonLoopback = await TOOLS.ClaudeMem.execute({ action: "health", worker_url: "https://remote.example:37777" });
    expect(nonLoopback.output).toContain("error:");

    const saveMissingProj = await TOOLS.ClaudeMemSave.execute({ project: "   ", text: "hi" });
    expect(saveMissingProj.output).toContain("error:");

    const closed = await startWorker((_req, _body, res) => res.end("{}"));
    await closed.close();
    const offline = JSON.parse((await TOOLS.ClaudeMem.execute({ action: "health", worker_url: closed.url })).output);
    expect(offline.available).toBe(false);
  });
});
