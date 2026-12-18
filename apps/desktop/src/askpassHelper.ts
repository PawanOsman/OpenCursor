/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// ssh askpass helper mode of the desktop executable (Linux and other POSIX systems).
//
// The packaged app has the Electron fuses runAsNode and enableNodeOptionsEnvironmentVariable switched off, so its executable can
// no longer be borrowed as a node runtime to run a helper script. Instead ssh starts a sh launcher (SSH_ASKPASS, written by
// packages/core/src/remote/askpass.ts) that starts this executable with --opencursor-askpass, and the very first statement of
// the main bundle (askpassBoot.ts) lands here.
//
// Everything in this file is synchronous on purpose. The answer is fetched by a worker thread while the main thread waits, and the
// process exits from inside the first module of the bundle: Electron has not created a window, taken the single-instance lock,
// opened the data folder or started the GPU process by then, and none of the app's own start-up code runs.
//
// Windows does not use this mode: there Electron itself prints a line break before any JavaScript runs and ssh keeps only the
// first line of the helper's output, so the packaged Windows app ships oc-askpass.exe instead (askpass/OcAskpass.cs).
// Electron-free and side-effect free, so it is unit-tested with plain node.

import * as fs from "node:fs";
import { Worker } from "node:worker_threads";
import { ASKPASS_SWITCH, isAskpassPipePath, isAskpassToken } from "@opencursor/core/remote/askpass";

type Env = Record<string, string | undefined>;

/** True when this start of the executable is ssh asking for a password (the launcher script adds the switch), not a person starting the app. */
export function askpassRequested(argv: readonly string[]): boolean {
  return argv.slice(1).includes(ASKPASS_SWITCH);
}

/**
 * The prompt text, byte for byte: the launcher copied ssh's argument into OC_ASKPASS_PROMPT. The command line is never read
 * for it (Chromium would have taken a prompt starting with "--" as one of its own switches).
 */
export function promptFrom(env: Env): string { return env.OC_ASKPASS_PROMPT ?? ""; }

/** The answer is copied through this many bytes of shared memory; a longer one is refused. */
const ANSWER_BYTES = 64 * 1024;
const PENDING = 0, ANSWERED = 1, FAILED = 2;

// Runs in the worker thread: the same exchange the old helper script did (one JSON line out, one JSON line back).
const CLIENT_SOURCE = `"use strict";
const { workerData } = require("worker_threads");
const net = require("net");
const state = new Int32Array(workerData.state);
const out = new Uint8Array(workerData.out);
let finished = false;
function done(status, bytes) {
  if (finished) return;
  finished = true;
  if (bytes) { out.set(bytes); Atomics.store(state, 1, bytes.length); }
  Atomics.store(state, 0, status);
  Atomics.notify(state, 0);
}
try {
  const sock = net.connect(workerData.pipe);
  let buf = "";
  sock.setEncoding("utf8");
  sock.on("connect", () => sock.write(workerData.request));
  sock.on("data", (chunk) => {
    buf += chunk;
    const i = buf.indexOf("\\n");
    if (i < 0) { if (buf.length > 4 * out.length) done(${FAILED}); return; }
    let reply;
    try { reply = JSON.parse(buf.slice(0, i)); } catch (e) { done(${FAILED}); return; }
    if (!reply || typeof reply.answer !== "string") { done(${FAILED}); return; }
    const bytes = Buffer.from(reply.answer, "utf8");
    if (bytes.length > out.length) { done(${FAILED}); return; }
    done(${ANSWERED}, bytes);
  });
  sock.on("error", () => done(${FAILED}));
  sock.on("close", () => done(${FAILED}));
} catch (e) { done(${FAILED}); }
`;

/**
 * Ask the app's prompt bridge and block until it answers. Returns the answer, or undefined when the prompt was cancelled, the
 * token was refused or the bridge went away (the app quit: its end of the pipe closes and the wait ends).
 */
export function askBridgeSync(pipe: string, token: string, prompt: string): string | undefined {
  const state = new SharedArrayBuffer(8);
  const out = new SharedArrayBuffer(ANSWER_BYTES);
  const view = new Int32Array(state);
  const worker = new Worker(CLIENT_SOURCE, { eval: true, workerData: { pipe, request: JSON.stringify({ token, prompt }) + "\n", state, out }, stdout: true, stderr: true });
  worker.unref();
  // No time limit: a person may take minutes to type a passphrase. The wait ends when the bridge answers or its pipe closes.
  while (Atomics.load(view, 0) === PENDING) Atomics.wait(view, 0, PENDING, 60_000);
  const status = Atomics.load(view, 0);
  const bytes = new Uint8Array(out);
  const answer = status === ANSWERED ? Buffer.from(bytes.slice(0, Atomics.load(view, 1))).toString("utf8") : undefined;
  bytes.fill(0);
  return answer;
}

/** Write to a file descriptor without the event loop (the process exits right after). */
function writeAllSync(fd: number, data: Buffer): void {
  let offset = 0;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let stalls = 0; offset < data.length;) {
    try { offset += fs.writeSync(fd, data, offset, data.length - offset); stalls = 0; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN" || ++stalls > 200) throw error;
      Atomics.wait(pause, 0, 0, 25);
    }
  }
}

export interface AskpassHelperInput {
  env: Env;
  platform?: NodeJS.Platform;
  /** Where the answer goes. Default: the process's standard output (the pipe ssh reads). */
  write?: (data: Buffer) => void;
}

/**
 * The whole helper: returns the exit code ssh sees. 0 with "<answer>\n" on standard output, 1 when there is no answer
 * (cancelled, refused, bridge gone, any error), 2 when the environment does not describe one of the app's own prompt bridges.
 * Never throws.
 */
export function runAskpassHelper(input: AskpassHelperInput): number {
  try {
    const platform = input.platform ?? process.platform;
    const pipe = input.env.OC_ASKPASS_PIPE;
    const token = input.env.OC_ASKPASS_TOKEN;
    // Only a pipe this app creates, named by this app: the helper connects nowhere else, whatever the environment says.
    if (!isAskpassPipePath(pipe, platform) || !isAskpassToken(token)) return 2;
    const answer = askBridgeSync(pipe, token, promptFrom(input.env));
    if (answer === undefined) return 1;
    const data = Buffer.from(answer + "\n", "utf8");
    try { (input.write ?? (bytes => writeAllSync(1, bytes)))(data); } finally { data.fill(0); }
    return 0;
  } catch { return 1; }
}
