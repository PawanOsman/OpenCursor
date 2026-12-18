/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const esigner = createRequire(__filename)("../scripts/esigner-sign.cjs") as {
  createSigner(options: Record<string, unknown>): (configuration: { path: string }) => Promise<void>;
  missingSettings(env: Record<string, string | undefined>): string[];
  toolCommand(env: Record<string, string | undefined>, platform?: string): { command: string; args: string[] };
  signArguments(env: Record<string, string | undefined>, input: string, outDir: string): string[];
  argumentFileText(args: string[]): string;
};

type Run = (command: string, args: string[]) => Promise<{ code: number; output: string }>;

let dir = "";
let file = "";
const quiet = { log: vi.fn(), warn: vi.fn() };
const settings = (): Record<string, string> => ({ ESIGNER_ARGFILE: "0", ES_USERNAME: "me@example.com", ES_PASSWORD: 'p"a$$ w0rd', ES_TOTP_SECRET: "TOTPSECRET", ES_CREDENTIAL_ID: "cred-1", CODESIGNTOOL_PATH: path.join(dir, "tool"), CODESIGNTOOL_COMMAND: "fake-java", CODESIGNTOOL_COMMAND_ARGS: JSON.stringify(["-jar", "x.jar"]) });
const optionOf = (args: string[], name: string) => args.find(arg => arg.startsWith(`-${name}=`))?.slice(name.length + 2);

