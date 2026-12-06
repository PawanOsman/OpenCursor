/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SSH_SETTINGS, type SshReply } from "@opencursor/core/remote/messages";
import { SshPanel } from "./SshPanel";
import { emptyDraft, hostFromDraft, previewCommand, validateDraft } from "./sshModel";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

const hostsData = (over: Partial<Extract<SshReply, { type: "sshHostsData" }>> = {}): SshReply => ({
  type: "sshHostsData",
  config: [{ id: "cfg:work", source: "config", alias: "work", hostName: "work.example", user: "me", port: 22, sourceFile: "C:\\Users\\me\\.ssh\\config", line: 3 }],
  saved: [{ id: "saved:11111111-aaaa", alias: "prod", hostName: "10.0.0.5", user: "deploy", port: 2222, hostKeyPolicy: "ask", knownHostsMode: "user", createdAt: 1, updatedAt: 1 }],
  binary: { path: "C:\\Windows\\System32\\OpenSSH\\ssh.exe", version: "OpenSSH_for_Windows_9.5p1", override: false },
  configPath: "C:\\Users\\me\\.ssh\\config",
  settings: { ...DEFAULT_SSH_SETTINGS },
  status: { "saved:11111111-aaaa": { status: "connected", since: 1 } },
  platform: "win32",
  ...over,
});

