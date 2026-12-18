/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AskpassServer, ASKPASS_SWITCH } from "@opencursor/core/remote/askpass";
import { askpassRequested, promptFrom, runAskpassHelper } from "./askpassHelper";

const desktopDir = path.join(__dirname, "..");

describe("askpass helper mode: detection", () => {
  it("is on only when the launcher's switch is an argument", () => {
    expect(askpassRequested(["/opt/OpenCursor/opencursor", ASKPASS_SWITCH, "--ozone-platform=headless", "--disable-gpu"])).toBe(true);
    expect(askpassRequested(["electron", ".", ASKPASS_SWITCH])).toBe(true);
    expect(askpassRequested(["/opt/OpenCursor/opencursor"])).toBe(false);
    expect(askpassRequested(["/opt/OpenCursor/opencursor", "--server", "--port", "8080"])).toBe(false);
    expect(askpassRequested(["/opt/OpenCursor/opencursor", "--smoke-test"])).toBe(false);
    // Close is not enough, and the executable's own path never counts.
    expect(askpassRequested(["/opt/OpenCursor/opencursor", ASKPASS_SWITCH + "=1"])).toBe(false);
    expect(askpassRequested(["/opt/OpenCursor/opencursor", "--opencursor-askpas"])).toBe(false);
    expect(askpassRequested(["/opt/OpenCursor/opencursor", "x " + ASKPASS_SWITCH])).toBe(false);
    expect(askpassRequested([ASKPASS_SWITCH])).toBe(false);
    expect(askpassRequested([])).toBe(false);
  });

  it("takes the prompt from the environment only, never from the command line", () => {
    expect(promptFrom({ OC_ASKPASS_PROMPT: "--gpu-launcher=x  " })).toBe("--gpu-launcher=x  ");
    expect(promptFrom({ OC_ASKPASS_PROMPT: "" })).toBe("");
    expect(promptFrom({})).toBe("");
  });

  it("refuses an environment that does not name one of the app's own bridges, without connecting anywhere", () => {
    const token = "0".repeat(36);
    const written: Buffer[] = [];
    const run = (env: Record<string, string | undefined>, platform: NodeJS.Platform) => runAskpassHelper({ env, platform, write: data => written.push(data) });
    expect(run({}, "linux")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "/tmp/oc-ap-0123456789ab.sock" }, "linux")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "/etc/passwd", OC_ASKPASS_TOKEN: token }, "linux")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "/tmp/../oc-ap-0123456789ab.sock", OC_ASKPASS_TOKEN: token }, "linux")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "/tmp/oc-ap-0123456789ab.sock", OC_ASKPASS_TOKEN: "short" }, "linux")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "C:\\Users\\x\\important.txt", OC_ASKPASS_TOKEN: token }, "win32")).toBe(2);
    expect(run({ OC_ASKPASS_PIPE: "\\\\.\\pipe\\some-other-pipe", OC_ASKPASS_TOKEN: token }, "win32")).toBe(2);
    expect(written).toEqual([]);
  });
});

describe("askpass helper mode: wiring", () => {
  it("is the first import of main.ts, so it runs before every other module of the bundle", () => {
    const source = fs.readFileSync(path.join(__dirname, "main.ts"), "utf8");
    const imports = [...source.matchAll(/^import\s[^;]*?["']([^"']+)["'];/gm)].map(match => match[1]);
    expect(imports[0]).toBe("./askpassBoot");
    // The boot module itself pulls in nothing but the helper (no Electron, no app code).
    const boot = fs.readFileSync(path.join(__dirname, "askpassBoot.ts"), "utf8");
    expect([...boot.matchAll(/^import\s[^;]*?["']([^"']+)["'];/gm)].map(match => match[1])).toEqual(["./askpassHelper"]);
    expect(boot).toMatch(/if \(askpassRequested\(process\.argv\)\) \{[\s\S]*process\.exit\(code\);\s*\}/);
  });

  it("ships with the run-as-node and NODE_OPTIONS fuses off, and with the Windows askpass program beside the app", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));
    expect(manifest.build.electronFuses).toMatchObject({ runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true });
    expect(manifest.build.win.extraResources).toContainEqual({ from: "dist/native", to: "askpass", filter: ["oc-askpass.exe"] });
    expect(manifest.build.files).toContain("!dist/native/**"); // not packed into the asar a second time
  });
});

