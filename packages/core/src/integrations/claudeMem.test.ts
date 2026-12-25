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
import { afterEach, describe, expect, it } from "vitest";
import {
  CLAUDE_MEM_HTTP_MCP_CONFIG,
  CLAUDE_MEM_STDIO_MCP_CONFIG,
  CLAUDE_MEM_USER_AGENT,
  ClaudeMemClient,
  ClaudeMemValidationError,
  parseObservationIdsFromText,
  redactClaudeMemMetadata,
  redactClaudeMemText,
  stripPrivateTags,
  validateClaudeMemWorkerUrl,
} from "./claudeMem";
import { validateMcpServerConfig } from "./mcpValidate";

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

const servers: http.Server[] = [];

async function startMockWorker(
  handler: (req: CapturedRequest, res: http.ServerResponse) => void
): Promise<{ url: string; requests: CapturedRequest[]; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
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
      const captured: CapturedRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body,
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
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

describe("Claude-Mem client security, redaction, and worker protocol", () => {
  it("validates pinned MCP presets against OpenCursor's MCP validator", () => {
    expect(CLAUDE_MEM_STDIO_MCP_CONFIG).toMatchObject({
      transport: "stdio",
      command: "npx",
      args: ["-y", "claude-mem@17.18.1", "mcp"],
    });
    expect(CLAUDE_MEM_HTTP_MCP_CONFIG).toMatchObject({
      transport: "http",
      url: "https://cmem.ai/api/mcp",
    });
    expect(validateMcpServerConfig(CLAUDE_MEM_STDIO_MCP_CONFIG).ok).toBe(true);
    expect(validateMcpServerConfig(CLAUDE_MEM_HTTP_MCP_CONFIG).ok).toBe(true);
  });

  it("enforces loopback-only worker URLs unless allowRemote is explicitly set", () => {
    expect(validateClaudeMemWorkerUrl("http://127.0.0.1:37777").hostname).toBe("127.0.0.1");
    expect(validateClaudeMemWorkerUrl("http://localhost:37777").hostname).toBe("localhost");
    expect(validateClaudeMemWorkerUrl("http://[::1]:37777").hostname).toBe("[::1]");
    expect(() => validateClaudeMemWorkerUrl("http://example.com:37777")).toThrow(ClaudeMemValidationError);
    expect(() => validateClaudeMemWorkerUrl("http://user:pass@127.0.0.1:37777")).toThrow(ClaudeMemValidationError);
    expect(() => validateClaudeMemWorkerUrl("ftp://127.0.0.1:37777")).toThrow(ClaudeMemValidationError);
    expect(validateClaudeMemWorkerUrl("https://worker.internal:37777", true).hostname).toBe("worker.internal");
  });

  it("strips nested, reconstructed, and unclosed <private> tags case-insensitively to fixed point", () => {
    expect(stripPrivateTags("hello <PRIVATE>secret <private>nested</Private> block</private> world")).toBe("hello  world");
    expect(stripPrivateTags("<pri<private>x</private>vate>reconstructed</private>")).toBe("");
    expect(stripPrivateTags("keep <pri<private>x</private>vate>unclosed tail")).toBe("keep ");
    expect(stripPrivateTags("prefix <PRIVATE>unclosed to eof with more text")).toBe("prefix ");
    expect(stripPrivateTags("keep <PRIVATE>outer <private>inner</private> unclosed")).toBe("keep ");
    expect(stripPrivateTags("<private>only private</private>")).toBe("");
    expect(stripPrivateTags("trailing </PRIVATE> orphan")).toBe("trailing  orphan");
  });

  it("scrubs case-insensitive Bearer tokens, API keys, private keys, and metadata recursively", () => {
    const fakeBearerLower = "bearer " + "tok_1234567890abcdef";
    const fakeBearerUpper = "BEARER " + "TOK_ABCDEF1234567890";
    const fakeSk = "sk-" + "proj-abcdefghijklmnopqrst";
    const fakeGhp = "ghp_" + "1234567890abcdefghij1234567890";
    const fakeGho = "gho_" + "1234567890abcdefghij1234567890";
    const fakeAiza = "AIza" + "SyDummyKeyForRedactionTest12345";
    const fakeAkia = "AKIA" + "IOSFODNN7EXAMPLE";
    const fakeSlack = "xoxb-" + "123456-789012-abcdef";
    const fakePem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----";

    const redacted = redactClaudeMemText(
      [fakeBearerLower, fakeBearerUpper, fakeSk, fakeGhp, fakeGho, fakeAiza, fakeAkia, fakeSlack, fakePem].join(" | ")
    );
    expect(redacted).not.toContain("tok_1234567890abcdef");
    expect(redacted).not.toContain("TOK_ABCDEF1234567890");
    expect(redacted).not.toContain("abcdefghijklmnopqrst");
    expect(redacted).not.toContain("1234567890abcdefghij");
    expect(redacted).not.toContain("SyDummyKeyForRedactionTest");
    expect(redacted).not.toContain("IOSFODNN7EXAMPLE");
    expect(redacted).not.toContain("789012-abcdef");
    expect(redacted).not.toContain("MIIEowIBAAKCAQEA");
    expect(redacted.split("[REDACTED]").length).toBe(10);

    const meta = redactClaudeMemMetadata({
      ["key_<private>secret</private>_name"]: `value ${fakeBearerLower}`,
      ["<private>drop_me</private>"]: "should vanish",
      nested: [{ auth: fakeGhp, ok: 42 }, "<private>secret</private>visible"],
    }) as Record<string, unknown>;
    expect(meta).toEqual({
      key__name: "value [REDACTED]",
      nested: [{ auth: "[REDACTED]", ok: 42 }, "visible"],
    });
  });

  it("fails closed on empty/missing project and invalid timeline XOR before any HTTP request", async () => {
    const worker = await startMockWorker((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const client = new ClaudeMemClient({ workerUrl: worker.url });

    for (const badProject of ["", "   ", undefined as unknown as string, null as unknown as string]) {
      await expect(client.search({ query: "auth", project: badProject })).rejects.toThrow(ClaudeMemValidationError);
      await expect(client.semanticSearch({ query: "auth", project: badProject })).rejects.toThrow(ClaudeMemValidationError);
      await expect(client.timeline({ anchor: 1, project: badProject })).rejects.toThrow(ClaudeMemValidationError);
      await expect(client.getObservationsBatch({ ids: [1], project: badProject })).rejects.toThrow(ClaudeMemValidationError);
      await expect(client.recall({ query: "auth", project: badProject })).rejects.toThrow(ClaudeMemValidationError);
      await expect(client.save({ text: "hello", project: badProject })).rejects.toThrow(ClaudeMemValidationError);
    }

    await expect(client.timeline({ project: "proj", anchor: 10, query: "both" })).rejects.toThrow(ClaudeMemValidationError);
    await expect(client.timeline({ project: "proj" })).rejects.toThrow(ClaudeMemValidationError);
    await expect(client.timeline({ project: "proj", anchor: 0 })).rejects.toThrow(ClaudeMemValidationError);
    expect(worker.requests).toHaveLength(0);
  });

  it("enforces User-Agent, optional auth headers, zero browser headers, and skips semantic fallback when query < 3 chars", async () => {
    const worker = await startMockWorker((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url.startsWith("/api/health")) {
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.url.startsWith("/api/search")) {
        res.end(JSON.stringify({ observations: [], sessions: [], prompts: [], totalResults: 0, query: "ab" }));
        return;
      }
      res.end(JSON.stringify({ context: "", count: 0 }));
    });

    const client = new ClaudeMemClient({ workerUrl: worker.url, token: "local-secret" });
    const health = await client.health();
    expect(health.available).toBe(true);

    const shortSem = await client.semanticSearch({ project: "oc", query: "ab" });
    expect(shortSem.skipped).toBe(true);
    expect(shortSem.reason).toBe("query_too_short");

    const recallShort = await client.recall({ project: "oc", query: "ab" });
    expect(recallShort.usedSemanticFallback).toBe(false);
    expect(worker.requests.map((r) => r.url)).toEqual(["/api/health", "/api/search?query=ab&project=oc&limit=5&format=json"]);

    for (const req of worker.requests) {
      expect(req.headers["user-agent"]).toBe(CLAUDE_MEM_USER_AGENT);
      expect(req.headers["x-claude-mem-token"]).toBe("local-secret");
      expect(req.headers.authorization).toBe("Bearer local-secret");
      expect(req.headers.origin).toBeUndefined();
      expect(req.headers.referer).toBeUndefined();
      for (const h of Object.keys(req.headers)) {
        expect(h.toLowerCase().startsWith("sec-fetch-")).toBe(false);
      }
    }
  });

  it("executes 3-step progressive disclosure with semantic fallback, timeline XOR, countAccess=false, and project filtering", async () => {
    const worker = await startMockWorker((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url.startsWith("/api/search")) {
        res.end(
          JSON.stringify({
            observations: [{ id: 999, project: "other-workspace", title: "Leaked observation" }],
            sessions: [
              { id: 10, project: "my-app", title: "Valid session" },
              { id: 11, project: "other-workspace", title: "Leaked session" },
            ],
            prompts: [
              { id: 20, project: "my-app", text: "Valid prompt" },
              { id: 21, project: "other-workspace", text: "Leaked prompt" },
            ],
            totalResults: 5,
            query: "routing bug",
          })
        );
        return;
      }
      if (req.url === "/api/context/semantic") {
        res.end(
          JSON.stringify({
            context: "## Relevant Past Work\n- #101 Fixed routing\n- #102 Added guard\n- #101 Duplicate",
            count: 2,
          })
        );
        return;
      }
      if (req.url.startsWith("/api/timeline")) {
        res.end(JSON.stringify({ content: [{ type: "text", text: "Timeline around #101 and #102" }] }));
        return;
      }
      if (req.url === "/api/observations/batch") {
        res.end(
          JSON.stringify([
            { id: 101, project: "my-app", title: "Fixed routing" },
            { id: 102, project: "other-workspace", title: "Cross-project leak" },
          ])
        );
        return;
      }
      res.end("{}");
    });

    const client = new ClaudeMemClient({ workerUrl: worker.url });
    const recall = await client.recall({
      project: "my-app",
      query: "routing bug",
      limit: 5,
      includeTimeline: true,
      depthBefore: 2,
      depthAfter: 3,
    });

    expect(recall.available).toBe(true);
    expect(recall.usedSemanticFallback).toBe(true);
    expect(recall.observations).toEqual([{ id: 101, project: "my-app", title: "Fixed routing" }]);
    expect(recall.sessions).toEqual([{ id: 10, project: "my-app", title: "Valid session" }]);
    expect(recall.prompts).toEqual([{ id: 20, project: "my-app", text: "Valid prompt" }]);
    expect(recall.timelineText).toContain("#101");

    const semReq = worker.requests.find((r) => r.url === "/api/context/semantic");
    expect(semReq?.body).toEqual({ q: "routing bug", project: "my-app", limit: 5, format: "index" });

    const tlReq = worker.requests.find((r) => r.url.startsWith("/api/timeline"));
    expect(tlReq?.url).toContain("anchor=101");
    expect(tlReq?.url).not.toContain("query=");
    expect(tlReq?.url).toContain("depth_before=2");
    expect(tlReq?.url).toContain("depth_after=3");

    const batchReq = worker.requests.find((r) => r.url === "/api/observations/batch");
    expect(batchReq?.body).toEqual({ ids: [101, 102], project: "my-app", countAccess: false, limit: 5 });

    // Also verify object-wrapped { observations: [...] } response shape.
    const objWorker = await startMockWorker((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ observations: [{ id: 7, project: "my-app", text: "Wrapped" }] }));
    });
    const objClient = new ClaudeMemClient({ workerUrl: objWorker.url });
    const wrapped = await objClient.getObservationsBatch({ project: "my-app", ids: [7] });
    expect(wrapped.observations).toEqual([{ id: 7, project: "my-app", text: "Wrapped" }]);
    expect(parseObservationIdsFromText("Items #4, #9, #4, #0")).toEqual([4, 9]);
  });

  it("redacts pre-save payloads and skips POST /api/memory/save when redacted text is empty", async () => {
    const worker = await startMockWorker((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: 55, status: "saved", route: req.url }));
    });
    const client = new ClaudeMemClient({ workerUrl: worker.url });

    const skipped = await client.save({
      project: "my-app",
      text: "   <PRIVATE>do not persist</private>   ",
    });
    expect(skipped).toMatchObject({ available: true, saved: false, skipped: true, reason: "empty_after_redaction" });
    expect(worker.requests).toHaveLength(0);

    const fakeToken = "sk-" + "live-1234567890abcdefghij";
    const saved = await client.save({
      project: "my-app",
      title: "Auth <private>pin 1234</private> fix",
      text: `Updated token handling (${fakeToken}) <private>secret notes`,
      metadata: {
        ["bearer_" + "header"]: "Bearer " + "abcdef1234567890",
        ["<private>hidden</private>"]: "drop",
      },
      cwd: "/tmp/repo",
    });
    expect(saved.saved).toBe(true);
    expect(worker.requests).toHaveLength(1);
    expect(worker.requests[0].url).toBe("/api/memory/save");
    expect(worker.requests[0].body).toEqual({
      text: "Updated token handling ([REDACTED])",
      project: "my-app",
      title: "Auth  fix",
      metadata: { bearer_header: "[REDACTED]" },
      cwd: "/tmp/repo",
    });
  });

  it("refuses HTTP redirects, bounds response sizes, and degrades gracefully when offline", async () => {
    const redirectWorker = await startMockWorker((_req, res) => {
      res.writeHead(302, { Location: "https://evil.example/steal" });
      res.end();
    });
    const redirectClient = new ClaudeMemClient({ workerUrl: redirectWorker.url });
    const redirectHealth = await redirectClient.health();
    expect(redirectHealth.available).toBe(false);
    expect(redirectHealth.error).toContain("redirect");

    const hugeWorker = await startMockWorker((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("x".repeat(4096));
    });
    const boundedClient = new ClaudeMemClient({ workerUrl: hugeWorker.url, maxResponseBytes: 512 });
    const boundedSearch = await boundedClient.search({ project: "oc", query: "test" });
    expect(boundedSearch.available).toBe(false);
    expect(boundedSearch.error).toContain("512 byte limit");

    // Closed ephemeral port to test ECONNREFUSED offline handling.
    const temp = await startMockWorker((_req, res) => res.end("{}"));
    await temp.close();
    const offlineClient = new ClaudeMemClient({ workerUrl: temp.url, timeoutMs: 1000 });
    expect((await offlineClient.health()).available).toBe(false);
    expect((await offlineClient.search({ project: "oc", query: "abc" })).observations).toEqual([]);
    expect((await offlineClient.semanticSearch({ project: "oc", query: "abc" })).ids).toEqual([]);
    expect((await offlineClient.timeline({ project: "oc", anchor: 1 })).text).toBe("");
    expect((await offlineClient.getObservationsBatch({ project: "oc", ids: [1] })).observations).toEqual([]);
    expect((await offlineClient.recall({ project: "oc", query: "abc" })).available).toBe(false);
    expect((await offlineClient.save({ project: "oc", text: "note" })).saved).toBe(false);
  });
});
