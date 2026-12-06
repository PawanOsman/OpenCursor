/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeRequest, HELPER_BOOTSTRAP, HELPER_CSHARP, helperScript, HelperClient, splitLines, type ChildLike } from "./windowsHelper";

type Req = { id: number; op: string; a?: Record<string, unknown> };

class FakeChild extends EventEmitter implements ChildLike {
  pid = 4242;
  killed = false;
  written: string[] = [];
  /** The first stdin line: the helper script (UTF-8, base64) that the PowerShell bootstrap reads. Not a request, so it is kept out of `written`. */
  scriptLine?: string;
  readonly stdout = new EventEmitter() as ChildLike["stdout"] & EventEmitter;
  readonly stderr = new EventEmitter() as ChildLike["stderr"] & EventEmitter;
  readonly stdin = {
    write: (chunk: string, cb?: (e?: Error | null) => void) => {
      if (this.scriptLine === undefined) { this.scriptLine = chunk; cb?.(); return true; }
      this.written.push(chunk); for (const line of chunk.split("\n").filter(Boolean)) this.onRequest(JSON.parse(line) as Req); cb?.(); return true;
    },
    end: () => undefined,
    on: () => undefined,
  };
  constructor(private readonly respond: (req: Req, child: FakeChild) => void, ready: unknown = { ready: true, v: 1, elevated: false, dpi: true }) {
    super();
    if (ready) setTimeout(() => this.reply(ready), 0);
  }
  onRequest(req: Req): void { this.respond(req, this); }
  reply(message: unknown): void { this.stdout.emit("data", `${JSON.stringify(message)}\n`); }
  kill(): void { this.killed = true; setTimeout(() => this.emit("exit", 1), 0); }
}

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-helper-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const client = (spawn: () => FakeChild, extra: Partial<ConstructorParameters<typeof HelperClient>[0]> = {}) =>
  new HelperClient({ dir, script: "# test", powershell: "powershell.exe", spawn: () => spawn(), ...extra });

describe("encodeRequest", () => {
  it("is one ASCII-only JSON line", () => {
    const line = encodeRequest(7, "type", { b64: "AAA=", note: "héllo 中文 😀" });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7f]*$/.test(line)).toBe(true);
    expect(JSON.parse(line)).toEqual({ id: 7, op: "type", a: { b64: "AAA=", note: "héllo 中文 😀" } });
    expect(JSON.parse(encodeRequest(1, "quit", undefined))).toEqual({ id: 1, op: "quit" });
  });
});

describe("splitLines", () => {
  it("returns complete lines and keeps the partial tail", () => {
    expect(splitLines("", "a\nb\nc")).toEqual({ lines: ["a", "b"], rest: "c" });
    expect(splitLines("c", "d\r\n\r\ne\n")).toEqual({ lines: ["cd", "e"], rest: "" });
  });
  it("rejects an over-long line", () => {
    expect(splitLines("", "x".repeat(5 * 1024 * 1024))).toBeNull();
  });
});