// The helper blocks its thread until the bridge answers, so it runs the way it does for real: in its own process (plain node here).
describe("askpass helper mode: protocol", () => {
  let work = "";
  let runner = "";
  let server: net.Server | undefined;
  let bridge: AskpassServer | undefined;

  beforeAll(async () => {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oc-aph-")));
    const entry = path.join(work, "runner.ts");
    // The same two statements as askpassBoot.ts, plus a marker that shows whether anything ran after them.
    fs.writeFileSync(entry, `import ${JSON.stringify(path.join(__dirname, "askpassBoot.ts"))};\nprocess.stdout.write("APP STARTED\\n");\n`);
    runner = path.join(work, "runner.cjs");
    await build({ entryPoints: [entry], outfile: runner, bundle: true, platform: "node", format: "cjs", absWorkingDir: desktopDir, logLevel: "silent" });
  }, 60_000);
  afterEach(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
    await bridge?.stop();
    bridge = undefined;
  });
  afterAll(() => { fs.rmSync(work, { recursive: true, force: true }); });

  const pipeName = () => process.platform === "win32" ? `\\\\.\\pipe\\oc-askpass-${randomBytes(6).toString("hex")}` : path.join(fs.existsSync("/tmp") ? "/tmp" : os.tmpdir(), `oc-ap-${randomBytes(6).toString("hex")}.sock`);

  /** A stand-in for the app's bridge: collects the request lines and replies with what `reply` returns (undefined: close without a word). */
  async function fakeBridge(reply: (request: { token?: string; prompt?: string }) => string | undefined): Promise<{ pipe: string; requests: unknown[] }> {
    const pipe = pipeName();
    const requests: unknown[] = [];
    server = net.createServer(sock => {
      let buf = "";
      sock.setEncoding("utf8");
      sock.on("error", () => undefined);
      sock.on("data", chunk => {
        buf += chunk;
        const end = buf.indexOf("\n");
        if (end < 0) return;
        const request = JSON.parse(buf.slice(0, end));
        requests.push(request);
        const text = reply(request);
        if (text === undefined) sock.destroy(); else sock.end(text);
      });
    });
    await new Promise<void>(resolve => server!.listen(pipe, resolve));
    return { pipe, requests };
  }

  function run(env: Record<string, string>, args: string[] = [ASKPASS_SWITCH, "--ozone-platform=headless", "--disable-gpu"]): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise(resolve => {
      const clean: Record<string, string | undefined> = { ...process.env, ...env };
      delete clean.NODE_OPTIONS;
      const child = spawn(process.execPath, [runner, ...args], { env: clean, stdio: ["ignore", "pipe", "pipe"] });
      const out: Buffer[] = [], err: Buffer[] = [];
      child.stdout.on("data", chunk => out.push(chunk));
      child.stderr.on("data", chunk => err.push(chunk));
      child.on("close", code => resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
    });
  }

  const token = "ab".repeat(18);

  it("sends the token and the exact prompt, prints the answer and exits 0 without starting the app", async () => {
    const hostile = `--gpu-launcher=calc "quoted" & $(id) \`id\` %PATH%\nline two \\ Passé 😀  `;
    const answer = `p"w & é 😀 \\ end`;
    const { pipe, requests } = await fakeBridge(() => JSON.stringify({ answer }) + "\n");
    const result = await run({ OC_ASKPASS_PIPE: pipe, OC_ASKPASS_TOKEN: token, OC_ASKPASS_PROMPT: hostile });
    expect(result).toEqual({ code: 0, stdout: answer + "\n", stderr: "" });
    expect(requests).toEqual([{ token, prompt: hostile }]);
  });

  it("prints nothing and exits 1 on cancel, on a closed bridge, on rubbish and on an oversized answer", async () => {
    const replies: (string | undefined)[] = [JSON.stringify({ cancel: true }) + "\n", undefined, "not json\n", JSON.stringify({ answer: 7 }) + "\n", JSON.stringify({ answer: "x".repeat(70_000) }) + "\n", "x".repeat(400_000)];
    const { pipe, requests } = await fakeBridge(() => replies.shift());
    const count = replies.length;
    for (let i = 0; i < count; i++) expect(await run({ OC_ASKPASS_PIPE: pipe, OC_ASKPASS_TOKEN: token, OC_ASKPASS_PROMPT: "Password:" })).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(requests).toHaveLength(count);
  });

  it("exits 1 when no bridge listens, and 2 (connecting nowhere) when the environment names something else", async () => {
    expect(await run({ OC_ASKPASS_PIPE: pipeName(), OC_ASKPASS_TOKEN: token, OC_ASKPASS_PROMPT: "Password:" })).toEqual({ code: 1, stdout: "", stderr: "" });
    const { pipe, requests } = await fakeBridge(() => JSON.stringify({ answer: "never" }) + "\n");
    expect(await run({ OC_ASKPASS_PIPE: pipe, OC_ASKPASS_TOKEN: "not-a-token", OC_ASKPASS_PROMPT: "Password:" })).toEqual({ code: 2, stdout: "", stderr: "" });
    expect(await run({ OC_ASKPASS_PIPE: pipe + "x", OC_ASKPASS_TOKEN: token, OC_ASKPASS_PROMPT: "Password:" })).toEqual({ code: 2, stdout: "", stderr: "" });
    expect(requests).toEqual([]);
  });

  it("a start without the switch is a normal start: the helper does nothing, whatever the environment says", async () => {
    const { pipe, requests } = await fakeBridge(() => JSON.stringify({ answer: "never" }) + "\n");
    const result = await run({ OC_ASKPASS_PIPE: pipe, OC_ASKPASS_TOKEN: token, OC_ASKPASS_PROMPT: "Password:" }, ["Password:"]);
    expect(result).toEqual({ code: 0, stdout: "APP STARTED\n", stderr: "" });
    expect(requests).toEqual([]);
  });

  it("talks to the real prompt bridge: answer, cancel, wrong token and the prompt cap", async () => {
    const dir = path.join(work, "bridge");
    bridge = new AskpassServer(dir, process.execPath, "app", path.join(dir, "absent.exe"));
    const errors = console.error;
    console.error = () => undefined; // the Windows askpass program is not what this test runs
    try { await bridge.start(); } finally { console.error = errors; }
    const seen: string[] = [];
    const reg = bridge.register({ hostId: "h", maxPrompts: 2, ask: async prompt => { seen.push(`${prompt.kind}:${prompt.text}`); return prompt.kind === "password" ? "pw-answer" : undefined; } });
    const env = { OC_ASKPASS_PIPE: reg.env.OC_ASKPASS_PIPE, OC_ASKPASS_TOKEN: reg.env.OC_ASKPASS_TOKEN };
    expect(await run({ ...env, OC_ASKPASS_TOKEN: "0".repeat(36), OC_ASKPASS_PROMPT: "bob@h's password: " })).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(await run({ ...env, OC_ASKPASS_PROMPT: "bob@h's password: " })).toEqual({ code: 0, stdout: "pw-answer\n", stderr: "" });
    expect(await run({ ...env, OC_ASKPASS_PROMPT: "(u@h) --type=renderer" })).toEqual({ code: 1, stdout: "", stderr: "" }); // cancelled
    expect(await run({ ...env, OC_ASKPASS_PROMPT: "bob@h's password: " })).toEqual({ code: 1, stdout: "", stderr: "" }); // past the cap
    expect(seen).toEqual(["password:bob@h's password:", "keyboard:(u@h) --type=renderer"]);
    reg.dispose();
  });
});