const receive = (data: unknown) => act(() => { window.dispatchEvent(new MessageEvent("message", { data })); });
const posted = (type: string): any[] => vi.mocked(vscode.postMessage).mock.calls.map(([m]) => m as any).filter((m) => m.type === type);
const button = (text: string, scope: ParentNode = container) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
const byLabel = <T extends Element = HTMLInputElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`);
function type(field: HTMLInputElement | null, text: string) {
  expect(field).toBeTruthy();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  vi.mocked(vscode.postMessage).mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<SshPanel />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); document.body.innerHTML = ""; });

describe("SSH settings page", () => {
  it("asks the host for hosts on mount and lists config and saved hosts with their status", () => {
    expect(posted("sshHosts")).toHaveLength(1);
    receive(hostsData());
    expect(container.querySelector('[aria-label="SSH config hosts"]')?.textContent).toContain("work");
    const saved = container.querySelector('[aria-label="Saved hosts"]')!;
    expect(saved.textContent).toContain("prod");
    expect(saved.textContent).toContain("deploy@10.0.0.5:2222");
    expect(saved.textContent).toContain("Connected");
    expect(container.textContent).toContain("OpenSSH_for_Windows_9.5p1");
  });

  it("explains when SSH is unavailable", () => {
    receive({ type: "sshUnavailable", reason: "Remote SSH is available in OpenCursor Desktop only." });
    expect(container.textContent).toContain("Desktop only");
  });

  it("explains a missing ssh program and applies a custom path", () => {
    receive(hostsData({ binary: null }));
    expect(container.textContent).toContain("OpenSSH client was not found");
    type(container.querySelector<HTMLInputElement>('[aria-label="Custom ssh program path"]'), "D:\\tools\\ssh.exe");
    click(button("Apply"));
    expect(posted("sshSetSettings")[0].settings).toEqual({ binaryPath: "D:\\tools\\ssh.exe" });
  });

  it("filters hosts", () => {
    receive(hostsData());
    type(container.querySelector<HTMLInputElement>('[aria-label="Filter hosts"]'), "prod");
    expect(container.querySelector('[aria-label="SSH config hosts"]')?.textContent).toContain("No config host matches");
    expect(container.querySelector('[aria-label="Saved hosts"]')?.textContent).toContain("prod");
  });

  it("tests, connects and removes through host messages", () => {
    receive(hostsData());
    const row = [...container.querySelectorAll("tr")].find((r) => r.textContent?.includes("work"))!;
    click(button("Connect", row));
    expect(posted("sshConnect")[0].id).toBe("cfg:work");
    click(button("Copy to saved", row));
    expect(posted("sshImportConfigHost")[0].alias).toBe("work");
    const prod = [...container.querySelectorAll("tr")].find((r) => r.textContent?.includes("prod"))!;
    click(button("Test", prod));
    expect(posted("sshTest")[0].id).toBe("saved:11111111-aaaa");
    click(button("Close", dialog()!));
    click(button("Remove", prod));
    expect(dialog()?.textContent).toContain("Remove prod");
    click(button("Remove", dialog()!));
    expect(posted("sshDeleteHost")[0].id).toBe("saved:11111111-aaaa");
  });
});

describe("Add host dialog", () => {
  const open = () => { receive(hostsData()); click(button("Add host")); };

  it("is an accessible modal that traps Esc and shows an equivalent command that follows the fields", () => {
    open();
    const d = dialog()!;
    expect(d.getAttribute("aria-modal")).toBe("true");
    type(byLabel("Alias"), "box");
    type(byLabel("Host name or IP"), "box.example.com");
    type(byLabel("Port"), "2200");
    type(byLabel("User"), "alice");
    const code = document.querySelector('[aria-label="Equivalent ssh command"]')!.textContent!;
    expect(code).toBe("ssh -o HostName=box.example.com -o Port=2200 -o User=alice -o StrictHostKeyChecking=ask box");
  });

  it("validates and does not save an invalid host", () => {
    open();
    type(byLabel("Alias"), "bad alias");
    click(button("Save", dialog()!));
    expect(posted("sshSaveHost")).toHaveLength(0);
    expect(dialog()!.textContent).toContain("Use letters, digits");
    expect(dialog()!.textContent).toContain("Enter a host name or IP address.");
  });

  it("rejects an alias that collides with the SSH config or another saved host", () => {
    open();
    type(byLabel("Alias"), "work");
    type(byLabel("Host name or IP"), "x.example");
    expect(dialog()!.textContent).toContain("already defined in your SSH config");
    type(byLabel("Alias"), "prod");
    expect(dialog()!.textContent).toContain("saved host already uses");
  });

  it("saves a valid host and closes on the host's confirmation", () => {
    open();
    type(byLabel("Alias"), "box");
    type(byLabel("Host name or IP"), "box.example.com");
    type(byLabel("User"), "alice");
    click(button("Save", dialog()!));
    const msg = posted("sshSaveHost")[0];
    expect(msg.host).toMatchObject({ alias: "box", hostName: "box.example.com", user: "alice", auth: "key", hostKeyPolicy: "ask" });
    expect(dialog()).toBeTruthy();
    receive({ type: "sshSaved", requestId: msg.requestId, host: { ...msg.host, id: "saved:22222222-bbbb" } });
    expect(dialog()).toBeNull();
  });

  it("shows a host-side validation error on the right field and keeps the dialog open", () => {
    open();
    type(byLabel("Alias"), "box");
    type(byLabel("Host name or IP"), "box.example.com");
    click(button("Save", dialog()!));
    const msg = posted("sshSaveHost")[0];
    receive({ type: "sshError", requestId: msg.requestId, field: "hostName", message: "Hostname refused by the host" });
    expect(dialog()!.textContent).toContain("Hostname refused by the host");
  });

  it("runs a live test with log lines, phases, a result card and cancel", () => {
    const scrollIntoView = vi.fn();
    (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = scrollIntoView;
    open();
    type(byLabel("Alias"), "box");
    type(byLabel("Host name or IP"), "box.example.com");
    click(button("Test connection", dialog()!));
    const t = posted("sshTest")[0];
    expect(t.host).toMatchObject({ alias: "box", hostName: "box.example.com" });
    receive({ type: "sshTestEvent", requestId: t.requestId, phase: "phase", name: "kex" });
    receive({ type: "sshTestEvent", requestId: t.requestId, phase: "log", line: "debug1: Connection established." });
    expect(dialog()!.textContent).toContain("debug1: Connection established.");
    expect(dialog()!.querySelector(".ssh-phases li.current")?.textContent).toBe("Key exchange");
    receive({ type: "sshTestEvent", requestId: "someone-else", phase: "log", line: "SHOULD NOT SHOW" });
    expect(dialog()!.textContent).not.toContain("SHOULD NOT SHOW");
    click(button("Cancel test", dialog()!));
    expect(posted("sshTestCancel")[0].requestId).toBe(t.requestId);
    receive({ type: "sshTestEvent", requestId: t.requestId, phase: "done", result: { ok: false, log: "", error: { kind: "refused", message: "The host refused the connection.", hint: "Check the port." } } });
    expect(dialog()!.textContent).toContain("The host refused the connection.");
    expect(dialog()!.textContent).toContain("Check the port.");
    // The verdict is also repeated next to the button (visible without scrolling the dialog body).
    const bar = dialog()!.querySelector(".ssh-test-bar")!;
    expect(bar.querySelector(".ssh-test-summary.bad")?.textContent).toBe("The host refused the connection.");
    click(button("Test connection", dialog()!));
    const t2 = posted("sshTest")[1];
    expect(dialog()!.querySelector(".ssh-test-bar .ssh-test-summary")?.getAttribute("data-state")).toBe("running");
    receive({ type: "sshTestEvent", requestId: t2.requestId, phase: "done", result: { ok: true, log: "", latencyMs: 41, serverInfo: { os: "Linux", shell: "/bin/bash", home: "/home/a", caps: { gnuStat: true, rg: true, git: true, find: true, bash: true } } } });
    expect(bar.querySelector(".ssh-test-summary.ok")?.textContent).toBe("Connected in 41 ms");
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("asks before discarding edits and closes without asking when nothing changed", () => {
    open();
    act(() => { dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(dialog()).toBeNull();
    click(button("Add host"));
    type(byLabel("Alias"), "x");
    click(button("Cancel", dialog()!));
    expect(dialog()!.textContent).toContain("Discard your changes?");
    click(button("Keep editing", dialog()!));
    expect(dialog()!.textContent).not.toContain("Discard your changes?");
    click(button("Cancel", dialog()!));
    click(button("Discard", dialog()!));
    expect(dialog()).toBeNull();
  });

  it("hides the key file for password hosts and fills it from the native picker", () => {
    open();
    click(document.querySelector('input[type="radio"][name="ssh-auth"]:nth-of-type(1)'));
    const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="ssh-auth"]')];
    click(button("Browse...", dialog()!));
    const pick = posted("sshPickKey")[0];
    receive({ type: "sshKeyPicked", kind: "key", requestId: pick.requestId, path: "C:\\keys\\id_ed25519" });
    expect((byLabel("Identity file") as HTMLInputElement).value).toBe("C:\\keys\\id_ed25519");
    click(radios[2]);
    expect(byLabel("Identity file")).toBeNull();
  });
});

describe("ssh model", () => {
  it("validates drafts and builds the save payload", () => {
    const d = { ...emptyDraft(), alias: "a", hostName: "h", port: "99999", proxyJump: "x;y" };
    const e = validateDraft(d, { saved: [], configAliases: [] });
    expect(Object.keys(e).sort()).toEqual(["port", "proxyJump"]);
    const ok = { ...emptyDraft(), alias: "a", hostName: "h", user: " bob ", compression: true, auth: "password" as const, identityFile: "ignored" };
    expect(hostFromDraft(ok)).toMatchObject({ alias: "a", hostName: "h", user: "bob", identityFile: undefined, extraOptions: { Compression: "yes" } });
    expect(previewCommand(ok)).toContain("PreferredAuthentications=keyboard-interactive,password");
  });
});