/** A stand-in for CodeSignTool: writes the "signed" copy into -output_dir_path, like the real tool. */
const fakeTool = (calls: string[][] = [], sign = (content: string) => `${content}+signed`): Run => async (_command, args) => {
  calls.push(args);
  const input = optionOf(args, "input_file_path")!;
  fs.writeFileSync(path.join(optionOf(args, "output_dir_path")!, path.basename(input)), sign(fs.readFileSync(input, "utf8")));
  return { code: 0, output: "Code signed successfully" };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-esign-test-"));
  file = path.join(dir, "OpenCursor-Setup.exe");
  fs.writeFileSync(file, "binary");
  quiet.log.mockClear(); quiet.warn.mockClear();
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("eSigner signing hook", () => {
  it("signs the file in place with every option as its own argument", async () => {
    const calls: string[][] = [];
    const verify = vi.fn(async () => "CN=Pawan Osman");
    const sign = esigner.createSigner({ env: settings(), run: fakeTool(calls), verify, log: quiet });
    await sign({ path: file });
    expect(fs.readFileSync(file, "utf8")).toBe("binary+signed");
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("-jar");
    expect(calls[0]).toContain("sign");
    expect(optionOf(calls[0], "password")).toBe('p"a$$ w0rd');
    expect(optionOf(calls[0], "username")).toBe("me@example.com");
    expect(optionOf(calls[0], "credential_id")).toBe("cred-1");
    expect(optionOf(calls[0], "totp_secret")).toBe("TOTPSECRET");
    expect(optionOf(calls[0], "input_file_path")).toBe(file);
    expect(verify).toHaveBeenCalledWith(file);
    expect(fs.existsSync(optionOf(calls[0], "output_dir_path")!)).toBe(false);
  });

  it("lets CodeSignTool ask for the one-time code when no TOTP secret is set", async () => {
    const { ES_TOTP_SECRET: _unused, ...env } = settings();
    expect(esigner.signArguments(env, "in.exe", "out").some(arg => arg.startsWith("-totp_secret"))).toBe(false);
    const run = vi.fn<(c: string, a: string[], cwd?: string, interactive?: boolean) => Promise<{ code: number; output: string }>>(async (_c, args) => fakeTool()(_c, args));
    await esigner.createSigner({ env, run, verify: vi.fn(), log: quiet })({ path: file });
    expect(run.mock.calls[0][3]).toBe(true);
  });

  it("leaves a build unsigned, with one warning, when credentials are not set", async () => {
    const run = vi.fn<Run>();
    const sign = esigner.createSigner({ env: {}, run, verify: vi.fn(), log: quiet });
    await sign({ path: file });
    await sign({ path: file });
    expect(run).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe("binary");
    expect(quiet.warn).toHaveBeenCalledTimes(1);
    expect(quiet.warn.mock.calls[0][0]).toContain("ES_USERNAME");
  });

  it("fails the build instead when signing is required", async () => {
    const sign = esigner.createSigner({ env: { OPENCURSOR_REQUIRE_SIGNING: "1" }, run: vi.fn(), verify: vi.fn(), log: quiet });
    await expect(sign({ path: file })).rejects.toThrow(/required but ES_USERNAME/);
  });

  it("omits the credential id when the account has one certificate", () => {
    const { ES_CREDENTIAL_ID: _unused, ...env } = settings();
    expect(esigner.signArguments(env, "in.exe", "out").some(arg => arg.startsWith("-credential_id"))).toBe(false);
  });

  it("never leaves a half-signed file: a failing tool keeps the original and hides the password", async () => {
    const run: Run = async () => ({ code: 1, output: 'Error: bad login -password="x" failed' });
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), log: quiet });
    await expect(sign({ path: file })).rejects.toThrow(/could not sign OpenCursor-Setup.exe \(exit 1\)/);
    expect(fs.readFileSync(file, "utf8")).toBe("binary");
  });

  it("reports the tool's message, not its Java stack trace, and masks secrets", async () => {
    const output = ["Error: Invalid username or password", "java.lang.IllegalStateException: x", "\tat picocli.CommandLine.execute(CommandLine.java:1953)", "\tat com.ssl.Main.main(Main.java:39)", "WARNING: illegal reflective access", "args -password=hunter2 -totp_secret=ABCDEF"].join("\n");
    const run: Run = async () => ({ code: 12, output });
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), log: quiet });
    const failure = await sign({ path: file }).catch((error: Error) => error.message);
    expect(failure).toContain("Invalid username or password");
    expect(failure).not.toContain("picocli");
    expect(failure).not.toContain("hunter2");
    expect(failure).not.toContain("ABCDEF");
  });

  it("treats exit 0 without a signed copy as a failure", async () => {
    const run: Run = async () => ({ code: 0, output: "Error: Invalid credentials" });
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), log: quiet });
    await expect(sign({ path: file })).rejects.toThrow(/could not sign/);
    expect(fs.readFileSync(file, "utf8")).toBe("binary");
  });

  it("waits for the next one-time-code window and retries when the code was rejected", async () => {
    const calls: string[][] = [];
    let attempts = 0;
    const tool = fakeTool(calls);
    const run: Run = async (command, args) => (++attempts === 1 ? { code: 1, output: "Error: invalid OTP code" } : tool(command, args));
    const sleep = vi.fn(async () => undefined);
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), sleep, now: () => 10_000, log: quiet });
    await sign({ path: file });
    expect(attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(30_000 - 10_000 + 1000);
    expect(fs.readFileSync(file, "utf8")).toBe("binary+signed");
  });

  it("gives up after repeated one-time-code rejections", async () => {
    const run = vi.fn<Run>(async () => ({ code: 1, output: "invalid totp" }));
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), sleep: async () => undefined, log: quiet });
    await expect(sign({ path: file })).rejects.toThrow(/could not sign/);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("fails when the signature does not verify afterwards", async () => {
    const verify = vi.fn(async () => { throw new Error("OpenCursor-Setup.exe is not validly signed after signing (NotSigned)."); });
    const sign = esigner.createSigner({ env: settings(), run: fakeTool(), verify, log: quiet });
    await expect(sign({ path: file })).rejects.toThrow(/not validly signed/);
  });

  it("skips the verification when ESIGNER_VERIFY=0", async () => {
    const verify = vi.fn();
    const sign = esigner.createSigner({ env: { ...settings(), ESIGNER_VERIFY: "0" }, run: fakeTool(), verify, log: quiet });
    await sign({ path: file });
    expect(verify).not.toHaveBeenCalled();
  });

  it("signs one file at a time even when asked for several at once", async () => {
    const other = path.join(dir, "uninstaller.exe");
    fs.writeFileSync(other, "u");
    let running = 0, peak = 0;
    const tool = fakeTool();
    const run: Run = async (command, args) => { running++; peak = Math.max(peak, running); await new Promise(resolve => setTimeout(resolve, 20)); try { return await tool(command, args); } finally { running--; } };
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), log: quiet });
    await Promise.all([sign({ path: file }), sign({ path: other })]);
    expect(peak).toBe(1);
    expect(fs.readFileSync(other, "utf8")).toBe("u+signed");
  });

  it("keeps going after one file fails", async () => {
    const other = path.join(dir, "second.exe");
    fs.writeFileSync(other, "s");
    let call = 0;
    const tool = fakeTool();
    const run: Run = async (command, args) => (++call === 1 ? { code: 1, output: "boom" } : tool(command, args));
    const sign = esigner.createSigner({ env: settings(), run, verify: vi.fn(), log: quiet });
    const first = sign({ path: file });
    const second = sign({ path: other });
    await expect(first).rejects.toThrow();
    await expect(second).resolves.toBeUndefined();
  });
});

