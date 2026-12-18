/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Shell review mode follow-ups: the directory a shell session remembers after `cd`, search patterns that are not paths,
// and the approval subject of CallMcpTool.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("vscode", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} }, workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }, Uri: {} }));
import { DEFAULT_APPROVAL, evaluateApproval, deniedSubject, type ApprovalPolicy } from "./approvalPolicy";
import { applyCwdSideEffect, bgShells, disposeShellSession, getShellSession, registerShellJob, shellSessionCwds, type BgShell } from "./tools/shared";
import { mcpManager, mcpServerTags, providerSafeMcpName } from "../integrations/mcpClient";
import { qualifiedMcpToolName } from "./loop";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
const allowAll = (): ApprovalPolicy => Object.fromEntries(Object.keys(DEFAULT_APPROVAL).map((k) => [k, { mode: "allow", allowlist: [], denylist: [] }])) as unknown as ApprovalPolicy;
const shell = (mode: "allow" | "ask" | "review" | "deny", allowlist: string[] = [], denylist: string[] = []): ApprovalPolicy => ({ ...allowAll(), shell: { mode, allowlist, denylist } });
const review = shell("review");
const run = (command: string, root?: string, shellCwds?: string[], extra: Record<string, unknown> = {}, tool = "Shell") =>
  evaluateApproval(review, tool, tool === "WriteStdin" ? { chars: command } : { command, ...extra }, root, shellCwds ? { shellCwds } : undefined);