describe("helper script", () => {
  it("embeds the C# in a literal here-string and starts the loop", () => {
    const script = helperScript();
    expect(script).toContain("@'");
    expect(script).toMatch(/\r\n'@\r\n/);
    expect(script).toContain("[OcHelper]::Run()");
    expect(HELPER_CSHARP).not.toContain("'@");
  });
  it("keeps an abort as a latch that only reset clears, and resolves UWP apps behind ApplicationFrameHost", () => {
    expect(HELPER_CSHARP).toContain('if (op == "reset") { Aborted = false;');
    expect(HELPER_CSHARP).toContain("if (Aborted && IsInputOp(op))");
    // the old behaviour cleared the latch whenever the next request was dequeued
    expect(HELPER_CSHARP).not.toMatch(/Aborted = false;s*try {/);
    expect(HELPER_CSHARP).toContain("EnumChildWindows");
    expect(HELPER_CSHARP).toContain("applicationframehost.exe");
  });
  it("has a read-only GDI capture op that is not an input op, loads System.Drawing and paints masks black before encoding", () => {
    const script = helperScript();
    expect(script).toContain("Add-Type -AssemblyName System.Drawing");
    expect(script).toContain("-ReferencedAssemblies System.Web.Extensions,System.Drawing");
    expect(HELPER_CSHARP).toContain('case "capture": return CaptureScreen(a);');
    expect(HELPER_CSHARP).toMatch(/case "move": case "glide": case "button": case "drag": case "wheel": case "type": case "keys": case "focus": return true;/);
    expect(HELPER_CSHARP).not.toMatch(/IsInputOp[^\n]*capture/);
    // masks and unshared areas are black in the bitmap before the JPEG is produced
    expect(HELPER_CSHARP.indexOf("FillRectangle(Brushes.Black")).toBeLessThan(HELPER_CSHARP.indexOf("JpegBase64(scaled"));
    expect(HELPER_CSHARP).toContain("0x40CC0020");
    expect(HELPER_CSHARP).not.toContain("`");
  });
  it("implements every protocol op", () => {
    for (const op of ["hello", "cursor", "move", "glide", "button", "drag", "wheel", "type", "keys", "releaseAll", "windows", "windowAt", "foreground", "focus", "focusedPassword", "desktopState", "capture", "abort", "reset", "quit"]) {
      expect(HELPER_CSHARP).toContain(`"${op}"`);
    }
    for (const api of ["SendInput", "SetCursorPos", "GetCursorPos", "EnumWindows", "SetProcessDpiAwarenessContext", "OpenInputDesktop", "AttachThreadInput", "QueryFullProcessImageName"]) {
      expect(HELPER_CSHARP).toContain(api);
    }
    expect(HELPER_CSHARP).toContain("4u | (up ? 2u : 0u)");
  });
  it("reads its requests through Console.In, the reader the stdin bootstrap already used, and never from its own file", () => {
    expect(HELPER_CSHARP).toContain("Console.In.ReadLine()");
    expect(HELPER_CSHARP).not.toContain("OpenStandardInput");
    expect(HELPER_CSHARP).not.toMatch(/new StreamReader\(Console/);
    const script = helperScript();
    for (const forbidden of ["$PSScriptRoot", "$MyInvocation", "Read-Host", "$input"]) expect(script, forbidden).not.toContain(forbidden);
  });
  it("treats a password check that times out or throws as a password field (fail closed)", () => {
    const start = HELPER_CSHARP.indexOf("static bool PasswordFocused()");
    const body = HELPER_CSHARP.slice(start, HELPER_CSHARP.indexOf("static bool InitDpi()", start));
    expect(body).toMatch(/catch \(Exception\) \{ result = true; \}/);
    expect(body).toMatch(/if \(!t\.Join\(1500\)\) return true;/);
    expect(body).not.toMatch(/return false;/);
  });
  it("reports the full image path of each window next to its basename", () => {
    expect(HELPER_CSHARP).toMatch(/full = sb\.ToString\(\); exe = Path\.GetFileName\(full\)\.ToLowerInvariant\(\)/);
    expect(HELPER_CSHARP).toContain('new string[] { exe, el, full }');
    expect(HELPER_CSHARP).toMatch(/"exe", pi\[0\], "path", pi\[2\]/);
  });
  it("names the UAC work directory with 128 random bits and sweeps only owned, non-reparse leftovers", () => {
    expect(HELPER_CSHARP).toMatch(/"OcUac-" \+ BitConverter\.ToString\(rnd\)\.Replace\("-", ""\)\.ToLowerInvariant\(\)\);/);
    expect(HELPER_CSHARP).not.toMatch(/"OcUac-" \+ [^;]*Substring\(0, 16\)/);
    const sweep = HELPER_CSHARP.slice(HELPER_CSHARP.indexOf('GetDirectories(baseDir, "OcUac-*")'));
    const deleteAt = sweep.indexOf("Directory.Delete(d, true)");
    expect(deleteAt).toBeGreaterThan(0);
    const before = sweep.slice(0, deleteAt);
    expect(before).toContain("FileAttributes.ReparsePoint");
    expect(before).toContain("WellKnownSidType.BuiltinAdministratorsSid");
    expect(before).toContain("WellKnownSidType.LocalSystemSid");
    expect(before).toContain("GetOwner(typeof(System.Security.Principal.SecurityIdentifier))");
  });
});

describe("HelperClient protocol", () => {
  it("starts on the first request, sends the script on stdin and matches responses by id", async () => {
    let child!: FakeChild;
    const c = client(() => (child = new FakeChild((req, ch) => ch.reply({ id: req.id, ok: true, x: 10, y: 20, op: req.op }))));
    const r = await c.request<{ x: number; y: number }>("cursor");
    expect(r.x).toBe(10);
    expect(Buffer.from(child.scriptLine!.trim(), "base64").toString("utf8")).toBe("# test");
    expect(c.info).toEqual({ v: 1, elevated: false, dpi: true });
    await c.dispose();
  });

  it("never executes from a file: constant -EncodedCommand bootstrap, script as the first stdin line", async () => {
    const launches: { file: string; args: string[] }[] = [];
    const script = "Write-Output 'héllo 中文 😀'\r\n# multi-line\r\n";
    let child!: FakeChild;
    const c = new HelperClient({
      dir, script, powershell: "powershell.exe",
      spawn: (file, args) => { launches.push({ file, args }); return (child = new FakeChild((req, ch) => ch.reply({ id: req.id, ok: true }))); },
    });
    await c.request("cursor");
    const { file, args } = launches[0];
    expect(file).toBe("powershell.exe");
    expect(args).not.toContain("-File");
    expect(args.join(" ")).not.toMatch(/\.ps1/i);
    expect(args.slice(0, 5)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"]);
    const at = args.indexOf("-EncodedCommand");
    expect(at).toBe(args.length - 2);
    // the command is the constant bootstrap (UTF-16LE base64), independent of the script text
    expect(Buffer.from(args[at + 1], "base64").toString("utf16le")).toBe(HELPER_BOOTSTRAP);
    expect(HELPER_BOOTSTRAP).toContain("[Console]::In.ReadLine()");
    expect(HELPER_BOOTSTRAP).toContain("[scriptblock]::Create(");
    // the first stdin write is exactly one line: the script, base64 of its UTF-8 bytes
    expect(child.scriptLine!.endsWith("\n")).toBe(true);
    expect(child.scriptLine!.indexOf("\n")).toBe(child.scriptLine!.length - 1);
    expect(Buffer.from(child.scriptLine!.slice(0, -1), "base64").toString("utf8")).toBe(script);
    // requests only follow after the script line, and nothing was written to the data directory
    expect(child.written.map(w => (JSON.parse(w) as Req).op)).toEqual(["cursor"]);
    expect(await fs.readdir(dir)).toEqual([]);
    await c.dispose();
  });

  it("sends the script again as the first stdin line when the helper is restarted", async () => {
    const children: FakeChild[] = [];
    const c = client(() => { const ch = new FakeChild((req, child) => { if (children.length === 1) child.emit("exit", 1); else child.reply({ id: req.id, ok: true }); }); children.push(ch); return ch; });
    await c.request("windows", undefined, { idempotent: true });
    expect(children).toHaveLength(2);
    for (const ch of children) expect(Buffer.from(ch.scriptLine!.trim(), "base64").toString("utf8")).toBe("# test");
    await c.dispose();
  });

  it("a start failure when stdin cannot be written is reported, not hung", async () => {
    const c = client(() => {
      const child = new FakeChild(() => undefined, null);
      child.stdin.write = () => { throw new Error("EPIPE"); };
      return child;
    });
    await expect(c.ensure()).rejects.toMatchObject({ code: "DRIVER", message: expect.stringMatching(/Cannot start PowerShell: EPIPE/) });
    expect(c.running).toBe(false);
  });

  // The real thing, on the machines that have it: PowerShell must run the stdin-delivered script, and the script must read the next line from the same reader as the bootstrap.
  it.runIf(process.platform === "win32")("real powershell.exe: runs the script from stdin and the script reads the next line from the same reader", async () => {
    const { spawn } = await import("node:child_process");
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = "[Console]::Out.WriteLine('first'); $next = [Console]::In.ReadLine(); [Console]::Out.WriteLine('got:' + $next); exit 0";
    const encoded = Buffer.from(HELPER_BOOTSTRAP, "utf16le").toString("base64");
    const child = spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    const watchers: Array<() => void> = [];
    child.stdout.on("data", chunk => { out += String(chunk); watchers.forEach(check => check()); });
    const waitFor = (text: string) => new Promise<void>(resolve => {
      const check = () => { if (out.includes(text)) resolve(); };
      watchers.push(check);
      child.on("exit", () => resolve());
      check();
    });
    try {
      const first = waitFor("first");
      child.stdin.write(Buffer.from(script, "utf8").toString("base64") + "\n");
      await first;
      const second = waitFor("got:");
      child.stdin.write("second-line\n");
      await second;
    } finally { child.kill(); }
    expect(out.split(/\r?\n/).filter(Boolean)).toEqual(["first", "got:second-line"]);
  }, 30_000);

  it("serialises requests: one in flight at a time, in order", async () => {
    const seen: string[] = [];
    const pendingReplies: (() => void)[] = [];
    const c = client(() => new FakeChild((req, child) => { seen.push(req.op); pendingReplies.push(() => child.reply({ id: req.id, ok: true })); }));
    const a = c.request("move", { x: 1, y: 2 });
    const b = c.request("move", { x: 3, y: 4 });
    await new Promise(r => setTimeout(r, 40));
    expect(seen).toEqual(["move"]);
    pendingReplies[0]();
    await a;
    await new Promise(r => setTimeout(r, 20));
    expect(seen).toEqual(["move", "move"]);
    pendingReplies[1]();
    await b;
    await c.dispose();
  });

  it("handles responses split across chunks and several responses in one chunk", async () => {
    const c = client(() => new FakeChild((req, child) => {
      const text = `${JSON.stringify({ id: req.id, ok: true, value: "x".repeat(50) })}\n`;
      child.stdout.emit("data", text.slice(0, 20));
      child.stdout.emit("data", text.slice(20));
    }));
    expect((await c.request<{ value: string }>("cursor")).value).toHaveLength(50);
    await c.dispose();
  });

  it("maps helper failures to ComputerError codes", async () => {
    const c = client(() => new FakeChild((req, child) => child.reply({ id: req.id, ok: false, code: "NOT_FOUND", error: "gone" })));
    await expect(c.request("focus", { id: "0x1" })).rejects.toMatchObject({ code: "NOT_FOUND", message: "gone" });
    const c2 = client(() => new FakeChild((req, child) => child.reply({ id: req.id, ok: false, code: "WEIRD", error: "x" })));
    await expect(c2.request("cursor")).rejects.toMatchObject({ code: "DRIVER" });
    await c.dispose(); await c2.dispose();
  });

  it("times out, kills the helper and restarts it for the next request", async () => {
    let spawned = 0;
    const children: FakeChild[] = [];
    const c = client(() => {
      spawned++;
      const child = new FakeChild((req, ch) => { if (spawned > 1) ch.reply({ id: req.id, ok: true }); });
      children.push(child);
      return child;
    });
    await expect(c.request("cursor", undefined, { timeoutMs: 60 })).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(children[0].killed).toBe(true);
    await c.request("cursor");
    expect(spawned).toBe(2);
    expect(c.restarts).toBe(1);
    await c.dispose();
  });

  it("retries an idempotent request once after a crash, but never an input request", async () => {
    let spawned = 0;
    const mk = () => client(() => {
      spawned++;
      const n = spawned;
      return new FakeChild((req, child) => { if (n % 2 === 1) child.emit("exit", 1); else child.reply({ id: req.id, ok: true, n }); });
    });
    const c = mk();
    const r = await c.request<{ n: number }>("windows", undefined, { idempotent: true });
    expect(r.n).toBe(2);
    await c.dispose();
    spawned = 0;
    const c2 = mk();
    await expect(c2.request("button", { b: "left", act: "click" })).rejects.toMatchObject({ code: "DRIVER" });
    await c2.dispose();
  });

  it("treats a write to a dead helper (EPIPE) like a crash: restart and retry idempotent requests", async () => {
    let spawned = 0;
    const c = client(() => {
      spawned++;
      const child = new FakeChild((req, ch) => ch.reply({ id: req.id, ok: true, n: spawned }));
      if (spawned === 1) child.stdin.write = (_chunk: string, cb?: (e?: Error | null) => void) => { cb?.(new Error("write EPIPE")); return false; };
      return child;
    });
    const r = await c.request<{ n: number }>("windows", undefined, { idempotent: true });
    expect(r.n).toBe(2);
    expect(c.restarts).toBe(1);
    await c.dispose();
  });

  it("fails startup clearly when the helper never signals ready", async () => {
    const c = client(() => new FakeChild(() => undefined, null), { readyTimeoutMs: 50 });
    await expect(c.ensure()).rejects.toMatchObject({ code: "DRIVER", message: expect.stringMatching(/did not start/) });
    expect(c.lastError).toMatch(/did not start/);
  });

  it("fails startup when the process exits early and reports stderr", async () => {
    const c = client(() => {
      const child = new FakeChild(() => undefined, null);
      setTimeout(() => { child.stderr.emit("data", "Add-Type : compile error"); child.emit("exit", 1); }, 5);
      return child;
    });
    await expect(c.ensure()).rejects.toMatchObject({ message: expect.stringMatching(/compile error/) });
  });

  it("abort is written immediately, even while another request is in flight", async () => {
    let child!: FakeChild;
    const c = client(() => (child = new FakeChild(() => undefined)));
    const slow = c.request("drag", { x0: 0 }, { timeoutMs: 1000 });
    await new Promise(r => setTimeout(r, 30));
    c.abort();
    const ops = child.written.map(w => (JSON.parse(w) as Req).op);
    expect(ops).toEqual(["drag", "abort"]);
    child.reply({ id: 1, ok: false, code: "STOPPED", error: "stopped" });
    await expect(slow).rejects.toMatchObject({ code: "STOPPED" });
    await c.dispose();
  });

  it("reset clears the abort latch and is a no-op while the helper is not running", async () => {
    const spawned: FakeChild[] = [];
    const c = client(() => { const ch = new FakeChild((req, child) => child.reply({ id: req.id, ok: true })); spawned.push(ch); return ch; });
    await c.reset();
    expect(spawned).toHaveLength(0);
    await c.request("cursor");
    await c.reset();
    expect(spawned[0].written.map(w => (JSON.parse(w) as Req).op)).toEqual(["cursor", "reset"]);
    await c.dispose();
  });

  it("dispose during start never leaves a helper process or script file behind", async () => {
    const spawned: FakeChild[] = [];
    const c = client(() => { const ch = new FakeChild((req, child) => child.reply({ id: req.id, ok: true })); spawned.push(ch); return ch; });
    const starting = c.ensure();
    const disposing = c.dispose();
    await expect(starting).rejects.toMatchObject({ code: "DRIVER" });
    await disposing;
    expect(spawned).toHaveLength(0);
    await expect(fs.stat(path.join(dir, "helper.ps1"))).rejects.toBeTruthy();
    await expect(c.ensure()).rejects.toMatchObject({ code: "DRIVER" });
  });

  it("dispose sends quit, kills a stubborn child and leaves no script file", async () => {
    let child!: FakeChild;
    const c = client(() => (child = new FakeChild((req, ch) => ch.reply({ id: req.id, ok: true }))), { killTree: pid => { expect(pid).toBe(4242); } });
    await c.request("cursor");
    await c.dispose();
    expect(child.written.some(w => (JSON.parse(w) as Req).op === "quit")).toBe(true);
    expect(child.killed).toBe(true);
    await expect(fs.stat(path.join(dir, "helper.ps1"))).rejects.toBeTruthy();
    await expect(c.request("cursor")).rejects.toMatchObject({ code: "DRIVER" });
  });
});