describe("locating CodeSignTool", () => {
  it("runs the jar with the JDK bundled in the extracted folder", () => {
    const tool = path.join(dir, "tool");
    fs.mkdirSync(path.join(tool, "jar"), { recursive: true });
    fs.mkdirSync(path.join(tool, "jdk-11.0.2", "bin"), { recursive: true });
    fs.writeFileSync(path.join(tool, "jar", "code_sign_tool-1.3.2.jar"), "");
    fs.writeFileSync(path.join(tool, "jdk-11.0.2", "bin", "java.exe"), "");
    const found = esigner.toolCommand({ CODESIGNTOOL_PATH: tool }, "win32");
    expect(found.command).toBe(path.join(tool, "jdk-11.0.2", "bin", "java.exe"));
    expect(found.args).toEqual(["-jar", path.join(tool, "jar", "code_sign_tool-1.3.2.jar")]);
  });

  it("falls back to java on PATH and says what is missing when the folder is wrong", () => {
    const tool = path.join(dir, "tool");
    fs.mkdirSync(path.join(tool, "jar"), { recursive: true });
    fs.writeFileSync(path.join(tool, "jar", "code_sign_tool-1.3.2.jar"), "");
    expect(esigner.toolCommand({ CODESIGNTOOL_PATH: tool }, "linux").command).toBe("java");
    expect(() => esigner.toolCommand({ CODESIGNTOOL_PATH: dir })).toThrow(/CodeSignTool was not found/);
  });

  it("reports which settings are missing", () => {
    expect(esigner.missingSettings({ ES_USERNAME: "a" })).toEqual(["ES_PASSWORD", "CODESIGNTOOL_PATH"]);
    expect(esigner.missingSettings(settings())).toEqual([]);
  });

  it("keeps the password and TOTP secret off the command line by default (argument file)", async () => {
    const seen: { args: string[]; text: string; folder: string }[] = [];
    const tool = fakeTool();
    const run: Run = async (command, args) => {
      const at = args.find(arg => arg.startsWith("@"))!;
      seen.push({ args, text: fs.readFileSync(at.slice(1), "utf8"), folder: path.dirname(at.slice(1)) });
      return tool(command, args);
    };
    const { ESIGNER_ARGFILE: _off, ...env } = settings();
    await esigner.createSigner({ env, run, verify: vi.fn(), log: quiet })({ path: file });
    expect(fs.readFileSync(file, "utf8")).toBe("binary+signed");
    expect(seen).toHaveLength(1);
    expect(seen[0].args.join(" ")).not.toContain("w0rd");
    expect(seen[0].args.join(" ")).not.toContain("TOTPSECRET");
    expect(optionOf(seen[0].args, "username")).toBe("me@example.com");
    expect(seen[0].text).toBe('"-password=p\\"a$$ w0rd"\n"-totp_secret=TOTPSECRET"\n');
    expect(fs.existsSync(seen[0].folder)).toBe(false);
    expect(quiet.warn).not.toHaveBeenCalled();
  });

  it("falls back to arguments once when the tool does not read argument files, and remembers", async () => {
    const calls: string[][] = [];
    const tool = fakeTool();
    const run: Run = async (command, args) => { calls.push(args); return args.some(arg => arg.startsWith("@")) ? { code: 2, output: "Unmatched argument at index 2" } : tool(command, args); };
    const { ESIGNER_ARGFILE: _off, ...env } = settings();
    const sign = esigner.createSigner({ env, run, verify: vi.fn(), log: quiet });
    await sign({ path: file });
    await sign({ path: file });
    expect(calls.map(args => args.some(arg => arg.startsWith("@")))).toEqual([true, false, false]);
    expect(optionOf(calls[1], "password")).toBe('p"a$$ w0rd');
    expect(quiet.warn).toHaveBeenCalledTimes(1);
  });

  it("quotes every line of an argument file", () => {
    expect(esigner.argumentFileText(['-password=a\\b"c #d'])).toBe('"-password=a\\\\b\\"c #d"\n');
  });
});
