/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type { IPty } from "@lydell/node-pty";
import { importRuntimeDep } from "@opencursor/core/runtimeDeps";
import { DESKTOP_LIMITS, type TerminalInfo } from "@opencursor/ui/shared/desktopApi";
import { fail, handle, int, listen, opts, optStr, resolveRoot, str, type IpcHost } from "./ipcCommon";
import { isRemoteRef } from "@opencursor/core/remote/ref";
import { getRemoteRuntime } from "@opencursor/core/remote/runtime";
import { buildTerminalSpawn } from "@opencursor/core/remote/terminal";
import { assertKnownRemoteRef } from "./ssh/remoteRoots";
import { toDesktopError } from "./ssh/errors";
import * as os from "node:os";
import { trustedExe } from "./trustedExe";
import { chunkText, discoverProfiles, FlowControl, OutputRing, shellEnvironment, TerminalRegistry, type ShellProfile } from "./terminalCore";

type PtyModule = typeof import("@lydell/node-pty");

interface Terminal {
  pty: IPty;
  info: TerminalInfo;
  ring: OutputRing;
  flow: FlowControl;
  pending: string;
  timer?: NodeJS.Timeout;
  host: IpcHost;
  /** Resolves once the shell has exited (immediately for one that already did). */
  exited: Promise<void>;
  markExited(): void;
}

const FLUSH_MS = 8;
const DISPOSE_GRACE_MS = 2000;
const registry = new TerminalRegistry<Terminal>(DESKTOP_LIMITS.terminalMax);
const watchedSenders = new Set<number>();
let ptyModule: Promise<PtyModule> | undefined;

/**
 * Dev builds resolve @lydell/node-pty from node_modules; packaged builds fall back to the pinned runtime download. An elevated process
 * takes neither unchecked: a bare-name lookup walks up into the user's home folder, and the download sits in a folder that normal
 * processes of the same user can write, so it only loads the pinned runtime after re-verifying it against the manifest.
 */
function loadPty(elevated = false): Promise<PtyModule> {
  const pick = (module: PtyModule): PtyModule => {
    const native = module as PtyModule & { default?: PtyModule };
    return typeof native.spawn === "function" ? native : native.default ?? native;
  };
  return ptyModule ??= (async () => {
    if (elevated) { const { importVerifiedRuntimeDep } = await import("./runtimeIntegrity"); return pick(await importVerifiedRuntimeDep<PtyModule>("@lydell/node-pty")); }
    try { return pick(await import("@lydell/node-pty")); }
    catch { return pick(await importRuntimeDep<PtyModule>("@lydell/node-pty")); }
  })().catch(error => {
    ptyModule = undefined; // retryable: the download may succeed later
    console.error("terminal runtime unavailable", error);
    if (error instanceof Error && error.name === "RuntimeIntegrityError") return fail("RUNTIME_UNAVAILABLE", "The terminal runtime failed its integrity check, so it was not loaded.");
    return fail("RUNTIME_UNAVAILABLE", "The terminal runtime could not be loaded. Check your network connection and try again.");
  });
}

function emit(terminal: Terminal, channel: string, payload: unknown): void {
  try { terminal.host.send(channel, payload); } catch { /* window is closing */ }
}
function flush(terminal: Terminal): void {
  if (terminal.timer) { clearTimeout(terminal.timer); terminal.timer = undefined; }
  if (!terminal.pending) return;
  const data = terminal.pending;
  terminal.pending = "";
  for (const chunk of chunkText(data, DESKTOP_LIMITS.terminalChunkChars)) {
    emit(terminal, "desktop:terminal:data", { id: terminal.info.id, data: chunk });
    if (terminal.flow.sent(chunk.length)) { try { terminal.pty.pause(); } catch { /* exited */ } }
  }
}
function schedule(terminal: Terminal): void {
  if (terminal.pending.length >= DESKTOP_LIMITS.terminalChunkChars) { flush(terminal); return; }
  terminal.timer ??= setTimeout(() => flush(terminal), FLUSH_MS);
}
/**
 * Always kills the pty, even when the shell exited on its own: on Windows that is what releases the
 * headless conhost.exe of a finished ConPTY session. Resolves when the shell is gone.
 */
