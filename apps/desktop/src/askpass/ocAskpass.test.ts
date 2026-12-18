/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// oc-askpass.exe, the ssh askpass program of the packaged Windows app, built here with the same compiler call as the real build
// and run against the real prompt bridge. Windows only (the program does not exist elsewhere).

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AskpassServer } from "@opencursor/core/remote/askpass";

const helperBuild = createRequire(__filename)("./buildHelper.cjs") as { compileAskpassHelper(out: string): string; findCsc(): string | undefined; buildAskpassHelper(options: { production?: boolean; out?: string }): string | undefined };
const canBuild = process.platform === "win32" && !!helperBuild.findCsc();

describe("build step for oc-askpass.exe", () => {
  it.skipIf(process.platform === "win32")("is skipped outside Windows", () => {
    expect(helperBuild.buildAskpassHelper({ production: true })).toBeUndefined();
  });
  it("the source has no way to start a program, load code or touch files", () => {
    const source = fs.readFileSync(path.join(__dirname, "OcAskpass.cs"), "utf8");
    for (const banned of ["Process.Start", "System.Diagnostics", "Assembly.Load", "DllImport", "File.", "Registry", "WebClient", "Http"]) expect(source).not.toContain(banned);
    expect(source).toContain(String.raw`@"\A\\\\\.\\pipe\\(oc-askpass-[0-9a-f]{12})\z"`);
    expect(source).toContain(String.raw`@"\A[0-9a-f]{36}\z"`);
  });
});

describe.skipIf(!canBuild)("oc-askpass.exe", () => {
  let work = "";
  let exe = "";
  let bridge: AskpassServer | undefined;

  beforeAll(() => {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oc-apx-")));
    exe = helperBuild.compileAskpassHelper(path.join(work, "res", "askpass", "oc-askpass.exe"));
  }, 60_000);
  afterEach(async () => { await bridge?.stop(); bridge = undefined; });
  afterAll(() => { fs.rmSync(work, { recursive: true, force: true }); });

  /** Started the way ssh starts it: the program itself, the prompt as its only argument, no shell. */
  function run(env: Record<string, string>, prompt: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise(resolve => {
      const child = spawn(exe, [prompt], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      const out: Buffer[] = [], err: Buffer[] = [];
      child.stdout.on("data", chunk => out.push(chunk));
      child.stderr.on("data", chunk => err.push(chunk));
      child.on("close", code => resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
    });
  }

  async function start(ask: (text: string, kind: string) => string | undefined, maxPrompts = 20) {
    bridge = new AskpassServer(path.join(work, "data"), "C:\\Program Files\\OpenCursor\\OpenCursor.exe", "app", exe);
    await bridge.start();
    const seen: string[] = [];
    const reg = bridge.register({ hostId: "h", maxPrompts, ask: async prompt => { seen.push(prompt.text); return ask(prompt.text, prompt.kind); } });
    return { reg, seen };
  }

  it("is what the packaged app tells ssh to run, with no node runtime and no preload in ssh's environment", async () => {
    const { reg } = await start(() => "x");
    expect(reg.env.SSH_ASKPASS).toBe(exe);
    expect(Object.keys(reg.env).sort()).toEqual(["DISPLAY", "OC_ASKPASS_PIPE", "OC_ASKPASS_TOKEN", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"]);
    expect(fs.statSync(exe).size).toBeLessThan(64 * 1024);
  });

  it("prints exactly the answer and a line feed (ssh keeps the first line), for hostile prompts passed byte for byte", async () => {
    const marker = path.join(work, "pwned.txt").split("\\").join("/");
    const answer = `p"w & é 😀 \\ %PATH% end`;
    const { reg, seen } = await start(() => answer);
    const prompts = [
      "bob@h's password: ",
      `foo" & echo x> "${marker}" & "\nline2 %PATH% | calc ^& $(touch ${marker}) \`id\` \\" \\\\`,
      `--gpu-launcher=cmd.exe /c echo x> "${marker}"`,
      "/c calc",
      "-oProxyCommand=calc",
      "(user@host) Passé 😀:\ttab",
      "trailing backslash\\",
    ];
    for (const prompt of prompts) expect({ prompt, ...await run(reg.env, prompt) }).toEqual({ prompt, code: 0, stdout: answer + "\n", stderr: "" });
    expect(seen).toEqual(prompts.map(prompt => prompt.trim()));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("prints nothing and exits 1 on cancel, on a wrong token and past the prompt cap", async () => {
    const { reg, seen } = await start((_text, kind) => kind === "password" ? "pw" : undefined, 2);
    expect(await run({ ...reg.env, OC_ASKPASS_TOKEN: "0".repeat(36) }, "password: ")).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(await run(reg.env, "Something else entirely")).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(await run(reg.env, "password: ")).toEqual({ code: 0, stdout: "pw\n", stderr: "" });
    expect(await run(reg.env, "password: ")).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(seen).toEqual(["Something else entirely", "password:"]);
  });

  it("exits 2 without connecting when the environment does not name one of the app's own pipes", async () => {
    const { reg, seen } = await start(() => "never");
    const target = path.join(work, "important.txt");
    fs.writeFileSync(target, "keep");
    for (const pipe of [target, "\\\\.\\pipe\\some-other-pipe", reg.env.OC_ASKPASS_PIPE + "x", reg.env.OC_ASKPASS_PIPE.toUpperCase(), "\\\\remote-host\\pipe\\oc-askpass-0123456789ab", ""])
      expect({ pipe, ...await run({ ...reg.env, OC_ASKPASS_PIPE: pipe }, "password: ") }).toEqual({ pipe, code: 2, stdout: "", stderr: "" });
    for (const token of ["short", "G".repeat(36), reg.env.OC_ASKPASS_TOKEN + "0", `${"0".repeat(30)}","x":"`])
      expect({ token, ...await run({ ...reg.env, OC_ASKPASS_TOKEN: token }, "password: ") }).toEqual({ token, code: 2, stdout: "", stderr: "" });
    expect(fs.readFileSync(target, "utf8")).toBe("keep");
    expect(seen).toEqual([]);
  });

  it("exits 1 when the app is gone (nothing listens on the pipe)", async () => {
    const { reg } = await start(() => "x");
    await bridge!.stop();
    bridge = undefined;
    expect(await run(reg.env, "password: ")).toEqual({ code: 1, stdout: "", stderr: "" });
  }, 30_000);
});