function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...original, value: platform });
  try { return fn(); } finally { Object.defineProperty(process, "platform", original); }
}
const bothShells = (fn: () => void) => { for (const platform of ["linux", "win32"] as const) withPlatform(platform, fn); };
const workspace = () => { const root = mkdtempSync(join(tmpdir(), "oc-shellreview-")); roots.push(root); mkdirSync(join(root, ".git")); return root; };
const plantBareRepo = (dir: string) => { mkdirSync(join(dir, "objects"), { recursive: true }); mkdirSync(join(dir, "refs")); writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n"); };

describe("review mode judges a Shell command from the directory its session remembers", () => {
  it("asks for git once a session has changed into a directory that looks like a bare repository", () => {
    const root = workspace();
    const planted = join(root, "docs");
    plantBareRepo(planted);
    expect(run("git status", root)).toBe("allow");
    expect(run("git status", root, [])).toBe("allow");
    expect(run("git status", root, [planted])).toBe("ask");
    expect(run("git log --oneline | head -3", root, [planted])).toBe("ask");
    expect(run("git status", root, ["docs"])).toBe("ask"); // a relative directory is read against the workspace root
    expect(run("git status", root, [root, planted])).toBe("ask"); // any session of the conversation may be the one asking
  });

  it("still allows git from an ordinary sub-directory, and plain read-only commands from the planted one", () => {
    const root = workspace();
    const sub = join(root, "packages", "a");
    mkdirSync(sub, { recursive: true });
    const planted = join(root, "docs");
    plantBareRepo(planted);
    expect(run("git status", root, [sub])).toBe("allow");
    expect(run("git diff --stat", root, [root])).toBe("allow");
    expect(run("ls -la", root, [planted])).toBe("allow");
    expect(run("cat a.txt", root, [planted])).toBe("allow");
  });

  it("an explicit working_directory decides alone: the remembered directory is not where that call runs", () => {
    const root = workspace();
    mkdirSync(join(root, "src"));
    const planted = join(root, "docs");
    plantBareRepo(planted);
    expect(run("git status", root, [planted], { working_directory: "src" })).toBe("allow");
    expect(run("git status", root, [join(root, "src")], { working_directory: "docs" })).toBe("ask");
  });

  it("allows nothing by its text when the remembered directory is outside the workspace", () => {
    const root = workspace();
    const outside = mkdtempSync(join(tmpdir(), "oc-shellreview-out-")); roots.push(outside);
    for (const command of ["ls", "cat notes.txt", "rg foo", "git status", "pwd"]) {
      expect(run(command, root), command).toBe("allow");
      expect(run(command, root, [outside]), command).toBe("ask");
      expect(run(command, root, [join(root, "..")]), command).toBe("ask");
    }
    // An inside directory next to an outside one does not help: every candidate must be inside.
    expect(run("ls", root, [root, outside])).toBe("ask");
  });

  it("only moves Shell calls: other shell-type tools and other modes are unchanged", () => {
    const root = workspace();
    const outside = mkdtempSync(join(tmpdir(), "oc-shellreview-out-")); roots.push(outside);
    expect(run("ls", root, [outside], {}, "WriteStdin")).toBe("allow");
    expect(evaluateApproval(shell("allow"), "Shell", { command: "node x.js" }, root, { shellCwds: [outside] })).toBe("allow");
    expect(evaluateApproval(shell("ask"), "Shell", { command: "ls" }, root, { shellCwds: [root] })).toBe("ask");
    expect(evaluateApproval(shell("review", ["ls"]), "Shell", { command: "ls" }, root, { shellCwds: [outside] })).toBe("allow"); // the user's own allow rule
    expect(evaluateApproval(shell("review", [], ["git status"]), "Shell", { command: "git status" }, root, { shellCwds: [outside] })).toBe("deny");
    expect(deniedSubject(shell("review", [], ["git status"]), "Shell", { command: "ls && git status" }, root, { shellCwds: [outside] })).toBe("git status");
  });

  it("reads the remembered directory of a conversation's sessions without running anything", async () => {
    const root = workspace();
    const planted = join(root, "docs");
    plantBareRepo(planted);
    const key = `run_test_${Math.random().toString(36).slice(2)}`;
    const session = getShellSession(key, root);
    expect(shellSessionCwds("conv-a")).toEqual([]); // no command yet: the workspace root, which the policy always considers
    const job: BgShell = { id: `job_${key}`, ownerKey: "conv-a", sessionKey: key, command: "cd docs", output: "", outputChars: 0, done: false, exitCode: null, startedAt: Date.now(), status: "running", cwd: root } as BgShell;
    try {
      await registerShellJob(job);
      expect(shellSessionCwds("conv-a")).toEqual([root]);
      expect(run("git status", root, shellSessionCwds("conv-a"))).toBe("allow");
      applyCwdSideEffect(session, "cd docs", root);
      expect(shellSessionCwds("conv-a")).toEqual([planted]);
      expect(shellSessionCwds("conv-b")).toEqual([]);
      expect(shellSessionCwds(undefined)).toEqual([]);
      expect(run("git status", root, shellSessionCwds("conv-a"))).toBe("ask");
      expect(run("git status", root, shellSessionCwds("conv-b"))).toBe("allow");
    } finally {
      job.done = true;
      bgShells.delete(job.id);
      await disposeShellSession(key);
    }
    expect(shellSessionCwds("conv-a")).toEqual([]); // the run ended
  });
});

describe("review mode: a search pattern or a format string is not a path", () => {
  it.each([
    "rg \"/api\" src", "rg \"// TODO\" src", "grep -n \"/v1/\" file.ts", "git log --format=%H", "git log --pretty=format:%h",
    "rg -e \"/api\" src", "rg --regexp=/api src", "rg -i -C3 \"/api\" src", "rg -e/api src", "rg -tts \"/api\" src", "rg --hidden -g \"*.ts\" \"/api\" src",
    "grep -rn -e \"/v1/\" src", "grep -rn --include=*.ts \"/v1/\" src", "grep -- \"/x\" a.txt", "egrep \"^/usr\" a.txt", "fgrep \"~/x\" a.txt", "grep -C3 \"/v1/\" a.txt",
    "grep --color \"/v1/\" a.txt", "grep --color=always \"/v1/\" a.txt",
    "Select-String -Pattern \"/api\" -Path a.txt", "Select-String \"/api\" a.txt", "sls \"/api\" src\\a.ts", "Select-String -Path a.txt -Pattern \"/api\" -SimpleMatch",
    "Get-Content a.txt | Select-String \"/api\"", "findstr /s /c:\"/api\" *.ts", "findstr \"C:\\Users\" a.txt",
    "git log --format=\"%H /%an\" -5", "git log --pretty=format:\"%h %s\" | head -5", "git show --format=/%H HEAD", "git for-each-ref --format=~%s", "grep --color /v1/ a.txt",
    "rg \"/api\" src | head -5", "git log --format=%H && rg \"/api\" src",
  ])("allows %j", (command) => {
    bothShells(() => expect(run(command), command).toBe("allow"));
  });

  it.each([
    // the task's near misses
    "rg --pre ./x pattern", "rg --pre=./x \"/api\" src", "grep pattern /etc/passwd", "rg pattern ../outside",
    // only the pattern is exempt: every other operand is still a path
    "rg \"/api\" /etc", "rg \"/api\" src ../outside", "grep -n \"/v1/\" ~/.ssh/id_rsa", "grep \"/v1/\" \\\\h\\share\\x", "egrep x C:\\Windows\\win.ini",
    // a pattern given by option: no operand is one
    "rg -e x /etc/passwd", "rg -e x -e y /etc", "rg --regexp=x /etc/passwd", "rg --regexp x /etc/passwd", "grep -e x /etc/passwd", "grep -ie x /etc/passwd", "grep /etc/passwd -e x",
    "grep -e x -f -e /etc/passwd", "grep -e x --label -e /etc/passwd",
    // pattern and ignore files
    "grep -f /etc/patterns src", "grep -f ../p src", "rg -f ../p src", "rg --file=/etc/p src", "rg --file /etc/p src", "rg --ignore-file /etc/p foo src", "grep --exclude-from=/etc/p foo src",
    // listing forms have no pattern
    "rg --files /etc", "rg --type-list /etc",
    // an option whose value could swallow the pattern, or one that is not known: nothing is taken for a pattern
    "grep --color pat /etc/passwd", "grep --colour=auto pat /etc/passwd", "grep -C pat /etc/passwd", "grep --context pat /etc/passwd", "grep --no-such-flag /etc/passwd x", "grep --reg=x /etc/passwd", "rg -Q /etc/passwd x",
    "rg --no-such-flag /etc/passwd x", "rg -g /etc/x foo", "grep -m /etc/passwd x",
    // Select-String: quoted or abbreviated parameter names, arrays, a second positional
    "Select-String \"-Quiet\" C:\\Windows\\win.ini", "Select-String -\"Quiet\" C:\\Windows\\win.ini", "sls \"-Pattern\" C:\\secret -Include \" -Pattern \"",
    "Select-String -Path a.txt, C:\\Windows\\win.ini foo", "Select-String -Pat x C:\\secret", "Select-String -Pattern x C:\\Windows\\win.ini", "Select-String x C:\\Windows\\win.ini",
    "Select-String -Pattern:x C:\\secret", "Select-String -Pattern x -Pattern y C:\\secret", "Select-String -Path \\\\h\\share\\x -Pattern x", "sls -LiteralPath /etc/passwd x",
    // findstr
    "findstr foo C:\\Windows\\win.ini", "findstr /c:x C:\\secret", "findstr -c:x C:\\secret a.txt", "findstr /g:C:\\p foo", "findstr /s foo \\\\h\\share\\*.txt",
    // git: only the exact --format= / --pretty= word is exempt
    "git log --format=%H --output=x", "git log --form=/etc/x", "git -c core.pager=calc log --format=%H", "git show --format=%H /etc/passwd", "git log --format=%H ../x",
    "git log --format /etc/passwd", "git log --pretty=format:%h -- ~/x",
    // everything else that already asked
    "rg \"/api\" src > out.txt", "rg \"$(whoami)\" src", "grep -n \"/v1/\" file.ts; node x.js", "rg \"/api\" src | sh", "rg `id` src", "rg \"/api\" $HOME",
  ])("asks for %j", (command) => {
    bothShells(() => expect(run(command), command).toBe("ask"));
  });

  it("PowerShell reads a,b as two arguments: a word with a comma stays a path there", () => {
    for (const command of ["rg foo,/etc/passwd", "rg \"/api,/etc/passwd\"", "cat a.txt,C:\\Windows\\win.ini", "type src\\a.ts,\\\\h\\share\\x", "Get-Content a.txt,~/.ssh/id_rsa", "git log --format=%h,/etc/passwd"]) {
      withPlatform("win32", () => expect(run(command), command).toBe("ask"));
    }
    withPlatform("linux", () => expect(run("rg \"/api,/v1\" src")).toBe("allow"));
    bothShells(() => expect(run("rg \"a,b\" src")).toBe("allow"));
    bothShells(() => expect(run("cat a.txt,b.txt")).toBe("allow"));
    bothShells(() => expect(run("git log --format=%h,%an")).toBe("allow"));
  });

  it("the disk format command still asks; the --format option of a tool does not make a command risky", () => {
    for (const command of ["format C:", "format.com d: /q", "cmd /c format d:", "echo y | format d:", "Format-Volume -DriveLetter D"]) bothShells(() => expect(run(command), command).toBe("ask"));
    bothShells(() => expect(run("git branch --format=%(refname)")).toBe("ask")); // a group character: never read-only by its text
    bothShells(() => expect(run("git log --format=oneline")).toBe("allow"));
    bothShells(() => expect(run("git tag -l --format=%s")).toBe("allow"));
  });

  it("a backslash is read both ways: the two readings must name the same pattern", () => {
    bothShells(() => expect(run("rg \\-e /etc/passwd src")).toBe("ask"));
    bothShells(() => expect(run("grep a\\ b /etc/passwd")).toBe("ask"));
  });
});

describe("CallMcpTool is judged under the name the tool list gives its server", () => {
  const servers = ["github", "github.", "my server"];
  const tags = mcpServerTags(servers);
  const listed = [
    { server: "github", tool: "search" }, { server: "github.", tool: "search" }, { server: "my server", tool: "do.it" },
  ].map(({ server, tool }) => ({ qualifiedName: providerSafeMcpName(server, tool, undefined, tags.get(server)), server, tool: { name: tool, inputSchema: {} } }));
  const useList = () => vi.spyOn(mcpManager, "listTools").mockReturnValue(listed as unknown as ReturnType<typeof mcpManager.listTools>);
  const mcp = (allowlist: string[]): ApprovalPolicy => ({ ...DEFAULT_APPROVAL, mcp: { mode: "ask", allowlist, denylist: [] } });

  it("gives each of two servers with the same cleaned name its own subject", () => {
    useList();
    const keeper = qualifiedMcpToolName("github", "search");
    const tagged = qualifiedMcpToolName("github.", "search");
    expect(keeper).toBe("mcp__github__search");
    expect(tagged).toBe(`mcp__github_${tags.get("github.")}__search`);
    expect(tagged).not.toBe(keeper);
    expect(qualifiedMcpToolName(" github. ", " search ")).toBe(tagged);
    // An allow rule written for the first server does not cover the second one.
    expect(evaluateApproval(mcp(["mcp__github__*"]), keeper, {})).toBe("allow");
    expect(evaluateApproval(mcp(["mcp__github__*"]), tagged, {})).toBe("ask");
    expect(evaluateApproval(mcp(["mcp__github__search"]), tagged, {})).toBe("ask");
    expect(evaluateApproval(mcp([tagged]), tagged, {})).toBe("allow");
    expect(evaluateApproval(mcp([tagged]), keeper, {})).toBe("ask");
  });

  it("cleans the name the way the tool list does, and never borrows another server's tool", () => {
    useList();
    expect(qualifiedMcpToolName("my server", "do.it")).toBe("mcp__my_server__do_it");
    // Not in the list: the literal spelling, which no listed tool carries.
    const names = listed.map((entry) => entry.qualifiedName);
    for (const [server, tool] of [["GitHub", "search"], ["github", "missing"], ["github..", "search"], ["my_server", "do.it"], ["", "search"]]) {
      const name = qualifiedMcpToolName(server, tool);
      expect(name).toBe(`mcp__${server}__${tool}`);
      expect(names).not.toContain(name);
    }
    // The model may also pass the cleaned identifiers it sees in the tool list: that is the listed tool itself.
    expect(qualifiedMcpToolName("my_server", "do_it")).toBe("mcp__my_server__do_it");
  });

  it("falls back to the literal name when the registry cannot be read", () => {
    vi.spyOn(mcpManager, "listTools").mockImplementation(() => { throw new Error("down"); });
    expect(qualifiedMcpToolName("github.", "search")).toBe("mcp__github.__search");
  });
});