function destroy(id: string, terminal: Terminal): Promise<void> {
  if (terminal.timer) clearTimeout(terminal.timer);
  terminal.timer = undefined; terminal.pending = "";
  registry.remove(id);
  const wasAlive = terminal.info.alive;
  terminal.info.alive = false;
  try { terminal.pty.kill(); } catch { /* already gone */ }
  if (!wasAlive) terminal.markExited();
  return terminal.exited;
}
function killOwned(owner: number): void {
  for (const entry of registry.all()) if (entry.owner === owner) void destroy(entry.id, entry.value);
}

let disposing: Promise<void> | undefined;
/**
 * Kills every terminal and waits (up to `graceMs`) for the shells to exit, so the process does not
 * tear down while ConPTY is still closing (that aborts the app with 0xC0000409 on Windows).
 */
export function disposeTerminals(graceMs = DISPOSE_GRACE_MS): Promise<void> {
  return disposing ??= (async () => {
    const pending = registry.all().map(entry => destroy(entry.id, entry.value));
    registry.clear();
    if (!pending.length) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(pending), new Promise<void>(resolve => { timer = setTimeout(resolve, graceMs); timer.unref(); })]);
    if (timer) clearTimeout(timer);
  })().finally(() => { disposing = undefined; });
}

const dims = (o: Record<string, unknown>) => ({
  cols: int(o.cols, "cols", DESKTOP_LIMITS.terminalCols[0], DESKTOP_LIMITS.terminalCols[1]),
  rows: int(o.rows, "rows", DESKTOP_LIMITS.terminalRows[0], DESKTOP_LIMITS.terminalRows[1]),
});

export function registerTerminalApi(host: IpcHost): void {
  let profileCache: Promise<ShellProfile[]> | undefined;
  const profiles = () => profileCache ??= discoverProfiles();

  handle(host, "desktop:terminal:profiles", async () => (await profiles()).map(({ id, label }) => ({ id, label })));
  handle(host, "desktop:terminal:list", event => registry.list(event.sender.id).map(terminal => ({ ...terminal.info })));

  handle(host, "desktop:terminal:create", async (event, raw) => {
    const o = opts(raw);
    const { cols, rows } = dims(o);
    // A remote workspace opens `ssh -tt` in a local pty; the host's shell runs in the remote folder.
    let remote: Awaited<ReturnType<typeof buildTerminalSpawn>> | undefined;
    let hostTerminalId: string | undefined;
    if (isRemoteRef(o.root)) {
      const rt = getRemoteRuntime();
      if (!rt) return fail("RUNTIME_UNAVAILABLE", "SSH is not available");
      try { remote = await buildTerminalSpawn(rt, assertKnownRemoteRef(o.root)); } catch (e) { throw toDesktopError(e); }
    } else if (typeof o.hostId === "string") {
      // "Host terminal (no folder)": the host's home directory, not tied to any session or workspace.
      const rt = getRemoteRuntime();
      if (!rt) return fail("RUNTIME_UNAVAILABLE", "SSH is not available");
      const hostId = o.hostId;
      if (!/^(cfg|saved):[!-~]{1,200}$/.test(hostId) || !rt.targetFor(hostId)) return fail("NOT_FOUND", "That SSH host is no longer configured");
      try { remote = await buildTerminalSpawn(rt, { hostId }); hostTerminalId = hostId; } catch (e) { throw toDesktopError(e); }
    }
    const available = remote ? [] : await profiles();
    const wanted = optStr(o.profile, "profile", 40);
    const profile = remote ? { id: remote.id, label: remote.label, file: remote.file, args: remote.args } : wanted ? available.find(item => item.id === wanted) : available[0];
    if (!profile) fail("BAD_ARGUMENT", wanted ? "Unknown shell profile" : "No shell is available");
    const cwd = remote ? os.homedir() : await resolveRoot(host, o.root);
    if (registry.count(event.sender.id) >= DESKTOP_LIMITS.terminalMax) fail("LIMIT", `At most ${DESKTOP_LIMITS.terminalMax} terminals can be open`);
    const pty = await loadPty(host.isElevated());
    let created: { id: string; value: Terminal };
    try {
      created = registry.create(event.sender.id, id => {
        const tty = pty.spawn(trustedExe(profile.file), profile.args, { name: "xterm-256color", cols, rows, cwd, env: remote ? { ...shellEnvironment(process.env), ...remote.env } : shellEnvironment(process.env) });
        let markExited!: () => void;
        const exited = new Promise<void>(resolve => { markExited = resolve; });
        return {
          pty: tty, host, exited, markExited, ring: new OutputRing(DESKTOP_LIMITS.terminalBufferChars), flow: new FlowControl(DESKTOP_LIMITS.terminalHighWater, DESKTOP_LIMITS.terminalLowWater), pending: "",
          info: { id, title: profile.label, profile: profile.id, cwd, cols, rows, alive: true, createdAt: Date.now(), ...(hostTerminalId ? { hostId: hostTerminalId } : {}) },
        };
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("[")) throw error;
      console.error("terminal spawn failed", error);
      return fail("INTERNAL", `Could not start ${profile.label}`);
    }
    const terminal = created.value;
    terminal.pty.onData(data => { terminal.ring.append(data); terminal.pending += data; schedule(terminal); });
    terminal.pty.onExit(({ exitCode, signal }) => {
      flush(terminal);
      terminal.info.alive = false; terminal.info.exitCode = exitCode;
      terminal.markExited();
      if (registry.find(created.id, event.sender.id)) emit(terminal, "desktop:terminal:exit", { id: created.id, exitCode, ...(signal ? { signal } : {}) });
    });
    if (!watchedSenders.has(event.sender.id)) {
      const owner = event.sender.id;
      watchedSenders.add(owner);
      event.sender.once("destroyed", () => { watchedSenders.delete(owner); killOwned(owner); });
    }
    return { ...terminal.info };
  });

  handle(host, "desktop:terminal:attach", (event, raw) => {
    const o = opts(raw);
    const terminal = registry.get(o.id, event.sender.id);
    const { cols, rows } = dims(o);
    if (terminal.info.alive) { try { terminal.pty.resize(cols, rows); terminal.info.cols = cols; terminal.info.rows = rows; } catch { /* exited */ } }
    // Everything not yet sent is part of the replay, so it must not also be sent as an event.
    if (terminal.timer) { clearTimeout(terminal.timer); terminal.timer = undefined; }
    terminal.pending = "";
    if (terminal.flow.reset() && terminal.info.alive) { try { terminal.pty.resume(); } catch { /* exited */ } }
    return { info: { ...terminal.info }, buffer: terminal.ring.snapshot() };
  });

  handle(host, "desktop:terminal:kill", (event, id) => {
    const terminal = registry.find(id, event.sender.id);
    if (terminal) void destroy(str(id, "id", 40), terminal);
  });

  listen(host, "desktop:terminal:write", (event, id, data) => {
    const terminal = registry.find(id, event.sender.id);
    if (!terminal || !terminal.info.alive) return;
    // Keystrokes may legitimately contain NUL (xterm sends it for Ctrl+Space and Ctrl+@), so only type and size are checked.
    if (typeof data !== "string" || data.length > DESKTOP_LIMITS.terminalWriteChars) fail("BAD_ARGUMENT", "data must be a string of limited length");
    if (data) terminal.pty.write(data);
  });
  listen(host, "desktop:terminal:resize", (event, id, cols, rows) => {
    const terminal = registry.find(id, event.sender.id);
    if (!terminal || !terminal.info.alive) return;
    const c = int(cols, "cols", DESKTOP_LIMITS.terminalCols[0], DESKTOP_LIMITS.terminalCols[1]);
    const r = int(rows, "rows", DESKTOP_LIMITS.terminalRows[0], DESKTOP_LIMITS.terminalRows[1]);
    try { terminal.pty.resize(c, r); terminal.info.cols = c; terminal.info.rows = r; } catch { /* exited */ }
  });
  listen(host, "desktop:terminal:ack", (event, id, chars) => {
    const terminal = registry.find(id, event.sender.id);
    if (!terminal) return;
    if (terminal.flow.ack(int(chars, "chars", 0, 100_000_000)) && terminal.info.alive) { try { terminal.pty.resume(); } catch { /* exited */ } }
  });
}
